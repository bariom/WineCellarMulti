import { expect, test, type Page } from "@playwright/test";
import { mockApi, session, memberships, wine, snapshotChrome } from "./fixtures/app";

async function openWishlist(page: Page, width: number, empty = false, readOnly = false, english = false, valueModel = "") {
  await page.setViewportSize({ width, height: width === 1440 ? 1000 : 844 });
  await mockApi(page, [], true, memberships, [wine], { ...session, membership_role: readOnly ? "viewer" : "owner", locale: english ? "en" : "it" });
  await page.addInitScript(({ empty, valueModel }) => {
    const original = window.fetch.bind(window);
    const item = { id: "wish-1", household_id: "household-e2e", wishlist_list_id: "list-1", name: "Barolo da scoprire", producer: "Produttore Test", vintage: "2020", format: "0.75 L", type: "Red", region: "Piemonte", appellation: "Barolo", target_price: "50", offer_price: "45", investment_amount: null, ai_market_price: "", ai_market_price_currency: "CHF", currency: "CHF", merchant: "Enoteca", priority: "High", purpose: "Drink", status: "Wishlist", notes: "", ai_context_note: "", ai_strategy: "", ai_purpose_advice: "" };
    window.fetch = async (input, init) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url, location.origin);
      // The shared fixture leaves AI models empty, which skips any AI call.
      if (valueModel && url.pathname === "/api/v1/ai/settings") return new Response(JSON.stringify({ ...(await (await original(input, init)).json()), value_model: valueModel }));
      const extraLists = JSON.parse(sessionStorage.getItem("wishlist-extra-lists") || "[]");
      if (init?.method === "POST" && url.pathname.includes("/wishlist")) {
        const body = JSON.parse(String(init.body || "{}"));
        const writes = JSON.parse(sessionStorage.getItem("wishlist-writes") || "[]");
        sessionStorage.setItem("wishlist-writes", JSON.stringify([...writes, { path: url.pathname, body }]));
        if (url.pathname === "/api/v1/wishlist/lists") {
          const created = { id: `list-${extraLists.length + 2}`, household_id: "household-e2e", name: body.name, item_count: 0, description: "", portfolio_strategy: null };
          sessionStorage.setItem("wishlist-extra-lists", JSON.stringify([...extraLists, created]));
          return new Response(JSON.stringify(created));
        }
        return new Response(JSON.stringify({ ...item, ...(url.pathname === "/api/v1/wishlist" ? body : {}), wine_id: "wine-e2e-1" }));
      }
      if (url.pathname === "/api/v1/wishlist/lists") return new Response(JSON.stringify([{ id: "list-1", household_id: "household-e2e", name: "Da scoprire", item_count: empty ? 0 : 1, description: "", portfolio_strategy: null }, ...extraLists]));
      if (url.pathname === "/api/v1/wishlist") return new Response(JSON.stringify(empty ? [] : [item]));
      return original(input, init);
    };
  }, { empty, valueModel });
  await page.goto("/");
  if (width < 1100) await page.getByRole("navigation", { name: english ? "Main navigation" : "Navigazione principale" }).getByRole("button", { name: "Menu", exact: true }).click();
  await page.getByRole("button", { name: /^Wishlist/ }).first().click();
}

for (const width of [360, 390, 430, 1440]) {
  test(`wishlist guided choices and purchase flow ${width}`, { tag: "@visual" }, async ({ page }, testInfo) => {
    await openWishlist(page, width);
    const overview = page.getByRole("region", { name: "La tua wishlist" });
    await expect(overview.getByRole("heading", { name: "Vini da scoprire e da scegliere" })).toBeVisible();
    await expect(overview.getByRole("button", { name: "Crea lista", exact: true })).toBeHidden();
    const actions = overview.locator(".wishlist-start-actions > button");
    let previous: { x: number; y: number; width: number; height: number } | null = null;
    for (const action of await actions.all()) {
      const box = (await action.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(box.height).toBeGreaterThanOrEqual(44);
      if (width < 1100 && previous) expect(box.y >= previous.y + previous.height || box.x >= previous.x + previous.width).toBe(true);
      previous = box;
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await expect(page.locator(".wishlist-portfolio-panel")).toHaveCount(0);
    const prices = (await page.locator(".wishlist-row > .wishlist-price-block").boundingBox())!;
    const controls = (await page.locator(".wishlist-row-actions").boundingBox())!;
    expect(controls.y).toBeGreaterThanOrEqual(prices.y + prices.height);
    await page.evaluate(async () => { await document.fonts.ready; });
    await page.screenshot({ path: testInfo.outputPath("wishlist-overview.png"), fullPage: true });
    if (width === 390) {
      await snapshotChrome(page, false);
      await page.mouse.move(0, 0);
      await expect(overview).toHaveScreenshot("wishlist-overview-compact.png", { animations: "disabled" });
      await snapshotChrome(page, true);
    }
    const form = page.locator(".wishlist-editor-form");
    await overview.getByRole("button", { name: /Salva un vino/ }).click();
    await expect(form.getByText(/Salva un vino da ricordare o provare/)).toBeVisible();
    await form.getByRole("button", { name: "Annulla", exact: true }).click();
    await overview.getByRole("button", { name: /Pianifica gli acquisti/ }).click();
    await expect(page.getByLabel("Considera il mio profilo di gusto").filter({ visible: true })).toBeVisible();
    expect(await page.evaluate(() => sessionStorage.getItem("wishlist-writes"))).toBeNull();
    const row = page.locator(".wishlist-row");
    await row.getByRole("button", { name: "Registra acquisto", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Barolo da scoprire" });
    await expect(dialog.getByText(/quante bottiglie acquistate/)).toBeVisible();
    await dialog.getByRole("spinbutton").fill("2");
    await dialog.getByRole("button", { name: "Aggiungi in cantina", exact: true }).click();
    const writes = await page.evaluate(() => JSON.parse(sessionStorage.getItem("wishlist-writes") || "[]"));
    expect(writes).toEqual([{ path: "/api/v1/wishlist/wish-1/convert", body: { quantity: 2 } }]);
  });
}

test("evaluating an offer files it in the Offerte da valutare list and starts the AI analysis", async ({ page }) => {
  await openWishlist(page, 390, false, false, false, "gpt-test");
  const overview = page.getByRole("region", { name: "La tua wishlist" });
  await overview.getByRole("button", { name: /Valuta un’offerta/ }).click();
  const form = page.locator(".wishlist-editor-form");
  await expect(form.getByText(/Al salvataggio l’AI confronta subito l’offerta/)).toBeVisible();
  await expect(form.getByRole("heading", { name: "Valuta un’offerta" })).toBeVisible();
  await expect(form).toHaveClass(/is-new-entry/);
  await expect(overview.getByLabel("I vini nella lista")).toHaveValue("list-2");
  await form.getByRole("button", { name: "Annulla", exact: true }).click();
  // The second time the existing list is reused, not created again.
  await overview.getByRole("button", { name: /Valuta un’offerta/ }).click();
  await form.getByLabel("Nome", { exact: true }).fill("Barbaresco in offerta");
  await form.getByRole("button", { name: "Aggiungi vino", exact: true }).click();
  await expect.poll(async () => (await page.evaluate(() => JSON.parse(sessionStorage.getItem("wishlist-writes") || "[]"))).map((write: { path: string }) => write.path)).toEqual([
    "/api/v1/wishlist/lists",
    "/api/v1/wishlist",
    "/api/v1/ai/wishlist/wish-1/target-price",
  ]);
  const writes = await page.evaluate(() => JSON.parse(sessionStorage.getItem("wishlist-writes") || "[]"));
  expect(writes[0].body.name).toBe("Offerte da valutare");
  expect(writes[1].body.wishlist_list_id).toBe("list-2");
});

test("on a wide screen the offer form takes the cursor so it is clear where to type", async ({ page }, testInfo) => {
  await openWishlist(page, 1440);
  await page.getByRole("region", { name: "La tua wishlist" }).getByRole("button", { name: /Valuta un’offerta/ }).click();
  await expect(page.locator(".wishlist-editor-form").getByLabel("Nome", { exact: true })).toBeFocused();
  await page.screenshot({ path: testInfo.outputPath("wishlist-offer-form-1440.png") });
});

test("wishlist explains the empty state and read-only access in English", async ({ page }) => {
  await openWishlist(page, 390, true, true, true);
  const overview = page.getByRole("region", { name: "Your wishlist" });
  await expect(overview.getByRole("button", { name: /Save a wine/ })).toBeDisabled();
  await expect(overview.getByRole("button", { name: /Evaluate an offer/ })).toBeDisabled();
  await expect(overview.getByRole("button", { name: /Plan your purchases/ })).toBeDisabled();
});

test("wishlist tasting records experience without purchasing stock", async ({ page }, testInfo) => {
  await openWishlist(page, 390);
  await page.locator(".wishlist-row").getByRole("heading", { name: /Barolo da scoprire/ }).click();
  const detail = page.getByRole("dialog", { name: "Barolo da scoprire" });
  await expect(detail.getByRole("button", { name: "Analizza offerta", exact: true })).toBeVisible();
  await expect(detail.getByRole("button", { name: "Consiglio su questo vino", exact: true })).toBeVisible();
  await detail.getByRole("button", { name: "Ho assaggiato", exact: true }).click();
  await detail.getByLabel("Occasione", { exact: true }).fill("Cena con amici");
  await page.screenshot({ path: testInfo.outputPath("wishlist-tasting.png"), fullPage: true });
  await detail.getByRole("button", { name: "Salva degustazione", exact: true }).click();
  const writes = await page.evaluate(() => JSON.parse(sessionStorage.getItem("wishlist-writes") || "[]"));
  expect(writes).toHaveLength(1);
  expect(writes[0].path).toBe("/api/v1/wishlist/wish-1/tastings");
  expect(writes[0].body.tasting_occasion).toBe("Cena con amici");
});

test.describe("on a touch phone", () => {
  test.use({ hasTouch: true, isMobile: true });

  test("tapping a slider after typing the occasion leaves the text field, so the keyboard does not come back", async ({ page }) => {
    await openWishlist(page, 390);
    await page.locator(".wishlist-row").getByRole("heading", { name: /Barolo da scoprire/ }).click();
    const detail = page.getByRole("dialog", { name: "Barolo da scoprire" });
    await detail.getByRole("button", { name: "Ho assaggiato", exact: true }).click();
    const occasion = detail.getByLabel("Occasione", { exact: true });
    await occasion.fill("Cena con amici");
    await expect(occasion).toBeFocused();
    const traits = detail.getByRole("group", { name: /Com’era in bocca/ });
    for (const name of ["Corpo", "Acidità"]) {
      const slider = traits.getByRole("slider", { name });
      await slider.scrollIntoViewIfNeeded();
      await slider.tap();
      // The text field keeps the focus otherwise, and the phone scrolls back to it with the keyboard.
      await expect(slider).toBeFocused();
      await expect(occasion).not.toBeFocused();
      await expect(slider).not.toHaveAttribute("aria-valuetext", "Non indicato");
    }
  });
});
