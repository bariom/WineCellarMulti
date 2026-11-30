import { expect, test, type Page } from "@playwright/test";
import { mockApi, session, memberships, wine } from "./fixtures/app";

const until = "2099-12-13";
const offer = (id: string, price: string, merchant: string, extra: Record<string, unknown> = {}) => ({
  id, price, currency: "CHF", market_country: "CH", merchant_name: merchant, url: "", valid_until: until, shared: true, mine: false, curated: true, reported_at: "2026-11-30T08:00:00Z", ...extra,
});
const market = [
  {
    wine: { identity_id: "id-sassicaia", name: "Sassicaia", producer: "Tenuta San Guido", vintage: "2020", format: "75 cl", type: "Red", region: "Toscana", appellation: "Bolgheri Sassicaia DOC", country: "Italia" },
    offers: [offer("o-1", "179.00", "Enoteca Centrale", { url: "https://merchant.example/sassicaia" }), offer("o-2", "189.00", "Vini Lugano", { curated: false })],
    taste: { score: 0.82, confidence: 0.6, matching_traits: ["body"] }, in_wishlist: false, cellar_bottles: 0,
  },
  {
    wine: { identity_id: "id-chablis", name: "Chablis Premier Cru Montée de Tonnerre", producer: "Domaine Raveneau", vintage: "2021", format: "75 cl", type: "White", region: "Bourgogne", appellation: "Chablis 1er Cru", country: "Francia" },
    offers: [offer("o-3", "96.50", "Cave du Lac")],
    taste: { score: 0.41, confidence: 0.5, matching_traits: [] }, in_wishlist: true, cellar_bottles: 2,
  },
  {
    wine: { identity_id: "id-franciacorta", name: "Franciacorta Brut", producer: "Ca' del Bosco", vintage: "NV", format: "75 cl", type: "Sparkling", region: "Lombardia", appellation: "Franciacorta DOCG", country: "Italia" },
    offers: [offer("o-4", "38.00", "Enoteca Centrale")],
    taste: { score: null, confidence: 0, matching_traits: [] }, in_wishlist: false, cellar_bottles: 0,
  },
];

async function openOffers(page: Page, width: number, height: number, theme = "light", admin = false) {
  await page.setViewportSize({ width, height });
  await mockApi(page, [], true, memberships, [wine], { ...session, membership_role: "owner", locale: "it", market_country: "CH", theme_preference: theme, is_app_admin: admin });
  await page.addInitScript(({ market }) => {
    const original = window.fetch.bind(window);
    const log = (entry: unknown) => sessionStorage.setItem("calls", JSON.stringify([...JSON.parse(sessionStorage.getItem("calls") || "[]"), entry]));
    const json = (body: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    window.fetch = async (input, init) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url, location.origin);
      const method = init?.method || "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      if (url.pathname === "/api/v1/wine-offers/market") return json(market);
      if (url.pathname === "/api/v1/wishlist" && method === "POST") { log({ method, path: url.pathname, body }); return json({ id: "wish-new", ...body }, 201); }
      if (url.pathname === "/api/v1/admin/wine-offers/extract") {
        log({ method, path: url.pathname, body });
        return json({ merchant_name: "Enoteca Centrale", warnings: ["Prezzo a cartone per il Brunello: diviso per 6."], rows: [
          { name: "Sassicaia", producer: "Tenuta San Guido", vintage: "2020", format: "75 cl", type: "Red", region: "Toscana", appellation: "", country: "Italia", price: "179.00", currency: "CHF", url: "", valid_until: null },
          { name: "Brunello di Montalcino", producer: "", vintage: "2019", format: "75 cl", type: "Red", region: "Toscana", appellation: "", country: "Italia", price: "52.00", currency: "CHF", url: "", valid_until: null },
        ] });
      }
      if (url.pathname === "/api/v1/admin/wine-offers" && method === "POST") { log({ method, path: url.pathname, body }); return json({ published: body.rows.length }, 201); }
      if (url.pathname === "/api/v1/admin/wine-offers") return json(JSON.parse(sessionStorage.getItem("published") || "null") ?? [
        { ...market[0].offers[1], name: "Sassicaia", producer: "Tenuta San Guido", vintage: "2020", format: "75 cl", source: "community", sold_out: false },
      ]);
      if (url.pathname === "/api/v1/admin/wine-offers/enrichment") return json({ wines: 3, in_catalog: 3, missing_grapes_or_country: 1, missing_sensory_profile: 2, completion_running: false });
      if (url.pathname.startsWith("/api/v1/admin/wine-offers/enrichment/")) { log({ method, path: url.pathname, body }); return json(url.pathname.endsWith("sensory") ? { run_id: "run-1", total: 2 } : { started: true }, 202); }
      if (url.pathname.startsWith("/api/v1/admin/wine-offers/") && method === "DELETE") { log({ method, path: url.pathname }); sessionStorage.setItem("published", "[]"); return json(null, 204); }
      return original(input, init);
    };
  }, { market });
  await page.goto("/");
}

const calls = (page: Page) => page.evaluate(() => JSON.parse(sessionStorage.getItem("calls") || "[]"));
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

async function openSettings(page: Page, width: number) {
  if (width < 1100) {
    await page.getByRole("navigation", { name: "Navigazione principale" }).getByRole("button", { name: "Menu", exact: true }).click();
    await page.getByRole("dialog", { name: "Menu di navigazione" }).getByRole("button", { name: "Impostazioni", exact: true }).click();
  } else {
    await page.getByRole("button", { name: "Impostazioni", exact: true }).first().click();
  }
}

async function goToOffers(page: Page, width: number) {
  if (width < 1100) {
    await page.getByRole("navigation", { name: "Navigazione principale" }).getByRole("button", { name: "Menu", exact: true }).click();
    await page.getByRole("dialog", { name: "Menu di navigazione" }).getByRole("button", { name: "Offerte", exact: true }).click();
  } else {
    await page.getByRole("button", { name: "Offerte", exact: true }).first().click();
  }
  await expect(page.getByRole("heading", { name: "Offerte in corso" })).toBeVisible();
}

for (const [width, height, theme] of [[360, 800, "light"], [390, 844, "dark"], [430, 932, "light"], [1440, 900, "dark"]] as const) {
  test(`current offers list each wine with its best price and the affinity to the user's taste (${width}, ${theme})`, async ({ page }, testInfo) => {
    await openOffers(page, width, height, theme);
    await goToOffers(page, width);
    const view = page.getByRole("region", { name: "Offerte in corso" });
    await expect(view).toContainText("in Svizzera");
    await expect(view).toContainText("3 vini in offerta");
    const cards = view.locator(".market-offer-card");
    await expect(cards).toHaveCount(3);
    // By affinity: the best-matching wine first, the unknown last.
    await expect(cards.nth(0)).toContainText("Sassicaia");
    await expect(cards.nth(0)).toContainText("Molto nel tuo stile · 82%");
    await expect(cards.nth(0)).toContainText("CHF 179");
    await expect(cards.nth(0)).toContainText("Selezione Vinaris");
    await expect(cards.nth(0).getByRole("link", { name: "Enoteca Centrale" })).toHaveAttribute("href", "https://merchant.example/sassicaia");
    await expect(cards.nth(1)).toContainText("Lontano dal tuo gusto · 41%");
    await expect(cards.nth(1)).toContainText("In cantina: 2");
    await expect(cards.nth(1).getByRole("button", { name: "Già in wishlist" })).toBeDisabled();
    await expect(cards.nth(2)).toContainText("Affinità non ancora stimabile");
    await cards.nth(0).getByRole("button", { name: "1 altra offerta" }).click();
    await expect(cards.nth(0)).toContainText("Vini Lugano");
    expect(await noOverflow(page)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`offers-${width}-${theme}.png`), fullPage: width >= 1100 });
  });
}

test("offers can be sorted, filtered by type and searched, and a wine is added to the wishlist at its offer price", async ({ page }) => {
  await openOffers(page, 390, 844);
  await goToOffers(page, 390);
  const view = page.getByRole("region", { name: "Offerte in corso" });
  const names = () => view.locator(".market-offer-card h2").allTextContents();
  await view.getByRole("combobox", { name: "Ordina" }).selectOption("price");
  expect((await names())[0]).toContain("Franciacorta");
  await view.getByRole("button", { name: "Bianchi" }).click();
  expect(await names()).toEqual([expect.stringContaining("Chablis")]);
  await view.getByRole("button", { name: "Tutti" }).click();
  await view.getByRole("textbox", { name: "Cerca" }).fill("bolgheri");
  expect(await names()).toEqual([expect.stringContaining("Sassicaia")]);

  await view.locator(".market-offer-card").first().getByRole("button", { name: "Aggiungi alla wishlist" }).click();
  await expect(view.locator(".market-offer-card").first().getByRole("button", { name: "Già in wishlist" })).toBeVisible();
  const posted = (await calls(page)).find((call: { path: string; method: string }) => call.method === "POST" && call.path === "/api/v1/wishlist");
  expect(posted.body).toMatchObject({ name: "Sassicaia", producer: "Tenuta San Guido", vintage: "2020", region: "Toscana", currency: "CHF", target_price: 179, merchant: "Enoteca Centrale" });
});

for (const [width, height] of [[390, 844], [1440, 900]] as const) {
  test(`an admin publishes a merchant's list read by AI, enriches the catalog and moderates offers (${width})`, async ({ page }, testInfo) => {
    await openOffers(page, width, height, "light", true);
    await openSettings(page, width);
    await page.getByRole("tab", { name: "Offerte", exact: true }).click();
    const panel = page.getByRole("region", { name: "Pubblica le offerte di un'enoteca" });
    await expect(panel.getByRole("button", { name: /Leggi con AI/ })).toBeDisabled();
    await panel.getByRole("textbox", { name: "Testo dell'offerta" }).fill("Enoteca Centrale: Sassicaia 2020 CHF 179, Brunello 2019 cartone da 6 CHF 312");
    await panel.getByRole("button", { name: /Leggi con AI/ }).click();
    await expect(panel.getByRole("textbox", { name: "Enoteca", exact: true })).toHaveValue("Enoteca Centrale");
    await expect(panel).toContainText("Prezzo a cartone per il Brunello: diviso per 6.");
    const rows = panel.locator(".admin-offers-review li");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(1)).toHaveClass(/is-incomplete/);
    await expect(panel.getByRole("button", { name: "Pubblica 1 offerte in CH" })).toBeEnabled();
    await rows.nth(1).getByRole("textbox", { name: "Produttore" }).fill("Biondi-Santi");
    await expect(panel.getByRole("button", { name: "Pubblica 2 offerte in CH" })).toBeEnabled();
    expect(await noOverflow(page)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`admin-review-${width}.png`), fullPage: true });
    await panel.getByRole("button", { name: "Pubblica 2 offerte in CH" }).click();
    await expect(panel).toContainText("2 offerte pubblicate.");
    const published = (await calls(page)).find((call: { path: string; method: string }) => call.method === "POST" && call.path === "/api/v1/admin/wine-offers");
    expect(published.body.market_country).toBe("CH");
    expect(published.body.merchant_name).toBe("Enoteca Centrale");
    expect(published.body.rows[1]).toMatchObject({ name: "Brunello di Montalcino", producer: "Biondi-Santi", vintage: "2019", price: 52, currency: "CHF" });
    expect(published.body.rows[0].valid_until).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    await panel.getByRole("button", { name: "1. Completa uve e origine" }).click();
    await expect(panel).toContainText("Ricerca di uve e origine avviata.");
    await panel.getByRole("button", { name: "2. Calcola profili sensoriali" }).click();
    await expect(panel).toContainText("Calcolo avviato per 2 profili sensoriali.");
    const enrichment = (await calls(page)).filter((call: { path: string }) => call.path.includes("/enrichment/")).map((call: { path: string }) => call.path);
    expect(enrichment).toEqual(["/api/v1/admin/wine-offers/enrichment/catalog", "/api/v1/admin/wine-offers/enrichment/sensory"]);

    await expect(panel.locator(".admin-offers-published li")).toHaveCount(1);
    await panel.locator(".admin-offers-published li").getByRole("button", { name: "Elimina" }).click();
    await expect(panel).toContainText("Nessuna offerta attiva.");
    expect(await noOverflow(page)).toBe(true);
  });
}

test("the admin offers tab is only for app admins", async ({ page }) => {
  await openOffers(page, 390, 844, "light", false);
  await openSettings(page, 390);
  await expect(page.getByRole("tab").first()).toBeVisible();
  await expect(page.getByRole("tab", { name: "Offerte", exact: true })).toHaveCount(0);
});
