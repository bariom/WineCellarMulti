import { expect, test, type Page } from "@playwright/test";
import { mockApi, session, memberships, wine } from "./fixtures/app";

const until = "2099-12-13";
const offer = (id: string, price: string, merchant: string, extra: Record<string, unknown> = {}) => ({
  id, price, currency: "CHF", market_country: "CH", merchant_name: merchant, url: "", valid_until: until, shared: true, mine: false, curated: true, reported_at: "2026-11-30T08:00:00Z", ...extra,
});
const market = [
  {
    wine: { identity_id: "id-sassicaia", name: "Sassicaia", producer: "Tenuta San Guido", vintage: "2020", format: "75 cl", type: "Red", region: "Toscana", appellation: "Bolgheri Sassicaia DOC", country: "Italia", photo_thumbnail_url: wine.photo_thumbnail_url },
    offers: [offer("o-1", "179.00", "Enoteca Centrale", { url: "https://merchant.example/sassicaia", vat_included: true }), offer("o-2", "189.00", "Vini Lugano", { curated: false })],
    taste: { score: 0.82, confidence: 0.6, matching_traits: ["body"] }, in_wishlist: false, cellar_bottles: 0,
  },
  {
    wine: { identity_id: "id-chablis", name: "Chablis Premier Cru Montée de Tonnerre", producer: "Domaine Raveneau", vintage: "2021", format: "75 cl", type: "White", region: "Bourgogne", appellation: "Chablis 1er Cru", country: "Francia" },
    offers: [offer("o-3", "96.50", "Cave du Lac", { vat_included: false })],
    taste: { score: 0.41, confidence: 0.5, matching_traits: [] }, in_wishlist: true, cellar_bottles: 2,
  },
  {
    wine: { identity_id: "id-franciacorta", name: "Franciacorta Brut", producer: "Ca' del Bosco", vintage: "NV", format: "75 cl", type: "Sparkling", region: "Lombardia", appellation: "Franciacorta DOCG", country: "Italia" },
    offers: [offer("o-4", "38.00", "Enoteca Centrale")],
    taste: { score: null, confidence: 0, matching_traits: [] }, in_wishlist: false, cellar_bottles: 0,
  },
];

const inbox = {
  configured: true,
  folder: "Offerte",
  senders: [{ id: "s-1", sender: "@enoteca-centrale.example", merchant_name: "Enoteca Centrale", market_country: "CH" }],
  messages: [
    {
      id: "mail-1", sender: "news@enoteca-centrale.example", subject: "Le offerte di dicembre: Toscana e Piemonte", received_at: "2026-11-30T07:00:00Z", status: "review",
      merchant_name: "Enoteca Centrale", market_country: "CH", sender_verified: true, warnings: ["Prezzo a cartone per il Tignanello: diviso per 6."], error: "", created_at: "2026-11-30T07:05:00Z",
      drafts: [
        { name: "Sassicaia", producer: "Tenuta San Guido", vintage: "2020", format: "75 cl", type: "Red", region: "Toscana", appellation: "", country: "Italia", price: "179.00", currency: "CHF", url: "https://enoteca-centrale.example/sassicaia", valid_until: "2099-12-10" },
        { name: "Tignanello", producer: "", vintage: "2021", format: "75 cl", type: "Red", region: "Toscana", appellation: "", country: "Italia", price: "118.00", currency: "CHF", url: "", valid_until: null },
      ],
    },
    {
      id: "mail-2", sender: "promo@cave-nuove.example", subject: "Black Friday", received_at: "2026-11-28T07:00:00Z", status: "ignored",
      merchant_name: "", market_country: "", sender_verified: false, warnings: [], error: "", created_at: "2026-11-28T07:05:00Z", drafts: [],
    },
  ],
};

async function openOffers(page: Page, width: number, height: number, theme = "light", admin = false, offers: unknown[] = market, updates: { offers: number; news: number } | null = null, lists: unknown[] | null = null) {
  await page.setViewportSize({ width, height });
  await mockApi(page, [], true, memberships, [wine], { ...session, membership_role: "owner", locale: "it", market_country: "CH", theme_preference: theme, is_app_admin: admin });
  await page.addInitScript(({ market, inbox, updates, lists }) => {
    const original = window.fetch.bind(window);
    const log = (entry: unknown) => sessionStorage.setItem("calls", JSON.stringify([...JSON.parse(sessionStorage.getItem("calls") || "[]"), entry]));
    const json = (body: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    window.fetch = async (input, init) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url, location.origin);
      const method = init?.method || "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      if (url.pathname === "/api/v1/wine-offers/market") return json(market);
      if (lists && url.pathname === "/api/v1/wishlist/lists" && method === "GET") return json(lists);
      if (updates && url.pathname.startsWith("/api/v1/updates")) {
        const counts = JSON.parse(sessionStorage.getItem("updates") || "null") ?? updates;
        if (method === "POST") {
          log({ method, path: url.pathname, body });
          sessionStorage.setItem("updates", JSON.stringify({ ...counts, [body.section]: 0 }));
          return json(null, 204);
        }
        return json(counts);
      }
      const mailbox = () => JSON.parse(sessionStorage.getItem("inbox") || "null") ?? inbox;
      const setStatus = (id: string, status: string) => sessionStorage.setItem("inbox", JSON.stringify({ ...mailbox(), messages: mailbox().messages.map((mail: { id: string }) => mail.id === id ? { ...mail, status } : mail) }));
      if (url.pathname === "/api/v1/admin/wine-offers/inbox") return json(mailbox());
      if (url.pathname.startsWith("/api/v1/admin/wine-offers/inbox/")) {
        log({ method, path: url.pathname, body });
        if (url.pathname.endsWith("/dismiss")) { setStatus(url.pathname.split("/").at(-2) || "", "dismissed"); return json(null, 204); }
        if (url.pathname.endsWith("/senders")) { sessionStorage.setItem("inbox", JSON.stringify({ ...mailbox(), senders: [...mailbox().senders, { id: "s-new", ...body }] })); return json({ id: "s-new", ...body }, 201); }
        return json({ started: true }, 202);
      }
      if (url.pathname === "/api/v1/wishlist" && method === "POST") { log({ method, path: url.pathname, body }); return json({ id: "wish-new", ...body }, 201); }
      if (url.pathname === "/api/v1/admin/wine-offers/extract") {
        log({ method, path: url.pathname, body });
        return json({ merchant_name: "Enoteca Centrale", warnings: ["Prezzo a cartone per il Brunello: diviso per 6."], rows: [
          { name: "Sassicaia", producer: "Tenuta San Guido", vintage: "2020", format: "75 cl", type: "Red", region: "Toscana", appellation: "", country: "Italia", price: "179.00", currency: "CHF", url: "", valid_until: null, vat_included: true },
          { name: "Brunello di Montalcino", producer: "", vintage: "2019", format: "75 cl", type: "Red", region: "Toscana", appellation: "", country: "Italia", price: "52.00", currency: "CHF", url: "", valid_until: null },
        ] });
      }
      if (url.pathname === "/api/v1/admin/wine-offers" && method === "POST") {
        log({ method, path: url.pathname, body });
        if (body.inbox_message_id) setStatus(body.inbox_message_id, "published");
        return json({ published: body.rows.length }, 201);
      }
      if (url.pathname === "/api/v1/admin/wine-offers") return json(JSON.parse(sessionStorage.getItem("published") || "null") ?? [
        { ...market[0].offers[1], name: "Sassicaia", producer: "Tenuta San Guido", vintage: "2020", format: "75 cl", source: "community", sold_out: false },
      ]);
      if (url.pathname === "/api/v1/admin/wine-offers/enrichment") {
        // A test can script the status the panel polls: each read moves to the next frame.
        const frames = JSON.parse(sessionStorage.getItem("enrichment-frames") || "null");
        if (frames?.length) {
          if (frames.length > 1) sessionStorage.setItem("enrichment-frames", JSON.stringify(frames.slice(1)));
          return json(frames[0]);
        }
        return json({ wines: 3, in_catalog: 3, missing_grapes_or_country: 1, missing_sensory_profile: 2, completion_running: false });
      }
      if (url.pathname === "/api/v1/catalog-completion/cancel") { log({ method, path: url.pathname }); return json({ incomplete_count: 0, not_found_count: 0, job: null }); }
      if (url.pathname.startsWith("/api/v1/admin/wine-offers/enrichment/")) { log({ method, path: url.pathname, body }); return json(url.pathname.endsWith("sensory") ? { run_id: "run-1", total: 2 } : { started: true }, 202); }
      if (url.pathname.startsWith("/api/v1/admin/wine-offers/") && method === "PATCH") {
        log({ method, path: url.pathname, body });
        const id = url.pathname.split("/").at(-1);
        const current = JSON.parse(sessionStorage.getItem("published") || "[]");
        const next = current.map((item: { id: string }) => item.id === id ? { ...item, ...body, price: Number(body.price).toFixed(2) } : item);
        sessionStorage.setItem("published", JSON.stringify(next));
        return json(next.find((item: { id: string }) => item.id === id));
      }
      if (url.pathname.startsWith("/api/v1/admin/wine-offers/") && method === "DELETE") { log({ method, path: url.pathname }); sessionStorage.setItem("published", "[]"); return json(null, 204); }
      return original(input, init);
    };
  }, { market: offers as typeof market, inbox, updates, lists });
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
    // The merchant's page is the card's main action, beside the wishlist.
    const go = cards.nth(0).getByRole("link", { name: "Vai all'offerta su Enoteca Centrale" });
    await expect(go).toHaveAttribute("href", "https://merchant.example/sassicaia");
    await expect(go).toHaveAttribute("target", "_blank");
    const goBox = (await go.boundingBox())!;
    const card0 = (await cards.nth(0).boundingBox())!;
    expect(goBox.height).toBeGreaterThanOrEqual(36);
    expect(goBox.x).toBeGreaterThanOrEqual(card0.x);
    expect(goBox.x + goBox.width).toBeLessThanOrEqual(card0.x + card0.width);
    // Without a link there is nothing to open: no button, the merchant stays as text.
    await expect(cards.nth(1).locator(".market-offer-go")).toHaveCount(0);
    await expect(cards.nth(1).locator(".market-offer-merchant")).toHaveText("Cave du Lac");
    // Every card shows a bottle on its stage: the library photo, or the illustration in the wine's colour.
    await expect(cards.nth(0).locator(".market-offer-stage img")).toHaveAttribute("src", wine.photo_thumbnail_url);
    await expect(cards.nth(1).locator(".market-offer-stage .key-position-wine-illustration")).toBeVisible();
    for (const index of [0, 1, 2]) {
      const stage = (await cards.nth(index).locator(".market-offer-stage").boundingBox())!;
      const visual = (await cards.nth(index).locator(".market-offer-stage .key-position-bottle-visual > *").boundingBox())!;
      expect(visual.y).toBeGreaterThanOrEqual(stage.y - 1);
      expect(visual.y + visual.height).toBeLessThanOrEqual(stage.y + stage.height + 1);
      // The offer band and the actions sit below the wine, inside the card.
      const band = (await cards.nth(index).locator(".market-offer-deal").boundingBox())!;
      expect(band.y).toBeGreaterThanOrEqual(stage.y + stage.height - 1);
    }
    await expect(cards.nth(0).locator("h2")).toHaveCSS("font-family", /Newsreader/);
    // Each price says its market and, when the offer states it, whether VAT is included.
    await expect(cards.nth(0).locator(".market-offer-market")).toHaveText("Svizzera");
    await expect(cards.nth(0).locator(".offer-vat")).toHaveText("IVA incl.");
    await expect(cards.nth(1).locator(".offer-vat")).toHaveText("IVA escl.");
    await expect(cards.nth(2).locator(".offer-vat")).toHaveCount(0);
    // A compact banner: the offers start high on the page.
    const hero = (await view.locator(".market-offers-hero").boundingBox())!;
    expect(hero.height).toBeLessThanOrEqual(width >= 1440 ? 200 : 260);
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

for (const [width, height, theme] of [[360, 800, "light"], [390, 844, "dark"]] as const) {
  test(`a user without a taste profile is told how to get affinities, and offers are sorted by price (${width}, ${theme})`, async ({ page }, testInfo) => {
    const unprofiled = market.map((group) => ({ ...group, taste: { score: null, confidence: 0, matching_traits: [] } }));
    await openOffers(page, width, height, theme, false, unprofiled);
    await goToOffers(page, width);
    const view = page.getByRole("region", { name: "Offerte in corso" });
    const hint = view.getByRole("note");
    await expect(hint).toContainText("Il tuo gusto non è ancora profilato");
    await expect(hint).toContainText("Intanto le offerte sono ordinate per prezzo.");
    await expect(view.getByRole("combobox", { name: "Ordina" })).toHaveValue("price");
    const names = await view.locator(".market-offer-card h2").allTextContents();
    expect(names.map((name) => name.split(" ")[0])).toEqual(["Franciacorta", "Chablis", "Sassicaia"]);
    expect(await noOverflow(page)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`offers-unprofiled-${width}-${theme}.png`) });
    await hint.getByRole("button", { name: "Il mio profilo di gusto" }).click();
    await expect(page.getByRole("heading", { name: "Il mio gusto" })).toBeVisible();
  });
}

test("the desktop menu counts new offers and Wine Pulse articles until each page is opened", async ({ page }, testInfo) => {
  await openOffers(page, 1440, 900, "dark", false, market, { offers: 2, news: 12 });
  const tabs = page.locator(".view-tabs-navigation");
  const offersTab = tabs.getByRole("button", { name: /^Offerte/ });
  const pulseTab = tabs.getByRole("button", { name: /^Wine Pulse/ });
  await expect(offersTab).toHaveAccessibleName("Offerte (2 vini con nuove offerte)");
  await expect(offersTab.locator(".view-tab-new")).toHaveText(/^2/);
  await expect(pulseTab.locator(".view-tab-new")).toHaveText(/^9\+/);
  await expect(pulseTab).toHaveAccessibleName("Wine Pulse (12 nuove notizie)");
  await tabs.screenshot({ path: testInfo.outputPath("menu-new-1440.png") });

  await offersTab.click();
  await expect(page.getByRole("heading", { name: "Offerte in corso" })).toBeVisible();
  await expect(offersTab.locator(".view-tab-new")).toHaveCount(0);
  await expect(pulseTab.locator(".view-tab-new")).toHaveCount(1);
  await pulseTab.click();
  await expect(pulseTab.locator(".view-tab-new")).toHaveCount(0);
  const seen = (await calls(page)).filter((call: { path: string }) => call.path === "/api/v1/updates/seen").map((call: { body: { section: string } }) => call.body.section);
  expect(seen).toEqual(["offers", "news"]);

  // A reload keeps what was seen.
  await page.reload();
  await expect(tabs.getByRole("button", { name: "Offerte", exact: true })).toBeVisible();
  await expect(tabs.locator(".view-tab-new")).toHaveCount(0);
});

for (const [width, height] of [[360, 800], [390, 844], [430, 932]] as const) {
  test(`on a phone the menu button and its sheet show the new offers and articles (${width})`, async ({ page }, testInfo) => {
    await openOffers(page, width, height, "light", false, market, { offers: 3, news: 1 });
    const nav = page.getByRole("navigation", { name: "Navigazione principale" });
    const menu = nav.getByRole("button", { name: "Menu", exact: true });
    await expect(menu.locator(".mobile-menu-new")).toHaveText("4");
    expect(await noOverflow(page)).toBe(true);
    await nav.screenshot({ path: testInfo.outputPath(`menu-new-${width}.png`) });
    await menu.click();
    const sheet = page.getByRole("dialog", { name: "Menu di navigazione" });
    await expect(sheet.getByRole("button", { name: "Offerte (3 vini con nuove offerte)" })).toBeVisible();
    await expect(sheet.getByRole("button", { name: "Wine Pulse (1 nuova notizia)" })).toBeVisible();
    expect(await noOverflow(page)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`menu-sheet-new-${width}.png`) });
    await sheet.getByRole("button", { name: /^Offerte/ }).click();
    await expect(page.getByRole("heading", { name: "Offerte in corso" })).toBeVisible();
    await expect(menu.locator(".mobile-menu-new")).toHaveText("1");
  });
}

test("with several wishlists the user picks the list, and the add buttons line up across a row of cards", async ({ page }, testInfo) => {
  const lists = [
    { id: "list-main", household_id: "h", name: "Da comprare", description: "", item_count: 4, portfolio_strategy: null },
    { id: "list-gifts", household_id: "h", name: "Regali", description: "", item_count: 1, portfolio_strategy: null },
  ];
  // A long name on the first card: its button must stay level with its neighbours'.
  const offers = market.map((group, index) => index === 2 ? { ...group, wine: { ...group.wine, name: "Franciacorta Brut Cuvée Prestige Edizione Speciale Annata (Gift Box)" } } : group);
  await openOffers(page, 1440, 900, "light", false, offers, null, lists);
  await goToOffers(page, 1440);
  const view = page.getByRole("region", { name: "Offerte in corso" });
  await expect(view.locator(".market-offer-card")).toHaveCount(3);
  const bottoms = await view.locator(".market-offer-card").evaluateAll((cards) => cards.map((card) => {
    const button = card.querySelector(".market-offer-actions button")!.getBoundingClientRect();
    return Math.round(card.getBoundingClientRect().bottom - button.bottom);
  }));
  expect(new Set(bottoms).size).toBe(1);
  await page.screenshot({ path: testInfo.outputPath("offers-aligned-1440.png") });

  const card = view.locator(".market-offer-card").first();
  await card.getByRole("button", { name: "Aggiungi alla wishlist" }).click();
  const choice = card.getByRole("group", { name: "In quale wishlist?" });
  await expect(choice.getByRole("button")).toHaveText(["Da comprare", "Regali", "Annulla"]);
  await page.screenshot({ path: testInfo.outputPath("offers-list-choice-1440.png") });
  await choice.getByRole("button", { name: "Annulla" }).click();
  await expect(card.getByRole("button", { name: "Aggiungi alla wishlist" })).toBeVisible();
  await card.getByRole("button", { name: "Aggiungi alla wishlist" }).click();
  await choice.getByRole("button", { name: "Regali" }).click();
  await expect(card.getByRole("button", { name: "Già in wishlist" })).toBeVisible();
  const posted = (await calls(page)).find((call: { path: string; method: string }) => call.method === "POST" && call.path === "/api/v1/wishlist");
  expect(posted.body).toMatchObject({ wishlist_list_id: "list-gifts", name: "Sassicaia" });
});

test("on a phone the wishlist choice fits the card", async ({ page }, testInfo) => {
  const lists = [
    { id: "list-main", household_id: "h", name: "Da comprare", description: "", item_count: 4, portfolio_strategy: null },
    { id: "list-gifts", household_id: "h", name: "Regali per le feste", description: "", item_count: 1, portfolio_strategy: null },
  ];
  await openOffers(page, 360, 800, "dark", false, market, null, lists);
  await goToOffers(page, 360);
  const card = page.locator(".market-offer-card").first();
  await card.getByRole("button", { name: "Aggiungi alla wishlist" }).click();
  await expect(card.getByRole("group", { name: "In quale wishlist?" })).toBeVisible();
  await card.scrollIntoViewIfNeeded();
  expect(await noOverflow(page)).toBe(true);
  await card.screenshot({ path: testInfo.outputPath("offers-list-choice-360.png") });
});

// A special offer: Vinaris brokers it, so the user writes to Vinaris instead of seeing the merchant.
const specialMarket = [{
  ...market[0],
  offers: [offer("o-special", "149.00", "Vinaris", { special: true, vat_included: true }), market[0].offers[1]],
}, market[1]];

for (const [width, height] of [[360, 800], [390, 844], [1440, 900]] as const) {
  test(`a special offer asks to contact Vinaris with a ready mail instead of the merchant (${width})`, async ({ page }, testInfo) => {
    await openOffers(page, width, height, "light", false, specialMarket);
    await goToOffers(page, width);
    const card = page.locator(".market-offer-card").filter({ hasText: "Sassicaia" });
    await expect(card.locator(".market-offer-badges .is-special")).toHaveText("Offerta speciale");
    await expect(card.locator(".market-offer-badges .is-curated")).toHaveCount(0);
    await expect(card.locator(".market-offer-price")).not.toContainText("Vinaris");
    const contact = card.getByRole("link", { name: /Contattaci per usufruire di questa offerta/ });
    const href = (await contact.getAttribute("href"))!;
    expect(href.startsWith("mailto:info@vinaris.app?")).toBe(true);
    const mail = new URLSearchParams(href.split("?")[1]);
    expect(mail.get("subject")).toBe("Offerta speciale: Tenuta San Guido Sassicaia 2020 75 cl");
    expect(mail.get("body")).toContain("Tenuta San Guido Sassicaia 2020 75 cl a CHF 149 (IVA incl.) la bottiglia.");
    expect(mail.get("body")).toContain("Numero di bottiglie:");
    const box = (await card.boundingBox())!;
    const link = (await contact.boundingBox())!;
    expect(link.x).toBeGreaterThanOrEqual(box.x);
    expect(link.x + link.width).toBeLessThanOrEqual(box.x + box.width + 1);
    expect(await noOverflow(page)).toBe(true);
    await card.screenshot({ path: testInfo.outputPath(`special-${width}.png`) });
  });
}

test("the taste hint stays hidden once some affinity is known", async ({ page }) => {
  await openOffers(page, 390, 844);
  await goToOffers(page, 390);
  const view = page.getByRole("region", { name: "Offerte in corso" });
  await expect(view.locator(".market-offer-card")).toHaveCount(3);
  await expect(view.getByRole("note")).toHaveCount(0);
  await expect(view.getByRole("combobox", { name: "Ordina" })).toHaveValue("affinity");
});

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
    await expect(rows.nth(0).getByRole("combobox", { name: "IVA" })).toHaveValue("yes");
    await rows.nth(1).getByRole("combobox", { name: "IVA" }).selectOption("no");
    await expect(panel.getByRole("button", { name: "Pubblica 2 offerte in CH" })).toBeEnabled();
    expect(await noOverflow(page)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`admin-review-${width}.png`), fullPage: true });
    await panel.getByRole("checkbox", { name: /Offerta speciale Vinaris/ }).check();
    await panel.getByRole("button", { name: "Pubblica 2 offerte speciali in CH" }).click();
    await expect(panel).toContainText("2 offerte pubblicate.");
    const published = (await calls(page)).find((call: { path: string; method: string }) => call.method === "POST" && call.path === "/api/v1/admin/wine-offers");
    expect(published.body.market_country).toBe("CH");
    expect(published.body.merchant_name).toBe("Enoteca Centrale");
    expect(published.body.special).toBe(true);
    expect(published.body.rows[1]).toMatchObject({ name: "Brunello di Montalcino", producer: "Biondi-Santi", vintage: "2019", price: 52, currency: "CHF" });
    expect(published.body.rows[0].valid_until).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(published.body.rows.map((row: { vat_included: boolean | null }) => row.vat_included)).toEqual([true, false]);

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

const researchJob = (done: number, extra: Record<string, unknown> = {}) => ({
  status: "running", stop_reason: "", total: 6, done, completed: done ? done - 1 : 0, not_found: done ? 1 : 0, failed: 0,
  cost_usd: (done * 0.05).toFixed(2), budget_usd: "5", error: "",
  current: ["Château Clerc Milon Clerc Milon", "Arvi Rosso"],
  recent: done ? [
    { name: "Clos du Marquis", producer: "Château Léoville Las Cases", outcome: "completed" },
    { name: "Introvabile", producer: "Cantina Sconosciuta", outcome: "not_found" },
  ] : [],
  ...extra,
});
const status = (completion: unknown, sensory: unknown = null) => ({ wines: 6, in_catalog: 6, missing_grapes_or_country: 6, missing_sensory_profile: 6, completion_running: (completion as { status?: string } | null)?.status === "running", completion, sensory });

for (const [width, height] of [[360, 800], [390, 844], [1440, 900]] as const) {
  test(`the admin follows the AI research and the sensory profiles live (${width})`, async ({ page }, testInfo) => {
    await page.addInitScript((frames) => {
      if (!sessionStorage.getItem("enrichment-frames")) sessionStorage.setItem("enrichment-frames", JSON.stringify(frames));
    }, [
      status(researchJob(0)),
      status(researchJob(2)),
      status(researchJob(4)),
      status(researchJob(6, { status: "done", stop_reason: "finished", current: [] }), {
        status: "running", issue: "", total: 6, processed: 2, resolved: 2, skipped: 0, failed: 0, current: "Arvi Rosso",
        recent: [{ name: "Clos du Marquis", producer: "Château Léoville Las Cases", profiled: true }],
      }),
    ]);
    await openOffers(page, width, height, "light", true);
    await openSettings(page, width);
    await page.getByRole("tab", { name: "Offerte", exact: true }).click();
    const panel = page.getByRole("region", { name: "Pubblica le offerte di un'enoteca" });
    const research = panel.getByRole("region", { name: "Ricerca di uve e origine" });
    await expect(research).toContainText("In corso");
    await expect(research).toContainText("Sta cercando Château Clerc Milon Clerc Milon · Arvi Rosso");
    await expect(panel.getByRole("button", { name: "Ricerca in corso…" })).toBeDisabled();
    // The panel polls on its own: the counts and the feed move without pressing Aggiorna.
    await expect(research).toContainText("4 di 6 · 3 completati · 1 senza esito · $0.20 su $5.00");
    await expect(research.locator(".admin-ai-feed li")).toHaveCount(2);
    await expect(research.locator(".admin-ai-feed li").first()).toContainText("Château Léoville Las Cases Clos du Marquis");
    await expect(research.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "4");
    expect(await noOverflow(page)).toBe(true);
    await research.scrollIntoViewIfNeeded();
    await panel.locator(".admin-offers-enrichment").screenshot({ path: testInfo.outputPath(`ai-live-research-${width}.png`) });

    const profiles = panel.getByRole("region", { name: "Calcolo dei profili sensoriali" });
    await expect(research).toContainText("Completata");
    await expect(profiles).toContainText("Sta stimando Arvi Rosso");
    await expect(profiles).toContainText("2 di 6 · 2 profili pronti");
    await expect(panel.getByRole("button", { name: "2. Calcola profili sensoriali" })).toBeDisabled();
    for (const step of [research, profiles]) {
      const box = (await step.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
    }
    expect(await noOverflow(page)).toBe(true);
    await panel.locator(".admin-offers-enrichment").screenshot({ path: testInfo.outputPath(`ai-live-profiles-${width}.png`) });
  });
}

test("a running research can be stopped from the offers panel", async ({ page }) => {
  await page.addInitScript((frames) => {
    if (!sessionStorage.getItem("enrichment-frames")) sessionStorage.setItem("enrichment-frames", JSON.stringify(frames));
  }, [status(researchJob(2))]);
  await openOffers(page, 1440, 900, "light", true);
  await openSettings(page, 1440);
  await page.getByRole("tab", { name: "Offerte", exact: true }).click();
  const research = page.getByRole("region", { name: "Ricerca di uve e origine" });
  await research.getByRole("button", { name: "Interrompi" }).click();
  await expect.poll(async () => (await calls(page)).some((call: { path: string }) => call.path === "/api/v1/catalog-completion/cancel")).toBe(true);
});

for (const [width, height] of [[390, 844], [1440, 900]] as const) {
  test(`an admin reviews a merchant newsletter read from the mailbox and allows a new merchant (${width})`, async ({ page }, testInfo) => {
    await openOffers(page, width, height, "dark", true);
    await openSettings(page, width);
    await page.getByRole("tab", { name: "Offerte", exact: true }).click();
    const panel = page.getByRole("region", { name: "Pubblica le offerte di un'enoteca" });
    const mail = panel.getByRole("region", { name: "Posta offerte" });
    await expect(mail).toContainText("archiviate nella cartella «Offerte»");
    const pending = mail.locator(".admin-offers-mail-list").first().locator("li");
    await expect(pending).toHaveCount(1);
    await expect(pending).toContainText("Le offerte di dicembre");
    await expect(pending).toContainText("2 vini");
    await expect(pending).toContainText("Mittente verificato · news@enoteca-centrale.example");
    expect(await noOverflow(page)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`admin-inbox-${width}.png`), fullPage: true });

    await pending.getByRole("button", { name: "Rivedi" }).click();
    await expect(panel.locator(".admin-offers-review-source")).toContainText("Dalla newsletter «Le offerte di dicembre: Toscana e Piemonte»");
    await expect(panel.getByRole("textbox", { name: "Enoteca", exact: true })).toHaveValue("Enoteca Centrale");
    await expect(panel).toContainText("Prezzo a cartone per il Tignanello: diviso per 6.");
    const rows = panel.locator(".admin-offers-review li");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(1)).toHaveClass(/is-incomplete/);
    await rows.nth(1).getByRole("textbox", { name: "Produttore" }).fill("Antinori");
    expect(await noOverflow(page)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`admin-inbox-review-${width}.png`), fullPage: true });
    await panel.getByRole("button", { name: "Pubblica 2 offerte in CH" }).click();
    await expect(panel).toContainText("2 offerte pubblicate.");
    const published = (await calls(page)).find((call: { path: string; method: string }) => call.method === "POST" && call.path === "/api/v1/admin/wine-offers");
    expect(published.body).toMatchObject({ inbox_message_id: "mail-1", merchant_name: "Enoteca Centrale", market_country: "CH" });
    expect(published.body.rows[0]).toMatchObject({ name: "Sassicaia", price: 179, url: "https://enoteca-centrale.example/sassicaia", valid_until: "2099-12-10" });
    expect(published.body.rows[1]).toMatchObject({ name: "Tignanello", producer: "Antinori", price: 118 });
    await expect(mail).toContainText("Nessuna newsletter da rivedere.");

    // A newsletter from a sender not yet allowed: allow its domain.
    await mail.getByText("Altri messaggi (2)").click();
    await expect(mail.locator(".admin-offers-mail-more")).toContainText("promo@cave-nuove.example");
    await expect(mail.locator(".admin-offers-mail-more")).toContainText("Mittente non ammesso");
    await mail.getByRole("button", { name: "Ammetti mittente" }).click();
    await expect(mail.getByRole("textbox", { name: "Indirizzo o @dominio" })).toHaveValue("@cave-nuove.example");
    await mail.getByRole("textbox", { name: "Nome enoteca" }).fill("Cave Nuove");
    await mail.getByRole("button", { name: "Ammetti", exact: true }).click();
    await expect(panel).toContainText("Enoteca ammessa.");
    await expect(mail).toContainText("Enoteche ammesse (2)");
    const allowed = (await calls(page)).find((call: { path: string }) => call.path === "/api/v1/admin/wine-offers/inbox/senders");
    expect(allowed.body).toEqual({ sender: "@cave-nuove.example", merchant_name: "Cave Nuove", market_country: "CH" });

    await mail.getByRole("button", { name: "Controlla ora" }).click();
    await expect(panel).toContainText("Controllo della casella avviato");
    expect(await noOverflow(page)).toBe(true);
  });
}

const curatedOffer = { ...market[0].offers[0], name: "Sassicaia", producer: "Tenuta San Guido", vintage: "2020", format: "75 cl", source: "curated", sold_out: false, vat_included: null, special: false };

for (const [width, height] of [[390, 844], [1440, 900]] as const) {
  test(`an admin corrects an offer already on the market (${width})`, async ({ page }, testInfo) => {
    await page.addInitScript((offers) => {
      if (!sessionStorage.getItem("published")) sessionStorage.setItem("published", JSON.stringify(offers));
    }, [curatedOffer]);
    await openOffers(page, width, height, "light", true);
    await openSettings(page, width);
    await page.getByRole("tab", { name: "Offerte", exact: true }).click();
    const panel = page.getByRole("region", { name: "Pubblica le offerte di un'enoteca" });
    const row = panel.locator(".admin-offers-published li").filter({ hasText: "Sassicaia" });
    await row.getByRole("button", { name: "Modifica" }).click();
    const editor = row.getByRole("form", { name: "Modifica offerta" });
    // The form starts from the offer as it is.
    await expect(editor.getByRole("spinbutton", { name: "Prezzo" })).toHaveValue("179");
    await expect(editor.getByRole("textbox", { name: "Enoteca" })).toHaveValue("Enoteca Centrale");
    await expect(editor.getByRole("textbox", { name: "Link" })).toHaveValue("https://merchant.example/sassicaia");
    await editor.getByRole("spinbutton", { name: "Prezzo" }).fill("169.5");
    await editor.getByRole("combobox", { name: "IVA" }).selectOption("yes");
    await editor.getByRole("checkbox", { name: /Offerta speciale Vinaris/ }).check();
    expect(await noOverflow(page)).toBe(true);
    await editor.scrollIntoViewIfNeeded();
    await row.screenshot({ path: testInfo.outputPath(`edit-offer-${width}.png`) });
    await editor.getByRole("button", { name: "Salva modifiche" }).click();

    await expect(panel).toContainText("Offerta aggiornata.");
    await expect(editor).toHaveCount(0);
    await expect(row).toContainText("CHF 169.50");
    await expect(row).toContainText("IVA incl.");
    await expect(row).toContainText("Offerta speciale");
    const patch = (await calls(page)).find((call: { method: string }) => call.method === "PATCH");
    expect(patch.path).toBe(`/api/v1/admin/wine-offers/${curatedOffer.id}`);
    expect(patch.body).toEqual({ price: 169.5, currency: "CHF", market_country: "CH", merchant_name: "Enoteca Centrale", url: "https://merchant.example/sassicaia", valid_until: until, vat_included: true, special: true });
  });
}

test("a newsletter can be dismissed without publishing", async ({ page }) => {
  await openOffers(page, 390, 844, "light", true);
  await openSettings(page, 390);
  await page.getByRole("tab", { name: "Offerte", exact: true }).click();
  const mail = page.getByRole("region", { name: "Posta offerte" });
  await mail.getByRole("button", { name: "Rivedi" }).click();
  await expect(page.locator(".admin-offers-review li")).toHaveCount(2);
  await mail.getByRole("button", { name: "Scarta" }).click();
  await expect(mail).toContainText("Nessuna newsletter da rivedere.");
  await expect(page.locator(".admin-offers-review")).toHaveCount(0);
  const paths = (await calls(page)).map((call: { path: string }) => call.path);
  expect(paths).toContain("/api/v1/admin/wine-offers/inbox/mail-1/dismiss");
});

test("the admin offers tab is only for app admins", async ({ page }) => {
  await openOffers(page, 390, 844, "light", false);
  await openSettings(page, 390);
  await expect(page.getByRole("tab").first()).toBeVisible();
  await expect(page.getByRole("tab", { name: "Offerte", exact: true })).toHaveCount(0);
});
