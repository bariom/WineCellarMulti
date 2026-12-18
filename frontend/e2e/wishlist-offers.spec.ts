import { expect, test, type Page } from "@playwright/test";
import { mockApi, session, memberships, wine } from "./fixtures/app";

const base = {
  household_id: "household-e2e", wishlist_list_id: "list-1", format: "0.75 L", type: "Red", appellation: "", country: "Italia", wine_zone: "",
  grapes: [], ai_notes: "", investment_amount: null, ai_market_price: "", ai_market_price_currency: "CHF", currency: "CHF",
  merchant: "", priority: "Medium", purpose: "Cellar", status: "Wishlist", notes: "", ai_context_note: "", ai_strategy: "", ai_purpose_advice: "",
  ai_strategy_generated_at: null, ai_purpose_generated_at: null,
};
// Alphabetically first, but without an offer: sorting by opportunity must move it down.
const aglianico = { ...base, id: "wish-2", name: "Aglianico del Vulture", producer: "Elena Fucci", vintage: "2020", region: "Basilicata", target_price: "40", offer_price: null };
const barolo = { ...base, id: "wish-1", name: "Barolo Cannubi", producer: "Brezza", vintage: "2019", region: "Piemonte", target_price: "70", offer_price: null, ai_market_price: "72" };
const nameless = { ...base, id: "wish-3", name: "Rosso della casa", producer: "", vintage: "", region: "", target_price: "15", offer_price: null };

const opportunity = {
  wishlist_item_id: "wish-1", price: "58.00", currency: "CHF", merchant_name: "Enoteca Centrale", valid_until: "2099-01-15", offer_id: "offer-community",
  offer_count: 2, score: 82, is_opportunity: true,
  reasons: [
    { code: "below_target", pct: 17, value: null },
    { code: "below_market", pct: 19, value: null },
    { code: "taste_match", pct: 78, value: null },
    { code: "new_region", pct: null, value: "Piemonte" },
  ],
};
const offers = [
  { id: "offer-community", price: "58.00", currency: "CHF", market_country: "CH", merchant_name: "Enoteca Centrale", url: "https://enoteca.example/barolo", valid_until: "2099-01-15", shared: true, mine: false, reported_at: "2026-11-28T10:00:00Z" },
  { id: "offer-mine", price: "61.50", currency: "CHF", market_country: "CH", merchant_name: "Vini Rossi", url: "", valid_until: "2099-01-10", shared: true, mine: true, reported_at: "2026-11-29T10:00:00Z" },
];

async function openWishlist(page: Page, width: number, height = 844, theme = "light") {
  await page.setViewportSize({ width, height });
  await mockApi(page, [], true, memberships, [wine], { ...session, membership_role: "owner", locale: "it", market_country: "CH", theme_preference: theme });
  await page.addInitScript(({ items, opportunity, offers }) => {
    const original = window.fetch.bind(window);
    const json = (body: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    window.fetch = async (input, init) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url, location.origin);
      const method = init?.method || "GET";
      const log = (entry: unknown) => sessionStorage.setItem("offer-calls", JSON.stringify([...JSON.parse(sessionStorage.getItem("offer-calls") || "[]"), entry]));
      const stored = JSON.parse(sessionStorage.getItem("offers") || "null") ?? offers;
      if (url.pathname === "/api/v1/wishlist/lists") return json([{ id: "list-1", household_id: "household-e2e", name: "Da scoprire", item_count: items.length, description: "", portfolio_strategy: null }]);
      if (url.pathname === "/api/v1/wishlist") return json(items);
      if (url.pathname === "/api/v1/wishlist/opportunities") {
        log({ method, path: url.pathname, list: url.searchParams.get("wishlist_list_id") });
        return json([opportunity]);
      }
      if (url.pathname === "/api/v1/wishlist/wish-1/offers" && method === "POST") {
        const body = JSON.parse(String(init?.body || "{}"));
        log({ method, path: url.pathname, body });
        const created = { id: "offer-new", price: Number(body.price).toFixed(2), currency: body.currency, market_country: "CH", merchant_name: body.merchant_name, url: body.url, valid_until: body.valid_until, vat_included: body.vat_included, shared: body.shared, mine: true, reported_at: "2026-11-30T10:00:00Z" };
        sessionStorage.setItem("offers", JSON.stringify([created, ...stored]));
        return json(created, 201);
      }
      if (url.pathname === "/api/v1/wishlist/wish-1/offers/extract") {
        log({ method, path: url.pathname, body: JSON.parse(String(init?.body || "{}")) });
        return json({ price: "59.90", currency: "EUR", merchant_name: "Vinoteca Milano", url: "https://vinoteca.example/cannubi", valid_until: "2099-02-01", vat_included: true, same_wine: "unsure", warnings: ["Prezzo valido per l'acquisto di 6 bottiglie."], estimated_cost_usd: "0.0004" });
      }
      if (/^\/api\/v1\/wishlist\/wish-\d\/offers$/.test(url.pathname)) return json(url.pathname.includes("wish-1") ? stored : []);
      if (url.pathname.startsWith("/api/v1/wine-offers/")) {
        log({ method, path: url.pathname });
        const id = url.pathname.split("/")[4];
        sessionStorage.setItem("offers", JSON.stringify(stored.filter((offer: { id: string }) => offer.id !== id)));
        return json(null, 204);
      }
      return original(input, init);
    };
  }, { items: [aglianico, barolo, nameless], opportunity, offers });
  await page.goto("/");
  if (width < 1100) await page.getByRole("navigation", { name: "Navigazione principale" }).getByRole("button", { name: "Menu", exact: true }).click();
  await page.getByRole("button", { name: /^Wishlist/ }).first().click();
}

const calls = (page: Page) => page.evaluate(() => JSON.parse(sessionStorage.getItem("offer-calls") || "[]"));
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

for (const [width, theme] of [[360, "light"], [390, "dark"], [430, "light"], [1440, "dark"]] as const) {
  test(`a wishlist wine with a good shared offer is marked as an opportunity and explains why (${width}, ${theme})`, async ({ page }, testInfo) => {
    await openWishlist(page, width, 844, theme);
    const row = page.locator(".wishlist-row").filter({ hasText: "Barolo Cannubi" });
    await expect(row.locator(".wishlist-opportunity-chip")).toHaveText("Occasione");
    await expect(row.locator(".wishlist-best-offer")).toContainText("Miglior offerta");
    await expect(row.locator(".wishlist-best-offer")).toContainText("CHF 58");
    await expect(row.locator(".wishlist-best-offer")).toContainText("Enoteca Centrale");
    await expect(page.locator(".wishlist-row").filter({ hasText: "Aglianico" }).locator(".wishlist-opportunity-chip")).toHaveCount(0);
    expect(await noOverflow(page)).toBe(true);
    await row.screenshot({ path: testInfo.outputPath(`row-${width}.png`) });

    await row.getByRole("heading", { name: /Barolo Cannubi/ }).click();
    // Phones open the detail as a dialog; wide screens show it in the side panel.
    const card = page.getByRole("region", { name: "Offerte" }).filter({ visible: true }).filter({ hasText: "Enoteca Centrale" });
    await expect(card.getByRole("heading", { name: "È un'occasione" })).toBeVisible();
    await expect(card).toContainText("17% sotto il tuo prezzo massimo");
    await expect(card.locator(".offer-saving")).toHaveText("−19% sul mercato");
    // One card, two labelled sources: Vinaris's own reckoning and the AI web research.
    await expect(card).toContainText("Calcolato da Vinaris sui tuoi dati");
    const aiCheck = card.locator(".offer-ai-check");
    await expect(aiCheck).toContainText("Ricerca di mercato AI");
    await expect(aiCheck.locator(".offer-ai-estimate")).toContainText("CHF 72");
    await expect(aiCheck.getByRole("button", { name: /Aggiorna/ })).toBeVisible();
    await expect(card.getByRole("img", { name: "Offerta CHF 58, Mercato CHF 72, Tuo massimo CHF 70" })).toBeVisible();
    // The card must keep its full height inside the detail grid (it once collapsed to its border).
    expect((await card.boundingBox())!.height).toBeGreaterThan(300);
    const scale = (await card.locator(".offer-scale").boundingBox())!;
    for (const mark of await card.locator(".offer-scale-mark").all()) {
      const box = (await mark.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(scale.x - 1);
      expect(box.x + box.width).toBeLessThanOrEqual(scale.x + scale.width + 1);
    }
    await expect(card).toContainText("In linea con il tuo gusto (78%)");
    await expect(card).toContainText("Porta in cantina una regione che non hai: Piemonte");
    const items = card.locator(".wishlist-offers-list > li");
    await expect(items).toHaveCount(2);
    await expect(items.nth(0)).toContainText("dalla community");
    await expect(items.nth(0).getByRole("link", { name: "Enoteca Centrale" })).toHaveAttribute("href", "https://enoteca.example/barolo");
    await expect(items.nth(0).getByRole("button", { name: "Esaurita" })).toBeVisible();
    await expect(items.nth(1)).toContainText("CHF 61.50");
    await expect(items.nth(1)).toContainText("segnalata da te, condivisa");
    await expect(items.nth(1).getByRole("button", { name: "Rimuovi" })).toBeVisible();
    await card.scrollIntoViewIfNeeded();
    expect(await noOverflow(page)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`detail-${width}.png`) });
    await card.screenshot({ path: testInfo.outputPath(`offer-card-${width}.png`) });
  });
}

test("reporting an offer shares it by default, and the reporter can keep it private", async ({ page }, testInfo) => {
  await openWishlist(page, 390);
  await page.locator(".wishlist-row").filter({ hasText: "Barolo Cannubi" }).getByRole("heading", { name: /Barolo Cannubi/ }).click();
  const card = page.getByRole("dialog", { name: "Barolo Cannubi" }).getByRole("region", { name: "Offerte" });
  await card.getByRole("button", { name: "Segnala un'offerta" }).click();
  const share = card.getByRole("checkbox", { name: /Condividi in forma anonima con gli utenti Vinaris del tuo paese/ });
  await expect(share).toBeChecked();
  await card.getByRole("spinbutton", { name: "Prezzo (CHF)" }).fill("55.50");
  await card.getByRole("textbox", { name: "Enoteca o negozio" }).fill("Cantina Ticino");
  await card.getByRole("textbox", { name: "Link (facoltativo)" }).fill("https://cantina.example/offerta");
  const vat = card.getByRole("combobox", { name: "IVA" });
  await expect(vat).toHaveValue("");
  await vat.selectOption("no");
  await card.locator(".wishlist-offers-form").scrollIntoViewIfNeeded();
  expect(await noOverflow(page)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("form-390.png") });
  const before = (await calls(page)).filter((call: { path: string }) => call.path.endsWith("/opportunities")).length;
  await card.getByRole("button", { name: "Salva offerta" }).click();

  await expect(card.locator(".wishlist-offers-list > li")).toHaveCount(3);
  await expect(card.locator(".wishlist-offers-list > li").first()).toContainText("Cantina Ticino");
  await expect(card.locator(".wishlist-offers-list > li").first().locator(".offer-vat")).toHaveText("IVA escl.");
  const posted = (await calls(page)).find((call: { method: string; path: string }) => call.method === "POST" && call.path.endsWith("/offers"));
  expect(posted.body).toMatchObject({ price: 55.5, currency: "CHF", merchant_name: "Cantina Ticino", url: "https://cantina.example/offerta", shared: true, vat_included: false });
  // Valid for two weeks unless changed.
  const days = Math.round((new Date(`${posted.body.valid_until}T12:00:00`).getTime() - Date.now()) / 86_400_000);
  expect(days).toBeGreaterThanOrEqual(13);
  expect(days).toBeLessThanOrEqual(14);
  // The opportunity is recomputed after the change.
  await expect.poll(async () => (await calls(page)).filter((call: { path: string }) => call.path.endsWith("/opportunities")).length).toBeGreaterThan(before);

  await card.getByRole("button", { name: "Segnala un'offerta" }).click();
  await card.getByRole("spinbutton", { name: "Prezzo (CHF)" }).fill("50");
  await card.getByRole("textbox", { name: "Enoteca o negozio" }).fill("Cantina Ticino");
  await share.uncheck();
  await card.getByRole("button", { name: "Salva offerta" }).click();
  const privatePost = (await calls(page)).filter((call: { method: string; path: string }) => call.method === "POST" && call.path.endsWith("/offers")).at(-1);
  expect(privatePost.body.shared).toBe(false);
  expect(privatePost.body.vat_included).toBeNull();

  await card.locator(".wishlist-offers-list > li").filter({ hasText: "Enoteca Centrale" }).getByRole("button", { name: "Esaurita" }).click();
  await expect(card.locator(".wishlist-offers-list > li").filter({ hasText: "Enoteca Centrale" })).toHaveCount(0);
  expect((await calls(page)).some((call: { method: string; path: string }) => call.method === "POST" && call.path === "/api/v1/wine-offers/offer-community/sold-out")).toBe(true);
});

test("best opportunities sort first, and a wine without producer and vintage asks for them", async ({ page }) => {
  await openWishlist(page, 1440, 1000);
  const names = () => page.locator(".wishlist-row .wine-title").allTextContents();
  await expect(page.locator(".wishlist-row")).toHaveCount(3);
  expect((await names())[0]).toBe("Aglianico del Vulture");
  await page.locator("details.filter-panel > summary").filter({ visible: true }).click();
  await page.getByRole("combobox", { name: "Ordina" }).selectOption("opportunity");
  await expect.poll(async () => (await names())[0]).toBe("Barolo Cannubi");

  await page.locator(".wishlist-row").filter({ hasText: "Rosso della casa" }).getByRole("heading").click();
  const card = page.getByRole("region", { name: "Offerte" }).filter({ visible: true });
  await expect(card).toContainText("Aggiungi produttore e annata per vedere e segnalare le offerte su questo vino.");
  await expect(card.getByRole("button", { name: "Segnala un'offerta" })).toHaveCount(0);
  expect(await noOverflow(page)).toBe(true);
});

for (const width of [360, 390, 430]) {
  test(`pasting a merchant's offer lets the AI fill the form, to check before saving (${width})`, async ({ page }, testInfo) => {
    await openWishlist(page, width);
    await page.locator(".wishlist-row").filter({ hasText: "Barolo Cannubi" }).getByRole("heading", { name: /Barolo Cannubi/ }).click();
    const card = page.getByRole("dialog", { name: "Barolo Cannubi" }).getByRole("region", { name: "Offerte" });
    await card.getByRole("button", { name: "Segnala un'offerta" }).click();
    const fill = card.getByRole("button", { name: /Compila con AI/ });
    await expect(fill).toBeDisabled();
    const newsletter = "Vinoteca Milano - Brezza Barolo Cannubi a 59,90 euro fino al 1 febbraio. https://vinoteca.example/cannubi";
    await card.getByRole("textbox", { name: /Incolla il testo dell'offerta/ }).fill(newsletter);
    await fill.click();

    await expect(card.getByRole("spinbutton", { name: "Prezzo (EUR)" })).toHaveValue("59.9");
    await expect(card.getByRole("textbox", { name: "Enoteca o negozio" })).toHaveValue("Vinoteca Milano");
    await expect(card.getByRole("textbox", { name: "Link (facoltativo)" })).toHaveValue("https://vinoteca.example/cannubi");
    await expect(card.getByRole("combobox", { name: "IVA" })).toHaveValue("yes");
    const notes = card.locator(".wishlist-offers-read-notes");
    await expect(notes).toContainText("Verifica che l'offerta sia proprio per questo vino.");
    await expect(notes).toContainText("Prezzo in EUR: le occasioni si confrontano solo con i prezzi in CHF.");
    await expect(notes).toContainText("Prezzo valido per l'acquisto di 6 bottiglie.");
    const extract = (await calls(page)).find((call: { path: string }) => call.path.endsWith("/offers/extract"));
    expect(extract.body).toEqual({ text: newsletter, locale: "it" });
    // Nothing is saved until the user confirms.
    expect((await calls(page)).some((call: { method: string; path: string }) => call.method === "POST" && call.path.endsWith("/offers"))).toBe(false);
    await card.locator(".wishlist-offers-paste").scrollIntoViewIfNeeded();
    expect(await noOverflow(page)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`paste-${width}.png`) });

    await card.getByRole("button", { name: "Salva offerta" }).click();
    await expect(card.locator(".wishlist-offers-list > li").first()).toContainText("Vinoteca Milano");
    const posted = (await calls(page)).find((call: { method: string; path: string }) => call.method === "POST" && call.path.endsWith("/offers"));
    expect(posted.body).toMatchObject({ price: 59.9, currency: "EUR", merchant_name: "Vinoteca Milano", url: "https://vinoteca.example/cannubi", valid_until: "2099-02-01", shared: true, vat_included: true });
  });
}
