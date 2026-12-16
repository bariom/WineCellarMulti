import { expect, test } from "@playwright/test";
import { memberships, mockApi, session, wine } from "./fixtures/app";

const gift = {
  id: "gift-1", code: "WCM-GIFT-2026-ABCD-EFGH", code_prefix: "WCM-GIFT", kind: "gift", label: "Vinaris gift · 3 months",
  duration_days: 91, max_redemptions: 1, redeemed_count: 0, email: null, expires_at: null,
  created_at: "2026-12-16T10:00:00Z", revoked_at: null, is_active: true,
};

async function signedOut(page: import("@playwright/test").Page) {
  await page.route("**/api/v1/session", route => route.fulfill({ json: { authenticated: false } }));
  await page.addInitScript(() => localStorage.setItem("vinaris.landing-news", JSON.stringify({ dismissedFor: "9999-12" })));
  await page.route("**/api/v1/public-config", route => route.fulfill({ json: { free_tier_label_limit: 15, gift_month_price_cents: 600, gift_currency: "CHF", gift_ai_credit_usd: "2.00" } }));
}

test("anyone can give Vinaris from the landing page, without an account", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.setFixedTime(new Date("2027-03-10T12:00:00"));  // off season: the plain hero link
  await signedOut(page);
  let checkoutBody: unknown = null;
  await page.route("**/api/v1/billing/gift-checkout", route => {
    checkoutBody = route.request().postDataJSON();
    return route.fulfill({ json: { checkout_url: "/?stripe-test-checkout=1" } });
  });
  await page.goto("/?lang=it");
  await page.getByRole("button", { name: "Rifiuta", exact: true }).click();
  await page.getByRole("button", { name: /Regala Vinaris a chi ama il vino/ }).click();
  const dialog = page.getByRole("dialog", { name: "Regala Vinaris" });
  await expect(dialog.getByText("Non serve un account per regalarlo.", { exact: false })).toBeVisible();
  await dialog.getByText("6 mesi", { exact: true }).click();
  await dialog.getByRole("button", { name: "Regala per CHF 36.00", exact: true }).click();
  await expect.poll(() => checkoutBody).toEqual({ gift_months: 6 });
  await page.waitForURL(/stripe-test-checkout/);
});

test("back from Stripe, the buyer gets the voucher with its QR", async ({ page }, testInfo) => {
  await signedOut(page);
  let polls = 0;
  await page.route("**/api/v1/billing/gift-checkout/cs_test_gift", route => {
    polls += 1;
    return route.fulfill({ json: polls < 2 ? { ready: false, gift: null } : { ready: true, gift } });
  });
  for (const [width, height] of [[390, 844], [360, 800], [430, 932]] as const) {
    polls = 0;
    await page.setViewportSize({ width, height });
    await page.goto("/?gift_checkout=cs_test_gift&lang=it");
    const dialog = page.getByRole("dialog", { name: "Regala Vinaris" });
    await expect(dialog.getByText("WCM-GIFT-2026-ABCD-EFGH", { exact: true })).toBeVisible();
    await expect(dialog.getByRole("img", { name: "QR del buono regalo" })).toHaveAttribute("src", "/api/v1/billing/gift-checkout/cs_test_gift/qr.svg");
    await expect(dialog.getByRole("button", { name: "Condividi", exact: true })).toBeVisible();
    expect(new URL(page.url()).searchParams.has("gift_checkout")).toBe(false);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`gift-voucher-${width}.png`) });
  }
});

test("a signed-in giver finds their vouchers in Profile and opens Regala Vinaris", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockApi(page, [], false, memberships, [wine], { ...session, locale: "it" });
  await page.addInitScript((gift) => {
    const previous = window.fetch;
    window.fetch = async (input, init) => {
      if (new URL(String(input), location.href).pathname.endsWith("/billing/gifts")) return Response.json({ month_price_cents: 600, currency: "CHF", ai_credit_usd: "2.000000", gifts: [gift] });
      return previous(input, init);
    };
  }, gift);
  await page.goto("/");
  await page.getByRole("button", { name: "Apri menu account", exact: true }).click();
  await page.getByRole("menuitem", { name: "Impostazioni", exact: true }).click();
  const card = page.getByRole("region", { name: "Regala Vinaris", exact: true });
  await card.scrollIntoViewIfNeeded();
  await expect(card.getByText("WCM-GIFT-2026-ABCD-EFGH", { exact: true })).toBeVisible();
  await expect(card.getByRole("img", { name: "QR del buono regalo" })).toHaveAttribute("src", "/api/v1/billing/gifts/gift-1/qr.svg");
  await expect(card.getByText("3 mesi di Vinaris", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await card.screenshot({ path: testInfo.outputPath("gift-card-390.png") });
  await card.getByRole("button", { name: "Regala Vinaris", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Regala Vinaris" }).getByText("2 mesi", { exact: true })).toBeVisible();
});

test("a scanned gift QR sends a visitor to sign-up", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signedOut(page);
  await page.goto("/?gift=WCM-GIFT-2026-ABCD-EFGH&lang=it");
  await expect(page.getByText("Hai ricevuto Vinaris in regalo! Crea il tuo account per attivarlo.")).toBeVisible();
  await expect(page.getByPlaceholder("nome@esempio.com").first()).toBeVisible();
  expect(new URL(page.url()).searchParams.has("gift")).toBe(false);
  expect(await page.evaluate(() => localStorage.getItem("vinaris_pending_gift"))).toBe("WCM-GIFT-2026-ABCD-EFGH");
});

test("a signed-in user who scans a gift QR redeems it once", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockApi(page, [], false, memberships, [wine], { ...session, locale: "it" });
  await page.addInitScript(() => {
    const previous = window.fetch;
    window.fetch = async (input, init) => {
      if (new URL(String(input), location.href).pathname.endsWith("/billing/redeem")) {
        const redeemed = JSON.parse(sessionStorage.getItem("gift-redeemed") || "[]");
        sessionStorage.setItem("gift-redeemed", JSON.stringify([...redeemed, JSON.parse(String(init?.body)).code]));
      }
      return previous(input, init);
    };
  });
  const redeemed = () => page.evaluate(() => JSON.parse(sessionStorage.getItem("gift-redeemed") || "[]"));
  await page.goto("/?gift=WCM-GIFT-2026-ABCD-EFGH");
  await expect(page.getByText("Regalo attivato: i mesi di Vinaris e il credito AI sono sul tuo account.")).toBeVisible();
  expect(await redeemed()).toEqual(["WCM-GIFT-2026-ABCD-EFGH"]);
  expect(await page.evaluate(() => localStorage.getItem("vinaris_pending_gift"))).toBeNull();
  await page.reload();
  await expect(page.getByRole("button", { name: "Apri menu account", exact: true })).toBeVisible();
  expect(await redeemed()).toHaveLength(1);
});

for (const [date, shown] of [["2026-12-16T12:00:00", true], ["2027-01-06T20:00:00", true], ["2027-02-10T12:00:00", false]] as const) {
  test(`the Christmas gift band follows the season (${date.slice(0, 10)})`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.clock.setFixedTime(new Date(date));
    await signedOut(page);
    await page.goto("/?lang=it");
    const band = page.getByRole("region", { name: "Quest'anno, regala Vinaris." });
    if (!shown) {
      await expect(page.getByRole("button", { name: /Regala Vinaris a chi ama il vino/ })).toBeVisible();
      await expect(band).toHaveCount(0);
      return;
    }
    await page.getByRole("button", { name: "Rifiuta", exact: true }).click();
    await expect(page.getByRole("button", { name: /Regali di Natale: regala Vinaris/ })).toBeVisible();
    await band.scrollIntoViewIfNeeded();
    await expect(band.getByText("Da CHF 12 per 2 mesi", { exact: true })).toBeVisible();
    await band.screenshot({ path: test.info().outputPath("gift-season-390.png") });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await band.getByRole("button", { name: "Regala Vinaris", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Regala Vinaris" })).toBeVisible();
  });
}
