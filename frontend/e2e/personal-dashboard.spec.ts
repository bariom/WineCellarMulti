import { expect, test } from "@playwright/test";
import { wine, session, memberships, mockApi, tastingArchive } from "./fixtures/app";
import { personalDashboardCatalogue } from "../src/components/personalDashboardCatalogue";

test("tonight widget cycles eligible wines and pairs the displayed proposal", async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date("2026-10-01T12:00:00Z"));
  const candidates = [
    { ...wine, id: "later", name: "Finestra lunga", drink_to: 2032 },
    { ...wine, id: "soon", name: "Finestra in chiusura", drink_to: 2026, drink_peak_to: 2026 },
    { ...wine, id: "third", name: "Altra proposta", drink_to: 2028 },
  ];
  const excluded = [
    { ...wine, id: "empty", quantity: 0 },
    { ...wine, id: "delivery", status: "ordered" },
    { ...wine, id: "future", drink_from: 2027 },
    { ...wine, id: "past", drink_to: 2025 },
    { ...wine, id: "invalid", drink_from: 2030, drink_to: 2029 },
    { ...wine, id: "unknown", drink_from: 0, drink_to: 0 },
  ];
  await mockApi(page, [], false, memberships, [...candidates, ...excluded], { ...session, dashboard_focus: "personal", personal_dashboard_widgets: [{ id: "tonight", width: "half" }] });
  await page.goto("/");
  const widget = page.locator('[data-widget-id="tonight"]');
  const next = widget.getByRole("button", { name: "Prossima proposta" });
  await expect(widget.locator(".summary-bottle")).toHaveCount(1);
  await expect(widget).toContainText("Finestra in chiusura");
  await expect(widget).toContainText("Proposta 1 / 3");
  await next.focus();
  await page.keyboard.press("Enter");
  await expect(widget).toContainText("Altra proposta");
  await expect(widget).toContainText("Proposta 2 / 3");
  await next.click();
  await expect(widget).toContainText("Finestra lunga");
  await expect(widget).toContainText("Proposta 3 / 3");
  await next.click();
  await expect(widget).toContainText("Finestra in chiusura");
  for (const width of [360, 390, 430, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await widget.scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    const bottleBox = (await widget.locator(".summary-bottle").boundingBox())!;
    const nextBox = (await next.boundingBox())!;
    const pairingBox = (await widget.getByRole("button", { name: "Trova un abbinamento" }).boundingBox())!;
    expect(nextBox.height).toBeGreaterThanOrEqual(44);
    expect(nextBox.y).toBeGreaterThanOrEqual(bottleBox.y + bottleBox.height);
    expect(pairingBox.y).toBeGreaterThanOrEqual(nextBox.y + nextBox.height);
    expect(nextBox.x).toBeGreaterThanOrEqual(0);
    expect(nextBox.x + nextBox.width).toBeLessThanOrEqual(width);
    if (width === 390 || width === 1440) await widget.screenshot({ path: testInfo.outputPath(`tonight-${width}.png`), animations: "disabled" });
  }
  await next.click();
  await widget.getByRole("button", { name: "Trova un abbinamento" }).click();
  // The bottle is already chosen, so where the user is does not matter: no "Dove sei?" step.
  await expect(page.getByRole("heading", { name: "Dove sei?" })).toHaveCount(0);
  await expect(page.locator(".pairing-form .pairing-match").first()).toContainText("Altra proposta");
});

for (const quantity of [0, 4]) {
  test(`tonight widget handles ${quantity ? "one candidate" : "no candidates"} in English`, async ({ page }) => {
    await page.clock.setFixedTime(new Date("2026-10-01T12:00:00Z"));
    await mockApi(page, [], false, memberships, [{ ...wine, quantity }], { ...session, locale: "en", dashboard_focus: "personal", personal_dashboard_widgets: [{ id: "tonight", width: "half" }] });
    await page.goto("/");
    const widget = page.locator('[data-widget-id="tonight"]');
    await expect(widget.getByRole("heading", { name: "A bottle for tonight" })).toBeVisible();
    await expect(widget.getByRole("button", { name: "Next suggestion" })).toHaveCount(0);
    await expect(widget.getByRole("button", { name: "Find a pairing" })).toHaveCount(quantity ? 1 : 0);
    if (quantity) await expect(widget).toContainText(wine.name);
    else await expect(widget).toContainText("No available bottle with a known current drinking window.");
  });
}

test("tasting widgets preserve journal scales and rank mixed scales consistently", async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date("2026-09-29T12:00:00Z"));
  const base = tastingArchive.items[0];
  const archive = { ...tastingArchive, items: [
    { ...base, tasting_id: "five-hearts", wine_name: "Chateau Citran", consumed_at: "2026-09-28", rating: 5, score_value: null, score_scale: null },
    { ...base, tasting_id: "two-hearts", wine_name: "Millesimato Extra Dry", consumed_at: "2026-09-27", rating: 2 },
    { ...base, tasting_id: "numeric", wine_name: "Voto numerico", consumed_at: "2026-09-26", rating: 6, score_value: "90", score_scale: 100 },
  ] };
  await mockApi(page, [], false, memberships, [wine], { ...session, dashboard_focus: "personal", personal_dashboard_widgets: [
    { id: "recent_tastings", width: "half" }, { id: "best_tastings", width: "half" },
  ] }, [], undefined, archive);
  await page.goto("/");
  const recent = page.locator('[data-widget-id="recent_tastings"]');
  const best = page.locator('[data-widget-id="best_tastings"]');
  for (const widget of [recent, best]) {
    await expect(widget.getByRole("button", { name: /Chateau Citran/ })).toContainText("5/6");
    await expect(widget.getByRole("button", { name: /Millesimato Extra Dry/ })).toContainText("2/6");
    await expect(widget.getByRole("button", { name: /Voto numerico/ })).toContainText("90/100");
    await expect(widget).not.toContainText("100 / 100");
  }
  await expect(recent.locator(".summary-tastings strong")).toHaveText(["Chateau Citran", "Millesimato Extra Dry", "Voto numerico"]);
  await expect(best.locator(".summary-tastings strong")).toHaveText(["Voto numerico", "Chateau Citran", "Millesimato Extra Dry"]);
  for (const width of [360, 390, 430, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    for (const widget of [recent, best]) {
      await widget.scrollIntoViewIfNeeded();
      const bounds = (await widget.boundingBox())!;
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
      // A bottle you can see beside each tasting, its picture within its box.
      for (const bottle of await widget.locator(".summary-tastings .key-position-bottle-visual").all()) {
        const frame = (await bottle.boundingBox())!;
        expect(frame.height).toBeGreaterThanOrEqual(width < 640 ? 90 : 100);
        const picture = (await bottle.locator("img, svg").first().boundingBox())!;
        expect(picture.y + picture.height).toBeLessThanOrEqual(frame.y + frame.height + 1);
      }
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    if (width === 390 || width === 1440) {
      await page.screenshot({ path: testInfo.outputPath(`tasting-scales-${width}.png`), fullPage: true });
      await recent.screenshot({ path: testInfo.outputPath(`recent-tastings-${width}.png`) });
    }
  }
});

test("tasting widgets distinguish zero scores, enjoyment and missing ratings", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-09-29T12:00:00Z"));
  const base = tastingArchive.items[0];
  const archive = { ...tastingArchive, items: [
    { ...base, tasting_id: "zero", wine_name: "Voto zero", consumed_at: "2026-09-28", rating: 0, score_value: "0", score_scale: 20 },
    { ...base, tasting_id: "enjoyed", wine_name: "Solo gradimento", consumed_at: "2026-09-27", rating: 0, enjoyment: "positive" },
    { ...base, tasting_id: "unrated", wine_name: "Nessun voto", consumed_at: "2026-09-26", rating: 0, enjoyment: "unknown" },
  ] };
  await mockApi(page, [], false, memberships, [wine], { ...session, dashboard_focus: "personal", personal_dashboard_widgets: [
    { id: "recent_tastings", width: "full" }, { id: "best_tastings", width: "full" },
  ] }, [], undefined, archive);
  await page.goto("/");
  const recent = page.locator('[data-widget-id="recent_tastings"]');
  await expect(recent.getByRole("button", { name: /Voto zero/ })).toContainText("0/20");
  await expect(recent.getByRole("button", { name: /Solo gradimento/ })).toContainText("Apprezzato");
  await expect(recent.getByRole("button", { name: /Nessun voto/ })).toContainText("Senza voto");
  const best = page.locator('[data-widget-id="best_tastings"]');
  await expect(best.getByRole("button", { name: /Voto zero/ })).toContainText("0/20");
  await expect(best.getByRole("button", { name: /Solo gradimento/ })).toContainText("Apprezzato");
  await expect(best.getByRole("button", { name: /Nessun voto/ })).toHaveCount(0);
});

test("personal dashboard preview retries server errors without leaving the editor", async ({ page }, testInfo) => {
  await mockApi(page, [], false, memberships, [wine], { ...session, dashboard_focus: "personal", personal_dashboard_widgets: [] });
  await page.goto("/");
  await expect(page.locator(".authenticated-app-shell")).toBeVisible();
  await page.evaluate(() => {
    const original = window.fetch;
    let fail = true;
    window.fetch = async (input, init) => {
      if (String(input).includes("taste-profile/me") && fail) {
        fail = false;
        return new Response(JSON.stringify({ detail: "Private internal detail" }), { status: 503 });
      }
      return original(input, init);
    };
  });
  await page.getByRole("button", { name: "Personalizza", exact: true }).click();
  await page.getByRole("button", { name: "Anteprima: Geografia del gusto", exact: true }).click();
  const preview = page.getByRole("region", { name: "Anteprima: Geografia del gusto", exact: true });
  await expect(preview.getByRole("alert")).toContainText("Codice risposta: 503");
  await expect(preview).not.toContainText("Private internal detail");
  await preview.screenshot({ path: testInfo.outputPath("preview-load-error.png") });
  await preview.getByRole("button", { name: "Riprova", exact: true }).click();
  await expect(preview.getByRole("alert")).toHaveCount(0);
  await expect(preview.locator(".leaflet-container")).toBeVisible();
  await expect(page.locator("[data-widget-id]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Salva dashboard", exact: true })).toBeVisible();
});

test("personal dashboard previews without selecting and supports keyboard and compact screens", { tag: "@visual" }, async ({ page }, testInfo) => {
  await mockApi(page, [], false, memberships, [wine], { ...session, dashboard_focus: "personal", personal_dashboard_widgets: [] });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.getByRole("button", { name: "Personalizza", exact: true }).click();
  const trigger = page.getByRole("button", { name: "Anteprima: Ultimi vini aggiunti", exact: true });
  const preview = page.getByRole("region", { name: "Anteprima: Ultimi vini aggiunti", exact: true });
  await trigger.hover();
  await page.getByRole("searchbox", { name: "Cerca widget" }).hover();
  await page.waitForTimeout(450);
  await expect(preview).toBeHidden();
  await trigger.hover();
  await expect(preview).toBeVisible();
  await expect(preview.locator(".summary-bottle")).toHaveCount(1);
  await expect(page.locator("[data-widget-id]")).toHaveCount(0);
  await preview.hover();
  await page.waitForTimeout(450);
  await expect(preview).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("preview-desktop.png") });
  await page.keyboard.press("Escape");
  await expect(preview).toBeHidden();
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(preview).toBeVisible();
  await preview.getByRole("button", { name: "Aggiungi widget", exact: true }).click();
  await expect(page.locator('[data-widget-id="recent"]')).toHaveCount(1);
  await expect(preview.getByRole("button", { name: "Selezionato", exact: true })).toBeDisabled();
  await preview.getByRole("button", { name: "Chiudi anteprima" }).click();
  await expect(trigger).toBeFocused();
  await trigger.click();
  // Click the uncovered heading, outside the floating preview.
  await page.getByRole("heading", { name: "La mia dashboard", exact: true }).click();
  await expect(preview).toBeHidden();
  for (const width of [360, 390, 430]) {
    await page.setViewportSize({ width, height: 844 });
    await trigger.click();
    await expect(preview).toBeVisible();
    const bounds = (await preview.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
    expect(bounds.y).toBeGreaterThanOrEqual(0);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(844);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`preview-${width}.png`) });
    if (width === 390) await expect(preview).toHaveScreenshot("widget-preview-compact.png", { animations: "disabled" });
    await preview.getByRole("button", { name: "Chiudi anteprima" }).click();
  }
  await page.getByRole("button", { name: "Annulla", exact: true }).click();
  await expect(page.locator("[data-widget-id]")).toHaveCount(0);
});

test("personal dashboard preview opens on touch and every widget can be inspected", async ({ browser }, testInfo) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const page = await context.newPage();
  await mockApi(page, [], false, memberships, [wine], { ...session, dashboard_focus: "personal", personal_dashboard_widgets: [] });
  await page.goto("/");
  await page.getByRole("button", { name: "Personalizza", exact: true }).tap();
  for (const widget of personalDashboardCatalogue) {
    const name = `Anteprima: ${widget.it[0]}`;
    await page.getByRole("button", { name, exact: true }).tap();
    const preview = page.getByRole("region", { name, exact: true });
    await expect(preview).toBeVisible();
    await expect(preview.locator(".dashboard-summary")).toBeVisible();
    await expect(page.locator("[data-widget-id]")).toHaveCount(0);
    const footer = (await preview.locator(":scope > footer").boundingBox())!;
    const header = (await preview.locator(":scope > header").boundingBox())!;
    const body = (await preview.locator(".personal-preview-body").boundingBox())!;
    expect(footer.y + footer.height).toBeLessThanOrEqual(844);
    expect(header.y + header.height).toBeLessThanOrEqual(body.y);
    expect(body.y + body.height).toBeLessThanOrEqual(footer.y + 1);
    if (widget.id === "taste" || widget.id === "regions") {
      await page.screenshot({ path: testInfo.outputPath(`preview-${widget.id}.png`) });
    }
    await preview.getByRole("button", { name: "Chiudi anteprima" }).tap();
    await expect(preview).toBeHidden();
  }
  await context.close();
});

test("personal dashboard scenic summaries share data and keep charts compact", { tag: "@visual" }, async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date("2026-09-24T12:00:00Z"));
  const ids = ["collection_value", "featured", "recent", "taste", "taste_origins", "regions", "maturity", "styles", "best_tastings", "recent_tastings", "tasting_rhythm", "value_changes", "news"];
  const stock = [{ ...wine, value_history: [
    { id: "old", recorded_at: "2026-01-01", value: "40", currency: "CHF", source: "manual" },
    { id: "different-currency", recorded_at: "2026-02-01", value: "500", currency: "EUR", source: "manual" },
    { id: "new", recorded_at: "2026-09-01", value: "48", currency: "CHF", source: "manual" },
  ] }, { ...wine, id: "white", name: "Chardonnay di Test", producer: "Domaine Test", type: "White", region: "Borgogna", vintage: "2022", quantity: 7 }, { ...wine, id: "ticino", name: "Merlot di Test", region: "Ticino", quantity: 2 }];
  await mockApi(page, [], false, memberships, stock, { ...session, personal_dashboard_widgets: ids.map(id => ({ id, width: id === "collection_value" ? "full" : "half" })) });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await expect(page.locator(".authenticated-app-shell")).toBeVisible();
  await page.evaluate(() => {
    const original = window.fetch;
    (window as any).summaryRequests = [];
    window.fetch = async (input, init) => {
      const url = String(input);
      (window as any).summaryRequests.push(url);
      if (url.includes("value-history/portfolio")) return new Response(JSON.stringify([{ recorded_at: "2026-06-01", value: "420" }, { recorded_at: "2026-08-01", value: "480" }, { recorded_at: "2026-09-20", value: "624" }]), { headers: { "Content-Type": "application/json" } });
      if (url.includes("wine-pulse")) return new Response(JSON.stringify({ items: [{ id: "story", source: "Vinaris Test", headline: "Un viaggio tra le vigne del Ticino", article_url: "https://example.com/wine", published_at: "2026-09-23", image_url: null }] }), { headers: { "Content-Type": "application/json" } });
      return original(input, init);
    };
  });
  await page.getByRole("tab", { name: "La mia dashboard", exact: true }).click();
  const taste = page.locator('[data-widget-id="taste"]');
  await expect(taste.getByRole("img", { name: /Mappa del gusto/ })).toBeVisible();
  await expect(taste).toContainText("21 esperienze");
  await expect(taste).not.toContainText("Confronto algoritmo");
  await expect(page.locator('[data-widget-id="recent"] .summary-bottle')).toHaveCount(3);
  await expect(page.locator('[data-widget-id="collection_value"] .time-series-chart')).toBeVisible();
  await expect(page.locator('[data-widget-id="news"]')).toContainText("Un viaggio tra le vigne");
  await expect(page.locator('[data-widget-id="recent_tastings"]')).toContainText("Nebbiolo");
  await expect(page.locator('[data-widget-id="value_changes"]')).toContainText("+20%");
  const requests: string[] = await page.evaluate(() => (window as any).summaryRequests);
  expect(requests.filter(url => url.includes("taste-profile/me"))).toHaveLength(1);
  expect(requests.filter(url => url.includes("tasting-archive") && url.includes("limit=200"))).toHaveLength(1);
  expect(requests.some(url => url.includes("currency=CHF"))).toBe(true);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    for (const id of ["collection_value", "taste", "recent", "maturity", "styles", "tasting_rhythm", "value_changes"]) {
      const widget = page.locator(`[data-widget-id="${id}"]`);
      await widget.scrollIntoViewIfNeeded();
      expect((await widget.boundingBox())!.height).toBeLessThan(750);
      const header = (await widget.locator(".dashboard-summary > header").boundingBox())!;
      const body = (await widget.locator(".summary-body").boundingBox())!;
      const footer = (await widget.locator(".dashboard-summary > footer").boundingBox())!;
      expect(header.y + header.height).toBeLessThanOrEqual(body.y);
      expect(body.y + body.height).toBeLessThanOrEqual(footer.y);
      expect(header.width).toBeGreaterThan(240);
      await widget.evaluate(element => window.scrollBy(0, element.getBoundingClientRect().top - 110));
      await widget.screenshot({ path: testInfo.outputPath(`summary-${id}-${width}.png`), animations: "disabled" });
      if (width === 390 && id === "taste") await expect(widget).toHaveScreenshot("personal-taste-summary-compact.png", { animations: "disabled" });
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  }
  await taste.getByRole("button", { name: "Approfondisci" }).click();
  await expect(page.locator(".taste-profile-premium-hero")).toBeVisible();
});

test("personal dashboard migrates legacy panels and persists distribution grouping", async ({ page }) => {
  await mockApi(page, [], false, memberships, [wine], { ...session, dashboard_focus: "personal", personal_dashboard_widgets: [
    { id: "value_producer", width: "half" }, { id: "value_type", width: "full" }, { id: "balance", width: "full" }, { id: "regions", width: "half" }, { id: "composition", width: "half" }, { id: "maturity", width: "full" },
  ] });
  await page.goto("/");
  await expect(page.locator('[data-widget-id]')).toHaveCount(3);
  expect(await page.locator('[data-widget-id]').evaluateAll(elements => elements.map(element => element.getAttribute("data-widget-id")))).toEqual(["value_distribution", "regions", "maturity"]);
  await expect(page.getByLabel("Distribuzione", { exact: true })).toHaveValue("producer");
  await page.getByRole("button", { name: "Personalizza", exact: true }).click();
  await page.getByLabel("Raggruppa valore", { exact: true }).selectOption("type");
  await page.getByRole("button", { name: "Salva dashboard", exact: true }).click();
  await page.reload();
  await expect(page.getByLabel("Distribuzione", { exact: true })).toHaveValue("type");
  await expect(page.locator('[data-widget-id="value_distribution"]')).toHaveClass(/personal-widget-half/);
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem("vinaris-test-preferences")!).personal_dashboard_widgets)).toEqual([
    { id: "value_distribution", width: "half", group_by: "type" }, { id: "regions", width: "full" }, { id: "maturity", width: "half" },
  ]);
});

test("personal dashboard summary errors retry and currencies stay separate", async ({ page }) => {
  await mockApi(page, [], false, memberships, [wine, { ...wine, id: "eur", currency: "EUR", current_value: "100" }], { ...session, personal_dashboard_widgets: [{ id: "taste", width: "half" }, { id: "collection_value", width: "half" }] });
  await page.goto("/");
  await expect(page.locator(".authenticated-app-shell")).toBeVisible();
  await page.evaluate(() => {
    const original = window.fetch;
    let failed = false;
    window.fetch = async (input, init) => {
      if (String(input).includes("taste-profile/me") && !failed) { failed = true; return new Response("Unavailable", { status: 503 }); }
      return original(input, init);
    };
  });
  await page.getByRole("tab", { name: "La mia dashboard", exact: true }).click();
  const taste = page.locator('[data-widget-id="taste"]');
  await expect(taste.getByRole("alert")).toBeVisible();
  await taste.getByRole("button", { name: "Riprova" }).click();
  await expect(taste.getByRole("img", { name: /Mappa del gusto/ })).toBeVisible();
  const value = page.locator('[data-widget-id="collection_value"]');
  await expect(value).toContainText("192");
  await value.getByLabel("Valuta", { exact: true }).selectOption("EUR");
  await expect(value).toContainText("400");
  await expect(value).not.toContainText("592");
  await expect(value).toContainText("Servono almeno due rilevazioni");
});

test("local entry reload keeps a single application and unsaved dashboard edits", async ({ page }, testInfo) => {
  const rootWarnings: string[] = [];
  page.on("console", message => { if (message.text().includes("createRoot")) rootWarnings.push(message.text()); });
  await mockApi(page);
  await page.goto("/");
  test.skip(await page.locator('script[src="/@vite/client"]').count() === 0, "Entry updates apply only to the Vite development server.");
  await expect(page.locator(".authenticated-app-shell")).toHaveCount(1);
  await page.getByRole("tab", { name: "La mia dashboard", exact: true }).click();
  await page.getByRole("button", { name: "Personalizza", exact: true }).click();
  await page.getByRole("checkbox", { name: /Mappa delle regioni/ }).uncheck();
  const dashboard = page.getByRole("region", { name: "La mia dashboard", exact: true });
  for (const width of [1440, 390]) {
    await page.evaluate(async () => {
      // Re-evaluate the entry as a local development module update would.
      await import(/* @vite-ignore */ `/src/main.tsx?t=${Date.now()}`);
    });
    await page.setViewportSize({ width, height: 844 });
    await expect(dashboard).toBeVisible();
    await expect(page.getByRole("checkbox", { name: /Mappa delle regioni/ })).not.toBeChecked();
    await expect(dashboard.locator(".personal-widget")).toHaveCount(3);
    await dashboard.locator(".personal-widget").last().scrollIntoViewIfNeeded();
    await expect(page.locator(".authenticated-app-shell")).toHaveCount(1);
    await expect(page.locator(".topbar")).toHaveCount(1);
    await page.screenshot({ path: testInfo.outputPath(`entry-update-${width}.png`), animations: "disabled" });
  }
  expect(rootWarnings).toEqual([]);
});

test("personal dashboard editor keeps a single application through the last widget", async ({ page }, testInfo) => {
  await mockApi(page, [], false, memberships, [wine], { ...session, dashboard_focus: "personal", personal_dashboard_widgets: personalDashboardCatalogue.map(({ id }) => ({ id, width: "full" })) });
  await page.goto("/");
  const dashboard = page.getByRole("region", { name: "La mia dashboard", exact: true });
  await dashboard.getByRole("button", { name: "Personalizza", exact: true }).click();
  await expect(dashboard.locator(".personal-widget")).toHaveCount(personalDashboardCatalogue.length);
  for (const width of [1440, 360, 390, 430]) {
    await page.setViewportSize({ width, height: 844 });
    await dashboard.locator(".personal-widget").last().scrollIntoViewIfNeeded();
    await expect(page.locator(".authenticated-app-shell")).toHaveCount(1);
    await expect(page.locator(".topbar")).toHaveCount(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    if (width === 1440 || width === 390) await page.screenshot({ path: testInfo.outputPath(`editor-bottom-${width}.png`), animations: "disabled" });
  }
  await dashboard.getByRole("button", { name: "Salva dashboard", exact: true }).click();
  await page.reload();
  await expect(dashboard.locator(".personal-widget")).toHaveCount(personalDashboardCatalogue.length);
  await expect(page.locator(".authenticated-app-shell")).toHaveCount(1);
  await dashboard.getByRole("button", { name: "Personalizza", exact: true }).click();
  await dashboard.locator(".personal-widget").last().scrollIntoViewIfNeeded();
  await expect(page.locator(".topbar")).toHaveCount(1);
});

test("personal dashboard saves selection, order, width and default; preserves edits on failure", { tag: "@visual" }, async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date("2026-09-24T12:00:00Z"));
  await mockApi(page, [], false, memberships, [wine], { ...session, dashboard_focus: "personal" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const dashboard = page.getByRole("region", { name: "La mia dashboard", exact: true });
  await dashboard.getByRole("button", { name: "Personalizza", exact: true }).click();
  await page.getByRole("checkbox", { name: /Mappa delle regioni/ }).uncheck();
  await page.getByRole("checkbox", { name: /Panorama di maturità/ }).uncheck();
  // A mouse resting on a card opens its preview after 400 ms, over the order controls.
  await page.mouse.move(0, 0);
  await expect(page.locator(".personal-widget-preview:popover-open")).toHaveCount(0);
  await page.getByRole("button", { name: "Sposta su: Ultimi vini aggiunti", exact: true }).click();
  await page.getByLabel("Larghezza: Ultimi vini aggiunti", { exact: true }).selectOption("full");
  await page.evaluate(() => sessionStorage.setItem("vinaris-test-save-error", "1"));
  await page.getByRole("button", { name: "Salva dashboard", exact: true }).click();
  await expect(dashboard.getByRole("alert")).toContainText("Le modifiche sono ancora qui");
  await expect(dashboard.getByRole("alert")).toContainText("HTTP 503");
  await page.evaluate(() => sessionStorage.removeItem("vinaris-test-save-error"));
  await page.getByRole("button", { name: "Salva dashboard", exact: true }).click();
  await expect(dashboard.getByRole("status")).toContainText("salvata");
  const saved = [{ id: "recent", width: "full" }, { id: "ready", width: "half" }];
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem("vinaris-test-preferences")!).personal_dashboard_widgets)).toEqual(saved);
  await page.reload();
  await expect(dashboard.getByRole("region", { name: "Ultimi vini aggiunti", exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("personal-compact-review.png"), fullPage: true, animations: "disabled" });
  await expect(page).toHaveScreenshot("personal-dashboard-compact.png", { fullPage: true });
  await dashboard.getByRole("button", { name: "Personalizza", exact: true }).click();
  await page.getByRole("button", { name: "Rimuovi: Ultimi vini aggiunti", exact: true }).click();
  await page.getByRole("button", { name: "Annulla", exact: true }).click();
  await expect(dashboard.getByRole("region", { name: "Ultimi vini aggiunti", exact: true })).toBeVisible();
  await dashboard.getByRole("button", { name: "Personalizza", exact: true }).click();
  await page.getByRole("button", { name: "Rimuovi: Ultimi vini aggiunti", exact: true }).click();
  await page.getByRole("button", { name: "Rimuovi: Da bere adesso", exact: true }).click();
  await page.getByRole("button", { name: "Salva dashboard", exact: true }).click();
  await page.reload();
  await expect(dashboard).toContainText("La tua dashboard è vuota");
  await page.getByRole("tab", { name: /Focus collezionista/ }).click();
  await expect(page.getByText("La mia cantina", { exact: true })).toBeVisible();
});

test("personal dashboard widgets fit mobile and desktop and can become the default", async ({ page }, testInfo) => {
  await mockApi(page);
  await page.goto("/");
  await page.getByRole("tab", { name: "La mia dashboard", exact: true }).click();
  const dashboard = page.getByRole("region", { name: "La mia dashboard", exact: true });
  await dashboard.getByRole("button", { name: "Usa come iniziale", exact: true }).click();
  await expect(dashboard.getByRole("button", { name: "Usa come iniziale", exact: true })).toHaveCount(0);
  await expect(dashboard.getByText("Dashboard iniziale", { exact: true })).toHaveCount(0);
  await page.reload();
  await expect(dashboard).toBeVisible();
  for (const width of [360, 390, 430, 1440]) {
    await page.setViewportSize({ width, height: width === 1440 ? 1000 : 844 });
    await page.evaluate(() => scrollTo(0, 0));
    const customize = dashboard.getByRole("button", { name: "Personalizza", exact: true });
    const action = (await customize.boundingBox())!;
    const intro = (await dashboard.locator(".personal-dashboard-header > div").first().boundingBox())!;
    expect(action.width).toBeLessThanOrEqual(120);
    expect(action.height).toBe(44);
    expect(action.x).toBeGreaterThanOrEqual(0);
    expect(action.x + action.width).toBeLessThanOrEqual(width);
    expect(action.x >= intro.x + intro.width || action.y >= intro.y + intro.height).toBe(true);
    await expect(customize).toHaveCSS("box-shadow", "none");
    if (width === 1440) {
      const navigation = (await page.locator(".dashboard-focus-navigation").boundingBox())!;
      expect(navigation.height).toBeLessThanOrEqual(56);
      for (const tab of await page.locator(".focus-switcher-primary").getByRole("tab").all()) {
        expect((await tab.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
    }
    if (width === 390 || width === 1440) await dashboard.locator(".personal-dashboard-header").screenshot({ path: testInfo.outputPath(`personal-header-${width}.png`) });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    if (width < 900) {
      await expect(page.locator(".cellar-home-hero")).toBeVisible();
      const nav = (await page.locator(".dashboard-focus-navigation").boundingBox())!;
      expect(nav.y + nav.height).toBeLessThanOrEqual((await dashboard.boundingBox())!.y);
      await expect(dashboard.locator(".dashboard-summary").first()).toHaveCSS("border-radius", "14px");
    }
    const boxes = await dashboard.locator('.personal-widget').evaluateAll(elements => elements.map(element => { const b = element.getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height }; }));
    for (const box of boxes) { expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(width); }
    for (let i = 1; i < boxes.length; i++) {
      const a = boxes[i - 1], b = boxes[i];
      expect(a.x + a.width <= b.x + 1 || b.x + b.width <= a.x + 1 || a.y + a.height <= b.y + 1).toBe(true);
    }
    if (width === 390 || width === 1440) await page.screenshot({ path: testInfo.outputPath(`personal-${width}.png`) });
  }
  await dashboard.getByRole("button", { name: "Personalizza", exact: true }).click();
  for (const checkbox of await page.getByRole("checkbox").all()) await checkbox.check();
  await page.getByRole("button", { name: "Salva dashboard", exact: true }).click();
  await expect(dashboard.locator('.personal-widget')).toHaveCount(personalDashboardCatalogue.length);
  await page.reload();
  await expect(dashboard.locator('.personal-widget')).toHaveCount(personalDashboardCatalogue.length);
  expect(await dashboard.locator('[data-widget-id]').evaluateAll(elements => elements.map(element => element.getAttribute('data-widget-id')).sort())).toEqual(personalDashboardCatalogue.map(widget => widget.id).sort());
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await dashboard.getByRole("button", { name: "Personalizza", exact: true }).click();
  await page.getByRole("group", { name: "Scegli i tuoi widget" }).screenshot({ path: testInfo.outputPath("personal-editor-390.png") });
});

for (const width of [360, 390, 430, 1440]) {
  test(`personal dashboard demo can customize locally ${width}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 844 });
    const preferenceWrites: string[] = [];
    page.on("request", request => {
      if (request.url().includes("/auth/preferences") && request.method() === "PATCH") preferenceWrites.push(request.postData() || "");
    });
    await mockApi(page, [], false, memberships, [wine], { ...session, is_demo: true, dashboard_focus: "collector", personal_dashboard_widgets: [{ id: "overview", width: "full" }, { id: "recent", width: "full" }] });
    await page.goto("/");
    await page.getByRole("tab", { name: /^La mia dashboard/ }).click();
    const dashboard = page.getByRole("region", { name: "La mia dashboard", exact: true });
    await expect(dashboard).toContainText("le modifiche alla dashboard sono temporanee");
    await dashboard.getByRole("button", { name: "Personalizza", exact: true }).click();
    await dashboard.getByRole("button", { name: "Rimuovi: La cantina in numeri", exact: true }).click();
    await dashboard.getByRole("checkbox", { name: /^Da bere adesso/ }).check();
    await dashboard.getByLabel("Larghezza: Ultimi vini aggiunti", { exact: true }).selectOption("half");
    await dashboard.getByRole("button", { name: "Sposta su: Da bere adesso", exact: true }).click();
    await dashboard.getByRole("button", { name: "Salva dashboard", exact: true }).click();
    await expect(dashboard.locator("[data-widget-id]").first()).toHaveAttribute("data-widget-id", "ready");
    await expect(dashboard.locator('[data-widget-id="recent"]')).toHaveClass(/personal-widget-half/);
    await expect(dashboard.locator('[data-widget-id="overview"]')).toHaveCount(0);
    await expect(dashboard.locator('[data-widget-id="ready"]')).toHaveCount(1);
    await dashboard.getByRole("button", { name: "Usa come iniziale", exact: true }).click();
    await expect(dashboard.getByRole("button", { name: "Usa come iniziale", exact: true })).toHaveCount(0);
    await page.getByRole("tab", { name: /^Focus collezionista/ }).click();
    await page.getByRole("tab", { name: /^La mia dashboard/ }).click();
    await expect(dashboard.locator('[data-widget-id="ready"]')).toHaveCount(1);
    expect(preferenceWrites).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await dashboard.screenshot({ path: testInfo.outputPath(`demo-custom-dashboard-${width}.png`), animations: "disabled" });
    await page.reload();
    await expect(page.getByRole("tab", { name: /^Focus collezionista/ })).toHaveAttribute("aria-selected", "true");
    await page.getByRole("tab", { name: /^La mia dashboard/ }).click();
    await expect(dashboard.locator('[data-widget-id="overview"]')).toHaveCount(1);
    await expect(dashboard.locator('[data-widget-id="ready"]')).toHaveCount(0);
    expect(preferenceWrites).toEqual([]);
  });
}

test("personal dashboard supports every widget at half width", async ({ page }, testInfo) => {
  // Every widget of the catalogue is checked at six widths: more than the default minute.
  test.setTimeout(180_000);
  const ids = personalDashboardCatalogue.map(widget => widget.id);
  await mockApi(page, [], false, memberships, [wine], { ...session, dashboard_focus: "personal", personal_dashboard_widgets: ids.map(id => ({ id, width: "half" })) });
  await page.goto("/");
  const dashboard = page.getByRole("region", { name: "La mia dashboard", exact: true });
  await expect(dashboard.locator('.personal-widget')).toHaveCount(ids.length);
  for (const width of [360, 390, 430, 768, 1100, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    for (const widget of await dashboard.locator('.personal-widget').all()) {
      await widget.scrollIntoViewIfNeeded();
      expect(await widget.evaluate(element => element.scrollWidth <= element.clientWidth + 1), `${width}px: ${await widget.getAttribute("aria-label")}`).toBe(true);
      const header = (await widget.locator(".dashboard-summary > header").boundingBox())!;
      const body = (await widget.locator(".summary-body").boundingBox())!;
      const footer = (await widget.locator(".dashboard-summary > footer").boundingBox())!;
      expect(header.y + header.height).toBeLessThanOrEqual(body.y + 1);
      expect(body.y + body.height).toBeLessThanOrEqual(footer.y + 1);
      expect(header.width).toBeGreaterThan((await widget.boundingBox())!.width - 60);
    }
    if (width === 390 || width === 1440) await page.screenshot({ path: testInfo.outputPath(`personal-all-${width}.png`), fullPage: true, animations: "disabled" });
  }
});

test("personal dashboard reorders and saves directly outside customization", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await mockApi(page, [], false, memberships, [wine], { ...session, dashboard_focus: "personal", personal_dashboard_widgets: [
    { id: "deliveries", width: "half" }, { id: "recent", width: "half" }, { id: "ready", width: "full" },
  ] });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Personalizza", exact: true })).toBeVisible();
  await expect(page.locator(".personal-widget-toolbar")).toHaveCount(0);
  const sourceHandle = page.getByRole("button", { name: "Trascina per riordinare: Bottiglie in viaggio", exact: true });
  const targetHandle = page.getByRole("button", { name: "Trascina per riordinare: Ultimi vini aggiunti", exact: true });
  const source = (await sourceHandle.boundingBox())!;
  const target = (await targetHandle.boundingBox())!;
  await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 8 });
  await expect(page.locator('[data-widget-id="recent"]')).toHaveClass(/is-drop-target/);
  await page.mouse.up();
  const order = () => page.locator('[data-widget-id]').evaluateAll(elements => elements.map(element => element.getAttribute('data-widget-id')));
  await expect.poll(order).toEqual(["recent", "deliveries", "ready"]);
  await expect(page.getByRole("status").filter({ hasText: "Nuovo ordine salvato." })).toBeVisible();
  await expect.poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem("vinaris-test-preferences")!).personal_dashboard_widgets)).toEqual([
    { id: "recent", width: "half" }, { id: "deliveries", width: "half" }, { id: "ready", width: "full" },
  ]);
  await page.reload();
  await expect.poll(order).toEqual(["recent", "deliveries", "ready"]);
  const keyboardHandle = page.getByRole("button", { name: "Trascina per riordinare: Ultimi vini aggiunti", exact: true });
  await keyboardHandle.focus();
  await keyboardHandle.press("ArrowDown");
  await expect.poll(order).toEqual(["deliveries", "recent", "ready"]);
  await expect.poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem("vinaris-test-preferences")!).personal_dashboard_widgets)).toEqual([
    { id: "deliveries", width: "half" }, { id: "recent", width: "half" }, { id: "ready", width: "full" },
  ]);
});

for (const width of [360, 390, 430, 1440]) {
  test(`personal dashboard drag and drop ${width}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: width === 1440 ? 1000 : 844 });
    await mockApi(page, [], false, memberships, [wine], { ...session, dashboard_focus: "personal", personal_dashboard_widgets: [
      { id: "deliveries", width: "half" }, { id: "recent", width: "half" }, { id: "ready", width: "full" },
    ] });
    await page.goto("/");
    await page.getByRole("button", { name: "Personalizza", exact: true }).click();
    const handle = page.getByRole("button", { name: "Trascina per riordinare: Bottiglie in viaggio", exact: true });
    const order = () => page.locator('[data-widget-id]').evaluateAll(elements => elements.map(e => e.getAttribute('data-widget-id')));
    const original = ["deliveries", "recent", "ready"];
    // Keyboard ordering retains focus on the same handle.
    await handle.focus();
    await handle.press("ArrowDown");
    await expect.poll(order).toEqual(["recent", "deliveries", "ready"]);
    await expect(handle).toBeFocused();
    await handle.press("ArrowUp");
    await expect.poll(order).toEqual(original);
    await page.locator('[data-widget-id="deliveries"]').evaluate(element => window.scrollBy(0, element.getBoundingClientRect().top - 110));
    const source = (await handle.boundingBox())!;
    const target = (await page.getByRole("button", { name: "Trascina per riordinare: Ultimi vini aggiunti", exact: true }).boundingBox())!;
    const start = { x: source.x + source.width / 2, y: source.y + source.height / 2 };
    const end = { x: target.x + target.width / 2, y: target.y + target.height / 2 };
    expect(end.y).toBeLessThan(760);
    const cdp = width === 1440 ? null : await page.context().newCDPSession(page);
    async function startDrag() {
      if (cdp) {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ ...start, id: 1 }] });
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: start.x + 10, y: start.y + 10, id: 1 }] });
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ ...end, id: 1 }] });
      } else {
        await page.mouse.move(start.x, start.y); await page.mouse.down();
        await page.mouse.move(end.x, end.y, { steps: 8 });
      }
      await expect(page.locator('[data-widget-id="recent"]')).toHaveClass(/is-drop-target/);
    }
    await startDrag();
    if (cdp) await cdp.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
    else { await page.keyboard.press("Escape"); await page.mouse.up(); }
    await expect(page.locator('.personal-widget-drag-preview')).toHaveCount(0);
    await expect.poll(order).toEqual(original);
    if (!cdp) {
      await startDrag();
      await page.mouse.move(5, 400);
      await page.mouse.up();
      await expect.poll(order).toEqual(original);
    }
    await startDrag();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    if (width === 390 || width === 1440) await page.screenshot({ path: testInfo.outputPath(`drag-${width}.png`), animations: "disabled" });
    if (cdp) await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    else await page.mouse.up();
    await expect.poll(order).toEqual(["recent", "deliveries", "ready"]);
    await expect(page.locator('.personal-widget-drag-preview')).toHaveCount(0);
    await page.getByRole("button", { name: "Salva dashboard", exact: true }).click();
    await expect(page.getByRole("button", { name: "Personalizza", exact: true })).toBeVisible();
    await page.reload();
    await expect.poll(order).toEqual(["recent", "deliveries", "ready"]);
    expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem("vinaris-test-preferences")!).personal_dashboard_widgets)).toEqual([
      { id: "recent", width: "half" }, { id: "deliveries", width: "half" }, { id: "ready", width: "full" },
    ]);
    await cdp?.detach();
  });
}

test("personal dashboard drag scrolls on touch and stops after cancellation", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockApi(page, [], false, memberships, [wine], { ...session, dashboard_focus: "personal" });
  await page.goto("/");
  await page.getByRole("button", { name: "Personalizza", exact: true }).click();
  const handle = page.getByRole("button", { name: "Trascina per riordinare: Da bere adesso", exact: true });
  await handle.evaluate(element => window.scrollBy(0, element.getBoundingClientRect().top - 130));
  const box = (await handle.boundingBox())!;
  const initialScroll = await page.evaluate(() => scrollY);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: box.x + 20, y: box.y + 20, id: 1 }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: box.x + 20, y: 820, id: 1 }] });
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(initialScroll + 40);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
  await expect(page.locator('.personal-widget-drag-preview')).toHaveCount(0);
  const stopped = await page.evaluate(() => scrollY);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect(await page.evaluate(() => scrollY)).toBe(stopped);
  expect(await page.locator('[data-widget-id]').evaluateAll(elements => elements.map(e => e.getAttribute('data-widget-id')))).toEqual(["ready", "recent", "regions", "maturity"]);
  await cdp.detach();
});

test("personal dashboard financial widgets work at every width", async ({ page }, testInfo) => {
  const ids = ["featured", "top_value", "value_type", "value_region", "value_producer"];
  const stock = Array.from({ length: 6 }, (_, index) => ({ ...wine, id: `finance-${index}`, name: `Selezione ${index + 1}`, type: index % 2 ? "White" : "Red", current_value: String(40 + index * 10) }));
  await mockApi(page, [], false, memberships, stock, { ...session, dashboard_focus: "personal", personal_dashboard_widgets: ids.map(id => ({ id, width: "half" })) });
  await page.goto("/");
  const widgets = page.locator('[data-widget-id]');
  await expect(widgets).toHaveCount(3);
  await expect(page.locator('[data-widget-id="top_value"] .summary-bottle')).toHaveCount(3);
  await expect(page.locator('[data-widget-id="top_value"] .summary-bottle').first()).toContainText("Selezione 6");
  const tiles = page.locator('[data-widget-id="value_distribution"] .summary-mosaic svg > g > rect');
  await expect(tiles).toHaveCount(2);
  const tileLabels = page.locator('[data-widget-id="value_distribution"] .summary-mosaic svg > g text');
  await expect(tileLabels).toHaveCount(2);
  await expect(tileLabels.filter({ hasText: "Bianchi" })).toContainText("54%");
  await expect(tileLabels.filter({ hasText: "Rossi" })).toContainText("46%");
  const areas = await tiles.evaluateAll(elements => elements.map(element => { const rect = element as SVGRectElement; return rect.width.baseVal.value * rect.height.baseVal.value; }));
  expect(areas[0] / (areas[0] + areas[1])).toBeCloseTo(840 / 1560, 5);
  for (const width of [360, 390, 430, 768, 1100, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const widget of await widgets.all()) {
      await widget.scrollIntoViewIfNeeded();
      expect(await widget.evaluate(element => element.scrollWidth <= element.clientWidth + 1), `${width}: ${await widget.getAttribute('data-widget-id')}`).toBe(true);
      await expect(widget.getByRole('heading').first()).toBeVisible();
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    if (width === 390 || width === 1100) await page.screenshot({ path: testInfo.outputPath(`finance-${width}.png`), fullPage: true, animations: "disabled" });
  }
  await page.locator('[data-widget-id="top_value"] .summary-bottle').first().click();
  await expect(page.locator('.wine-detail:visible').first()).toContainText('Selezione 6');
});

test("personal dashboard operational widgets and separate summaries", async ({ page }, testInfo) => {
  const ids = ["tonight", "past_window", "to_collect", "data_quality", "styles", "collection_value", "overview", "maturity"];
  await mockApi(page, [], false, memberships, [wine], { ...session, dashboard_focus: "personal", personal_dashboard_widgets: ids.map(id => ({ id, width: "half" })) });
  await page.goto("/");
  const widgets = page.locator('[data-widget-id]');
  await expect(widgets).toHaveCount(ids.length);
  for (const width of [360, 390, 430, 768, 1100, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    for (const widget of await widgets.all()) {
      await widget.scrollIntoViewIfNeeded();
      await expect(widget.getByRole('heading').first()).toBeVisible();
      expect(await widget.evaluate(element => element.scrollWidth <= element.clientWidth + 1), `${width}: ${await widget.getAttribute('data-widget-id')}`).toBe(true);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    if (width === 390 || width === 1100) await page.screenshot({ path: testInfo.outputPath(`operations-${width}.png`), fullPage: true, animations: "disabled" });
  }
  const value = page.locator('[data-widget-id="collection_value"]');
  await expect(value).toContainText('CHF');
  await expect(value).toContainText('192');
  await expect(value).not.toContainText('Da seguire adesso');
  await expect(page.locator('[data-widget-id="overview"]')).toContainText('4');
  await expect(page.locator('[data-widget-id="maturity"]')).toContainText('bottiglie con finestra nota');
  await page.getByRole('button', { name: 'Personalizza', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Cerca widget', exact: true }).fill('produttor');
  await expect(page.getByRole('checkbox', { name: /Produttori protagonisti/ })).toBeVisible();
  await expect(page.getByRole('checkbox', { name: /Una bottiglia per stasera/ })).toHaveCount(0);
  await page.getByRole('searchbox', { name: 'Cerca widget', exact: true }).fill('inesistente');
  await expect(page.getByText('Nessun widget corrisponde alla ricerca.')).toBeVisible();
  await page.getByRole('button', { name: 'Annulla', exact: true }).click();
  await expect(widgets).toHaveCount(ids.length);
  await page.locator('[data-widget-id="data_quality"]').getByRole('button', { name: 'Approfondisci' }).click();
  await expect(page.locator('.data-quality-board')).toBeVisible();
});

test("wine color widget uses the semantic wine palette", async ({ page }, testInfo) => {
  const types = ["Red", "White", "Sparkling", "Rose", "Sweet"];
  const stock = types.map((type, index) => ({ ...wine, id: `color-${type}`, type, quantity: types.length - index }));
  await mockApi(page, [], false, memberships, stock, { ...session, dashboard_focus: "personal", personal_dashboard_widgets: [{ id: "styles", width: "full" }] });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const widget = page.locator('[data-widget-id="styles"]');
  const expected = [
    ["Rossi", "#8f2039", "rgb(143, 32, 57)"],
    ["Bianchi", "#d6b448", "rgb(214, 180, 72)"],
    ["Spumanti", "#b9a05d", "rgb(185, 160, 93)"],
    ["Rosé", "#d78394", "rgb(215, 131, 148)"],
    ["Dolci", "#c9822c", "rgb(201, 130, 44)"],
  ] as const;
  for (const [label, stroke, background] of expected) {
    await expect(widget.locator(`circle[data-slice-label="${label}"]`)).toHaveAttribute("stroke", stroke);
    await expect(widget.locator(".summary-legend li").filter({ hasText: label }).locator("i")).toHaveCSS("background-color", background);
  }
  expect(await widget.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await widget.screenshot({ path: testInfo.outputPath("wine-colors-390.png"), animations: "disabled" });
});

test("personal dashboard complete catalogue handles an empty cellar in English", async ({ page }) => {
  // Drunk to the last bottle: a cellar with no wine at all opens on the welcome (first-run.spec.ts).
  await mockApi(page, [], false, memberships, [{ ...wine, quantity: 0, status: "Consumed" }], { ...session, locale: 'en', dashboard_focus: 'personal', personal_dashboard_widgets: personalDashboardCatalogue.map(({ id }) => ({ id, width: 'full' })) });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.locator('[data-widget-id]')).toHaveCount(personalDashboardCatalogue.length);
  await expect(page.getByRole('heading', { name: 'My dashboard', exact: true })).toBeVisible();
  for (const widget of await page.locator('[data-widget-id]').all()) {
    await widget.scrollIntoViewIfNeeded();
    await expect(widget).not.toContainText('NaN');
    await expect(widget).not.toContainText('Infinity');
    expect(await widget.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  }
});

test("personal dashboard operational lists open the right wines", async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-09-24T12:00:00Z'));
  const past = { ...wine, id: 'past-window', name: 'Vino da verificare', drink_from: 2015, drink_peak_from: 2018, drink_peak_to: 2020, drink_to: 2022 };
  const pickup = { ...wine, id: 'pickup', name: 'Vino da ritirare', status: 'to_collect', expected_delivery: '2026-09-20' };
  const widgets = [{ id: 'past_window', width: 'half' }, { id: 'to_collect', width: 'half' }];
  await mockApi(page, [], false, memberships, [wine, past, pickup], { ...session, dashboard_focus: 'personal', personal_dashboard_widgets: widgets });
  await page.goto('/');
  await page.locator('[data-widget-id="past_window"]').getByRole('button', { name: /Vino da verificare/ }).click();
  await expect(page.locator('.wine-detail:visible').first()).toContainText('Vino da verificare');
  await page.reload();
  await page.locator('[data-widget-id="to_collect"]').getByRole('button', { name: /Vino da ritirare/ }).click();
  await expect(page.locator('.wine-detail:visible').first()).toContainText('Vino da ritirare');
});

test("personal dashboard links to matching insights, filtered cellar, or nowhere", async ({ page }) => {
  const pickup = { ...wine, id: 'pickup', name: 'Vino da ritirare', status: 'to_collect', expected_delivery: '2026-09-20' };
  const widgets = [
    { id: 'styles', width: 'half' },
    { id: 'to_collect', width: 'half' },
    { id: 'vintages', width: 'half' },
  ];
  await mockApi(page, [], false, memberships, [wine, pickup], { ...session, dashboard_focus: 'personal', personal_dashboard_widgets: widgets });
  await page.goto('/');

  await expect(page.locator('[data-widget-id="vintages"] .summary-explore')).toHaveCount(0);
  await page.locator('[data-widget-id="styles"]').getByRole('button', { name: 'Approfondisci' }).click();
  await expect(page.locator('.balanced-dashboard-carousel')).toBeVisible();

  await page.reload();
  await page.locator('[data-widget-id="to_collect"]').getByRole('button', { name: 'Apri cantina filtrata' }).click();
  await expect(page.locator('.active-cellar-filters')).toContainText('Vini da ritirare');
  await expect(page.locator('[data-wine-row-id]')).toHaveCount(1);
  await expect(page.locator('[data-wine-row-id]').first()).toContainText('Vino da ritirare');
});

test("today in the cellar widget proposes tonight's bottle and the one whose window is closing", async ({ page }) => {
  const year = new Date().getFullYear();
  const closing = { ...wine, id: "closing-wine", name: "Barbera in chiusura", drink_from: year - 6, drink_peak_from: year - 3, drink_peak_to: year - 1, drink_to: year };
  for (const width of [360, 390, 430, 1440]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await mockApi(page, [], true, memberships, [wine, closing], { ...session, dashboard_focus: "personal", personal_dashboard_widgets: [{ id: "today", width: "full" }] });
    await page.goto("/");
    const today = page.locator('[data-widget-id="today"]').getByRole("region", { name: "La tua cantina oggi" });
    await expect(today).toBeVisible();
    const tonight = today.locator(".today-in-cellar-card--tonight");
    await expect(tonight).toContainText("Nebbiolo di Test");
    await expect(tonight).toContainText("In sintonia con il tuo gusto per corpo e tannini");
    const watch = today.locator(".today-in-cellar-card--watch");
    await expect(watch).toContainText("Barbera in chiusura");
    await expect(watch).toContainText("La finestra di beva si chiude quest'anno");
    for (const card of await today.locator(".today-in-cellar-card").all()) {
      const box = (await card.boundingBox())!;
      for (const button of await card.locator("button").all()) {
        const bounds = (await button.boundingBox())!;
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(box.x + box.width + 0.5);
      }
      // A bottle you can see, not a thumbnail, and its photo within its box.
      const bottle = card.locator(".today-in-cellar-bottle");
      if (await bottle.count()) {
        const frame = (await bottle.boundingBox())!;
        expect(frame.height).toBeGreaterThanOrEqual(width >= 1024 ? 124 : 108);
        const picture = bottle.locator("img, svg");
        const shown = (await picture.boundingBox())!;
        expect(shown.y + shown.height).toBeLessThanOrEqual(frame.y + frame.height + 1);
        expect(shown.height).toBeGreaterThanOrEqual(80);
      }
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await page.screenshot({ path: test.info().outputPath(`today-widget-${width}.png`), fullPage: false });
    if (width === 390 || width === 1440) await today.screenshot({ path: test.info().outputPath(`today-widget-card-${width}.png`) });
  }
  // The home stays as the user chose it: the strip lives only in the personal dashboard.
  await page.getByRole("tab", { name: "Bere bene oggi", exact: true }).click();
  await expect(page.getByRole("region", { name: "La tua cantina oggi" })).toHaveCount(0);
});
