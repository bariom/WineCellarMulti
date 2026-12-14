import { expect, test } from "@playwright/test";
import { wine, session, memberships, mockApi } from "./fixtures/app";

// One page per focus, measured at every width: loading the app once per focus instead of
// once per width keeps the same checks at a quarter of the cost.
for (const focus of ["daily", "balanced", "value", "readiness", "timeline", "data", "taste"]) {
  test(`editorial dashboard ${focus}`, { tag: "@visual" }, async ({ page }, testInfo) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 360, height: 844 });
    await mockApi(page, [], false, memberships, [wine], { ...session, dashboard_focus: focus });
    await page.goto("/");
    for (const width of [360, 390, 430, 1440]) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
      await page.evaluate(() => window.scrollTo(0, 0));
      const dashboard = page.locator(".home-dashboard-secondary");
      await expect(dashboard).toBeVisible();
      const heading = dashboard.locator(focus === "taste" ? ".taste-dashboard-carousel h2" : ".hero-copy h2").first();
      await expect(heading).toBeVisible();
      await expect(heading).toHaveCSS("font-family", /^"Newsreader Variable", /);
      if (width < 900) {
        const header = page.locator(".cellar-home-hero");
        await expect(header).toBeVisible();
        const navigation = dashboard.locator(".dashboard-focus-navigation");
        const nav = (await navigation.boundingBox())!;
        const title = (await heading.boundingBox())!;
        expect(nav.y).toBeGreaterThanOrEqual((await header.boundingBox())!.y + (await header.boundingBox())!.height);
        expect(nav.y + nav.height).toBeLessThanOrEqual(title.y);
        expect(nav.y + nav.height).toBeLessThan((await page.locator(".mobile-bottom-navigation").boundingBox())!.y);
        await expect(page.locator(".cellar-home-search")).toBeVisible();
      }
      if (focus !== "taste" && width < 900) {
        const hero = (await dashboard.locator(".hero-panel").boundingBox())!;
        expect(hero.height).toBeLessThanOrEqual(210);
        for (const kpi of await dashboard.locator(".hero-kpi").all()) {
          const label = (await kpi.locator(":scope > span").boundingBox())!;
          const value = (await kpi.locator(":scope > strong").boundingBox())!;
          expect(label.y + label.height).toBeLessThanOrEqual(value.y);
          const bounds = (await kpi.boundingBox())!;
          expect(value.x).toBeGreaterThanOrEqual(bounds.x);
          expect(value.x + value.width).toBeLessThanOrEqual(bounds.x + bounds.width);
          await expect(kpi).toHaveCSS("border-radius", "14px");
        }
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
      const card = dashboard.locator(".dashboard-card").first();
      if (await card.count()) {
        await expect(card).toHaveCSS("border-radius", width < 900 ? "14px" : "0px");
        const bounds = (await card.boundingBox())!;
        if (width < 900 && focus !== "taste") {
          const hero = (await dashboard.locator(".hero-panel").boundingBox())!;
          // The shared cellar masthead adds context above the focus-specific summary.
          // Check real section order instead of tying the first card to an absolute page offset.
          expect(bounds.y).toBeGreaterThanOrEqual(hero.y + hero.height);
        }
        expect(bounds.x).toBeGreaterThanOrEqual(0);
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
        const title = card.locator(".card-heading h2").first();
        if (await title.count()) {
          const titleBounds = (await title.boundingBox())!;
          expect(titleBounds.x + titleBounds.width).toBeLessThanOrEqual(bounds.x + bounds.width);
        }
      }
      if (focus === "daily") {
        await expect(dashboard.locator(".daily-board-pick")).toBeVisible();
        // Nothing on this view moves by itself any more.
        await expect(dashboard.locator(".dashboard-bottle-slideshow")).toHaveCount(0);
      }
      if (focus === "value" && width === 1440) {
        const tile = dashboard.locator(".top-value-showcase-item").first();
        const image = (await tile.locator("img").boundingBox())!;
        const copy = (await tile.locator(".top-value-showcase-copy").boundingBox())!;
        expect(image.y + image.height).toBeLessThanOrEqual(copy.y);
      }
      if (width === 390 || width === 1440) await page.screenshot({ path: testInfo.outputPath(`${focus}-${width}.png`), fullPage: true, animations: "disabled" });
      if (focus === "balanced" && width === 390) {
        await expect(page).toHaveScreenshot("balanced-home-compact.png", { fullPage: true, animations: "disabled" });
      }
    }
  });
}

for (const theme of ["maison-champagne", "pietra-vigna", "cave-privee"]) {
  test(`premium theme ${theme} fits every width`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await mockApi(page, [], false, memberships, [wine], { ...session, theme_preference: theme });
    await page.goto("/");
    await expect(page.locator(".home-dashboard")).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    for (const width of [360, 430, 1440]) {
      await page.setViewportSize({ width, height: width === 360 ? 800 : 932 });
      await page.evaluate(() => window.scrollTo(0, 0));
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`premium-${theme}-${width}.png`), animations: "disabled" });
    }
  });
}

test("editorial surfaces respect every user theme", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockApi(page, [], false, memberships, [wine], { ...session, dashboard_focus: "daily" });
  await page.goto("/");
  const surfaceCard = page.locator(".daily-board-lower .dashboard-card").first();
  await expect(surfaceCard).toBeVisible();
  for (const theme of ["light", "dark", "private-cellar", "atelier", "maison-champagne", "pietra-vigna", "cave-privee"]) {
    await page.evaluate((selected) => document.documentElement.setAttribute("data-theme", selected), theme);
    await expect(page.locator(".authenticated-app-shell")).toHaveCSS("background-image", "none");
    // Theme changes animate surfaces; compare their settled colors.
    await expect.poll(() => page.evaluate(() => {
      const probe = document.createElement("span");
      // The mobile Home paper is tinted while remaining derived from the active theme.
      probe.style.backgroundColor = "color-mix(in srgb, var(--surface) 88%, #c5ad86)";
      document.body.append(probe);
      const surface = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return surface === getComputedStyle(document.querySelector(".daily-board-lower .dashboard-card")!).backgroundColor;
    })).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    if (["light", "atelier", "private-cellar", "cave-privee"].includes(theme)) {
      await page.screenshot({ path: testInfo.outputPath(`surfaces-${theme}.png`), animations: "disabled" });
    }
  }
});

test("shows contextual KPIs for every dashboard insight", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockApi(page);
  await page.goto("/");

  const hero = page.locator(".hero-panel");
  const insightSwitcher = page.locator(".dashboard-analysis-switcher");
  const insights = [
    { focus: "Valore", labels: ["Valore totale", "Rendimento vs acquisto", "Valore medio bottiglia"] },
    { focus: "Finestra degustazione", labels: ["Pronti da bere", "In attesa della finestra ideale", "Da monitorare"] },
    { focus: "Timeline", labels: ["Consegne future", "Entro 30 giorni", "Prossima consegna"] },
    { focus: "Qualità dati", labels: ["Completezza dati", "Dati incompleti", "Campi da completare"] },
  ];

  for (const insight of insights) {
    await insightSwitcher.locator("summary").click();
    await insightSwitcher.getByRole("tab", { name: insight.focus, exact: true }).click();
    await expect(hero.getByRole("heading", { name: insight.focus, exact: true })).toBeVisible();
    for (const label of insight.labels) await expect(hero.getByText(label, { exact: true })).toBeVisible();
    await expect(hero.getByText("Le mie bottiglie", { exact: true })).toHaveCount(0);
    const kpiCards = await hero.locator(".hero-kpi").all();
    const kpiBoxes = (await Promise.all(kpiCards.map((card) => card.boundingBox()))).filter((box) => box !== null);
    expect(kpiBoxes).toHaveLength(3);
    // Mobile KPIs form a horizontal rail; each card must be reachable and fit the viewport.
    kpiBoxes.forEach((box, index) => {
      if (index > 0) expect(kpiBoxes[index - 1].x + kpiBoxes[index - 1].width).toBeLessThanOrEqual(box.x);
    });
    for (const card of kpiCards) {
      await card.scrollIntoViewIfNeeded();
      const box = (await card.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(391);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await insightSwitcher.locator("summary").click();
  await insightSwitcher.getByRole("tab", { name: "Valore", exact: true }).click();
  const desktopCards = await hero.locator(".hero-kpi").all();
  const desktopBoxes = (await Promise.all(desktopCards.map((card) => card.boundingBox()))).filter((box) => box !== null);
  expect(desktopBoxes).toHaveLength(3);
  desktopBoxes.forEach((box, index) => {
    expect(box.x + box.width).toBeLessThanOrEqual(1441);
    if (index > 0) expect(desktopBoxes[index - 1].x + desktopBoxes[index - 1].width).toBeLessThanOrEqual(box.x);
  });
});

test("groups untracked wine regions under Other origins in the regional radar", async ({ page }) => {
  const maipoWine = {
    ...wine,
    id: "wine-e2e-maipo",
    name: "Mussonet Gran Reserva",
    producer: "Haras de Pirque",
    vintage: "2023",
    region: "Maipo Valley",
    appellation: "Valle del Maipo",
    current_value: "22.00",
    price: "22.00",
    quantity: 2,
  };
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockApi(page, [], false, memberships, [wine, maipoWine]);
  await page.goto("/");

  const radar = page.locator(".regional-gap-card");
  await expect(radar.getByText("Altre origini", { exact: true })).toBeVisible();
  await expect(radar.getByText(/Le regioni fuori dagli assi tracciati/)).toBeVisible();
});

// Retain the original suite title and viewport for stable test identity.
test.describe("Wine Detail compact/mobile", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("includes cellar purpose in data quality", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockApi(page);
    await page.goto("/");
    await page.locator(".dashboard-analysis-switcher > summary").click();
    await page.getByRole("tab", { name: "Qualità dati", exact: true }).click();

    const purpose = page.locator(".dq-check").filter({ hasText: "Obiettivo in cantina" });
    await expect(purpose).toHaveClass(/is-todo/);
    await expect(purpose).toContainText("1 da completare");
    // Cellar purpose is chosen by the user, so it offers no AI batch.
    await expect(purpose.getByRole("button", { name: /Completa con AI/ })).toHaveCount(0);
    await purpose.getByText("Vedi i vini (1)", { exact: true }).click();
    // Same-named wines are told apart by their producer.
    await expect(purpose.locator(".dq-wine-identity")).toContainText("Nebbiolo di Test · 2019");
    await expect(purpose.locator(".dq-wine-identity small")).toHaveText("Cantina Vinaris");
    await expect(purpose.getByRole("button", { name: "Assegna", exact: true })).toBeVisible();
    // Still-incomplete checks come before the complete ones.
    const checks = page.locator(".dq-check");
    const states = await checks.evaluateAll((items) => items.map((item) => item.classList.contains("is-todo")));
    expect(states.indexOf(false) === -1 || states.slice(states.indexOf(false)).every((todo) => !todo)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  });
});

test("value by type opens the cellar filtered by the chosen type", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockApi(page, [], false, memberships, [wine], { ...session, dashboard_focus: "value" });
  await page.goto("/");
  const card = page.getByRole("region", { name: "Come si compone" });
  await expect(card).toContainText("Rosso");
  await card.getByRole("button", { name: "Apri in cantina", exact: true }).click();
  await expect(page.locator(".active-cellar-filters")).toContainText("Rosso");
  await expect(page.locator('.cellar-type-pills button[aria-pressed="true"]')).toHaveText("Rosso");
  await expect(page.locator(".value-composition")).toHaveCount(0);
  await expect(page.getByText(wine.name).first()).toBeVisible();
});

// Bought, revalued, more bottles in, some drunk: the change of the period is split by cause.
const valueHistory = [
  { recorded_at: "2026-09-01T12:00:00Z", value: "1000.00", price_change: "0", flow_change: "0" },
  { recorded_at: "2026-10-01T12:00:00Z", value: "1100.00", price_change: "100.00", flow_change: "0" },
  { recorded_at: "2026-10-15T12:00:00Z", value: "1400.00", price_change: "0", flow_change: "300.00" },
  { recorded_at: "2026-11-20T12:00:00Z", value: "1250.00", price_change: "50.00", flow_change: "-200.00" },
];
// The bottles behind the flows, drawn as bars under the line and counted in the legend.
const valueMovements = [
  { id: "m1", wine_id: "wine-1", movement_type: "purchase", quantity_delta: 6, occurred_on: "2026-10-15" },
  { id: "m2", wine_id: "wine-1", movement_type: "adjustment_out", quantity_delta: -3, occurred_on: "2026-11-20" },
  { id: "m3", wine_id: "wine-1", movement_type: "sale", quantity_delta: -1, occurred_on: "2026-11-20" },
  { id: "m4", wine_id: "wine-1", movement_type: "purchase", quantity_delta: 12, occurred_on: "2026-06-01" },
];

for (const [width, height] of [[360, 800], [390, 844], [1440, 900]] as const) {
  test(`value over time says how much came from prices and how much from bottles in and out (${width})`, async ({ page }, testInfo) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.clock.setFixedTime(new Date("2026-12-02T10:00:00Z"));
    await page.setViewportSize({ width, height });
    await mockApi(page, [], false, memberships, [wine], { ...session, dashboard_focus: "value" });
    await page.addInitScript(({ history, movements }) => {
      const original = window.fetch;
      const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
      window.fetch = async (input, init) => String(input).includes("/value-history/portfolio")
        ? json(history)
        : String(input).includes("/inventory/movements") ? json(movements) : original(input, init);
    }, { history: valueHistory, movements: valueMovements });
    await page.goto("/");
    const trend = page.locator(".value-trend");
    await expect(trend.getByRole("button", { name: "3 mesi" })).toHaveAttribute("aria-pressed", "true");
    await trend.getByRole("button", { name: "Tutto" }).click();
    await expect(trend).toContainText("+CHF 250 nel periodo");
    const causes = trend.getByRole("list", { name: "Da cosa dipende" });
    await expect(causes.locator('[data-cause="price"]')).toContainText("Prezzi+CHF 150");
    await expect(causes.locator('[data-cause="flow"]')).toContainText("Bottiglie entrate e uscite+CHF 100");
    await expect(trend).toContainText("tratteggio: solo variazioni di prezzo");
    // Only the movements inside the charted range count: the June purchase predates it.
    await expect(causes.locator(".value-trend-bottles")).toHaveText("+6 / −4 bottiglie");
    await expect(trend).toContainText("barre: bottiglie entrate (sopra) e uscite (sotto)");
    // From the last revaluation only: prices, nothing in or out.
    await trend.getByRole("button", { name: "3 mesi" }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    const box = (await causes.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    await trend.scrollIntoViewIfNeeded();
    await trend.screenshot({ path: testInfo.outputPath(`value-causes-${width}.png`) });
    // The window moves back by its own length, and not past the first record.
    const window = trend.getByRole("group", { name: "Sposta il periodo" });
    await expect(window).toContainText("02/09/2026 – 02/12/2026");
    await expect(window.getByRole("button", { name: "Periodo successivo" })).toBeDisabled();
    await window.getByRole("button", { name: "Periodo precedente" }).click();
    await expect(window).toContainText("02/06/2026 – 02/09/2026");
    await expect(window.getByRole("button", { name: "Periodo precedente" })).toBeDisabled();
    await window.getByRole("button", { name: "Periodo successivo" }).click();
    await trend.getByRole("button", { name: "1 mese" }).click();
    await expect(window).toContainText("02/11/2026 – 02/12/2026");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  });
}

// "Bere bene oggi" on phones: tonight's bottle centred inside its box, and figures that
// scroll sideways and show the last one whole at the end of the strip.
test("tonight's pick and its figures fit a phone", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await mockApi(page, [], false, memberships, [wine, { ...wine, id: "wine-white", name: "Ombra Bianca", type: "White" }], { ...session, dashboard_focus: "daily" });
  await page.goto("/");
  const visual = page.locator(".daily-board-pick-visual");
  await expect(visual).toBeVisible();
  for (const width of [360, 390, 412, 430]) {
    await page.setViewportSize({ width, height: 900 });
    const box = (await visual.boundingBox())!;
    const bottle = (await visual.locator(".key-position-bottle-visual").boundingBox())!;
    const image = (await visual.locator("img").boundingBox())!;
    expect(Math.abs(bottle.x + bottle.width / 2 - (box.x + box.width / 2))).toBeLessThan(2);
    expect(image.y).toBeGreaterThanOrEqual(box.y - 1);
    expect(image.y + image.height).toBeLessThanOrEqual(box.y + box.height + 1);
    const copy = (await page.locator(".daily-board-pick-copy").boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(copy.y);
    // The figures scroll sideways; scrolled to the end, the last one shows whole.
    const figures = page.locator(".home-dashboard-secondary .hero-kpis");
    await figures.evaluate((strip) => { strip.scrollLeft = strip.scrollWidth; });
    const strip = (await figures.boundingBox())!;
    const last = (await figures.locator(".hero-kpi").last().boundingBox())!;
    expect(last.x).toBeGreaterThanOrEqual(strip.x - 1);
    expect(last.x + last.width).toBeLessThanOrEqual(strip.x + strip.width - 27);
    await figures.evaluate((strip) => { strip.scrollLeft = 0; });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    if (width === 412) {
      await figures.screenshot({ path: testInfo.outputPath("figures-412.png") });
      await page.locator(".daily-board-pick").screenshot({ path: testInfo.outputPath("pick-412.png") });
    }
  }
});
