import { expect, test } from "@playwright/test";
import { memberships, mockApi, session, wine } from "./fixtures/app";

const voucherSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1492 1054" width="1492" height="1054"><rect width="1492" height="1054" fill="#10231d"/><rect x="908" y="172" width="456" height="454" fill="#fff"/></svg>';

const gift = {
  id: "gift-1", code: "WCM-GIFT-2026-ABCD-EFGH", code_prefix: "WCM-GIFT", kind: "gift", label: "Vinaris gift · 3 months",
  duration_days: 91, max_redemptions: 1, redeemed_count: 0, email: null, expires_at: null,
  created_at: "2026-12-16T10:00:00Z", revoked_at: null, is_active: true,
};

async function signedOut(page: import("@playwright/test").Page) {
  await page.route("**/api/v1/session", route => route.fulfill({ json: { authenticated: false } }));
  await page.addInitScript(() => localStorage.setItem("vinaris.landing-news", JSON.stringify({ dismissedFor: "9999-12" })));
  await page.route("**/api/v1/public-config", route => route.fulfill({ json: { free_tier_label_limit: 15, gift_month_price_cents: 600, gift_year_price_cents: 6000, gift_currency: "CHF", gift_ai_credit_usd: "2.00" } }));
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

test("a gifted year costs what the annual subscription does", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signedOut(page);
  await page.goto("/?regala=1&lang=it");
  await page.getByRole("button", { name: "Rifiuta", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Regala Vinaris" });
  await expect(dialog.getByText("CHF 72.00")).toHaveCount(0);
  await dialog.getByText("12 mesi", { exact: true }).click();
  await expect(dialog.getByText("Risparmi CHF 12.00", { exact: true })).toBeVisible();
  const steps = dialog.getByRole("region", { name: "Come funziona" });
  await expect(steps.getByRole("listitem")).toHaveCount(3);
  await expect(steps.getByText(/buono regalo con codice QR/)).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Regala per CHF 60.00", exact: true })).toBeVisible();
  await expect(dialog.getByText("CHF 36.00", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await dialog.screenshot({ path: testInfo.outputPath("gift-options-390.png") });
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
    await page.route("**/api/v1/billing/gift-checkout/cs_test_gift/voucher.svg", route => route.fulfill({ body: voucherSvg, contentType: "image/svg+xml" }));
    await page.goto("/?gift_checkout=cs_test_gift&lang=it");
    const dialog = page.getByRole("dialog", { name: "Regala Vinaris" });
    const voucher = dialog.getByRole("img", { name: "Buono regalo Vinaris" });
    await expect(voucher).toHaveAttribute("src", "/api/v1/billing/gift-checkout/cs_test_gift/voucher.svg");
    await expect.poll(() => voucher.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1492);
    await expect(dialog.getByRole("button", { name: "Condividi", exact: true })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Scarica", exact: true })).toBeEnabled();
    expect(new URL(page.url()).searchParams.has("gift_checkout")).toBe(false);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`gift-voucher-${width}.png`) });
  }
});

test("a signed-in giver finds their vouchers in Profile and opens Regala Vinaris", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockApi(page, [], false, memberships, [wine], { ...session, locale: "it" });
  await page.addInitScript(({ gift, voucherSvg }) => {
    const previous = window.fetch;
    window.fetch = async (input, init) => {
      const path = new URL(String(input), location.href).pathname;
      if (path.endsWith("/billing/gifts")) return Response.json({ month_price_cents: 600, currency: "CHF", ai_credit_usd: "2.000000", gifts: [gift] });
      if (path.endsWith("/voucher.svg")) return new Response(voucherSvg, { headers: { "Content-Type": "image/svg+xml" } });
      return previous(input, init);
    };
  }, { gift, voucherSvg });
  await page.route("**/api/v1/billing/gifts/gift-1/voucher.svg", route => route.fulfill({ body: voucherSvg, contentType: "image/svg+xml" }));
  await page.goto("/");
  await page.getByRole("button", { name: "Apri menu account", exact: true }).click();
  await page.getByRole("menuitem", { name: "Impostazioni", exact: true }).click();
  const card = page.locator(".gift-vinaris-card");
  await card.scrollIntoViewIfNeeded();
  await expect(card.getByText("1 buono acquistato, 1 da usare", { exact: true })).toBeVisible();
  await expect(card.getByText("WCM-GIFT-2026-ABCD-EFGH", { exact: true })).toBeHidden();
  await card.screenshot({ path: testInfo.outputPath("gift-card-closed-390.png") });
  await card.locator("summary").click();
  await expect(card.getByText("WCM-GIFT-2026-ABCD-EFGH", { exact: true })).toBeVisible();
  await expect(card.getByRole("img", { name: "Buono regalo Vinaris" })).toHaveAttribute("src", "/api/v1/billing/gifts/gift-1/voucher.svg");
  await expect(card.getByRole("button", { name: "Scarica", exact: true })).toBeEnabled();
  const download = page.waitForEvent("download");
  await card.getByRole("button", { name: "Scarica", exact: true }).click();
  expect((await download).suggestedFilename()).toBe("buono-regalo-vinaris.png");
  await expect(card.getByText("3 mesi di Vinaris", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  expect((await card.getByRole("img", { name: "Buono regalo Vinaris" }).boundingBox())!.width).toBeLessThan(130);
  for (const [width, height] of [[1440, 900], [430, 932], [360, 800], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await card.screenshot({ path: testInfo.outputPath(`gift-card-${width}.png`) });
  }
  // The preview opens large; Close and Esc both put it away.
  const thumb = card.getByRole("button", { name: "Ingrandisci il buono WCM-GIFT-2026-ABCD-EFGH", exact: true });
  const zoom = page.getByRole("dialog", { name: "Buono regalo ingrandito" });
  await thumb.click();
  expect((await zoom.getByRole("img").boundingBox())!.width).toBeGreaterThan(300);
  await page.screenshot({ path: testInfo.outputPath("gift-zoom-390.png") });
  await zoom.getByRole("button", { name: "Chiudi", exact: true }).click();
  await expect(zoom).toHaveCount(0);
  await thumb.click();
  await page.keyboard.press("Escape");
  await expect(zoom).toHaveCount(0);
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

for (const [width, height] of [[360, 800], [390, 844], [430, 932], [1440, 900]] as const) {
  test(`the Regala Vinaris bubble stays bottom-right while the landing scrolls (${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await signedOut(page);
    await page.goto("/?lang=it");
    await page.getByRole("button", { name: "Rifiuta", exact: true }).click();
    const bubble = page.getByRole("button", { name: "Regala Vinaris!", exact: true });
    await page.evaluate(() => window.scrollTo(0, window.innerHeight * 3));
    await expect(bubble).toBeInViewport({ ratio: 1 });
    const box = (await bubble.boundingBox())!;
    expect(width - (box.x + box.width)).toBeLessThan(40);
    expect(height - (box.y + box.height)).toBeLessThan(40);
    // The closed Updates dock sits bottom-left: the two must not collide.
    const dock = (await page.getByRole("button", { name: "Novità", exact: true }).boundingBox())!;
    expect(dock.x + dock.width).toBeLessThan(box.x);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await page.screenshot({ path: test.info().outputPath(`gift-bubble-${width}.png`) });
    await bubble.click();
    await expect(page.getByRole("dialog", { name: "Regala Vinaris" })).toBeVisible();
  });
}

for (const [width, height] of [[360, 800], [390, 844], [430, 932], [1440, 900]] as const) {
  test(`signed-in users see a Regala Vinaris bubble clear of back-to-top and the navigation (${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.addInitScript(() => sessionStorage.setItem("vinaris.e2e-show-gift-bubble", "1"));
    await mockApi(page, [], false, memberships, [wine], { ...session, locale: "it" });
    await page.goto("/");
    const bubble = page.getByRole("button", { name: "Regala Vinaris!", exact: true });
    await expect(bubble).toBeInViewport({ ratio: 1 });
    await page.evaluate(() => { document.body.style.minHeight = "5000px"; window.scrollTo(0, 2000); });
    const backToTop = page.getByRole("button", { name: "Torna in cima", exact: true });
    await expect(backToTop).toBeVisible();
    const box = (await bubble.boundingBox())!;
    const top = (await backToTop.boundingBox())!;
    expect(box.x + box.width + 8).toBeLessThan(top.x);
    if (width < 820) {
      const nav = (await page.locator(".mobile-bottom-navigation").boundingBox())!;
      expect(box.y + box.height).toBeLessThanOrEqual(nav.y);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await page.screenshot({ path: test.info().outputPath(`app-gift-bubble-${width}.png`) });
    await bubble.click();
    await expect(page.getByRole("dialog", { name: "Regala Vinaris" })).toBeVisible();
    await expect(bubble).toHaveCount(0);
    await page.getByRole("dialog", { name: "Regala Vinaris" }).getByRole("button", { name: /Chiudi/ }).click();
    await expect(bubble).toBeVisible();
    // Dismissed, it stays away for the rest of the month.
    await page.getByRole("button", { name: "Nascondi Regala Vinaris", exact: true }).click();
    await expect(bubble).toHaveCount(0);
    await page.reload();
    await expect(page.locator(".authenticated-app-shell")).toBeVisible();
    await expect(bubble).toHaveCount(0);
  });
}

test("the app admin sees how many gift vouchers were issued and used", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await mockApi(page, [], true, memberships, [wine], { ...session, locale: "it", is_app_admin: true });
  await page.addInitScript(({ gift, voucherSvg }) => {
    const previous = window.fetch;
    window.fetch = async (input, init) => {
      const path = new URL(String(input), location.href).pathname;
      if (path.endsWith("/billing/gifts/complimentary") && init?.method === "POST") {
        sessionStorage.setItem("complimentary", String(init.body));
        return Response.json({ ...gift, id: "free-1", label: "Vinaris gift · 2 months · complimentary", duration_days: 61 }, { status: 201 });
      }
      if (path.endsWith("/voucher.svg")) return new Response(voucherSvg, { headers: { "Content-Type": "image/svg+xml" } });
      if (path.endsWith("/billing/gift-stats")) return Response.json({
        issued: 3, redeemed: 1, open: 2, months_issued: 17, months_redeemed: 3,
        revenue: [{ currency: "CHF", amount_total: 10200 }],
        recent: [
          { id: "g1", code_prefix: "WCM-AAAA", months: 12, created_at: "2026-12-15T10:00:00Z", redeemed_at: null, buyer_email: null, amount_total: 7200, currency: "CHF" },
          { id: "g2", code_prefix: "WCM-BBBB", months: 3, created_at: "2026-12-10T10:00:00Z", redeemed_at: "2026-12-12T10:00:00Z", buyer_email: "giver@example.test", amount_total: 1800, currency: "CHF" },
          { id: "g3", code_prefix: "WCM-CCCC", months: 2, created_at: "2026-12-09T10:00:00Z", redeemed_at: null, buyer_email: "admin@example.test", amount_total: null, currency: null, complimentary: true },
        ],
      });
      return previous(input, init);
    };
  }, { gift, voucherSvg });
  await page.route("**/api/v1/billing/gifts/free-1/voucher.svg", route => route.fulfill({ body: voucherSvg, contentType: "image/svg+xml" }));
  await page.goto("/");
  await page.getByRole("button", { name: "Impostazioni", exact: true }).click();
  await page.getByRole("tab", { name: "Utenti", exact: true }).click();
  const panel = page.getByRole("region", { name: "Buoni regalo" });
  await expect(panel.getByText("Emessi 3", { exact: true })).toBeVisible();
  await panel.getByText("Buoni regalo", { exact: true }).first().click();
  await expect(panel.getByText("CHF 102.00", { exact: true })).toBeVisible();
  await expect(panel.getByText("17 / 3", { exact: true })).toBeVisible();
  await expect(panel.getByText(/acquisto senza account/)).toBeVisible();
  await expect(panel.getByText(/^Usato il/)).toBeVisible();
  await expect(panel.getByText(/^2 mesi · Omaggio/)).toBeVisible();
  await panel.getByRole("button", { name: "Crea buono omaggio", exact: true }).click();
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem("complimentary")!))).toEqual({ gift_months: 2 });
  await expect(panel.getByRole("img", { name: "Buono regalo Vinaris" })).toHaveAttribute("src", "/api/v1/billing/gifts/free-1/voucher.svg");
  await expect(panel.getByRole("button", { name: "Scarica", exact: true })).toBeEnabled();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 1440 ? 1000 : 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  }
  await panel.screenshot({ path: testInfo.outputPath("admin-gift-stats.png") });
});
