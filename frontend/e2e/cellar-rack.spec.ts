import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { memberships, mockApi, session, wine } from "./fixtures/app";

const fridge = { id: "loc-1", name: "Weinecke", description: "", is_default: true, sort_order: 0, bottle_count: 9, rack_rows: 6, rack_columns: 6, rack_front_slots: 2, bins: [] };
const slot = (row: number, column: number, front: boolean, wine_type: string, wine_id = "wine-e2e-1") => ({ allocation_id: `a-${row}-${column}-${front}`, wine_id, wine_name: "Barolo", producer: "Rinaldi", vintage: "2019", wine_type, slot_row: row, slot_column: column, slot_front: front });
const slots = [slot(1, 1, false, "Red"), slot(1, 2, false, "Red"), slot(2, 1, false, "White", "wine-other"), slot(6, 4, false, "Sparkling", "wine-other"), slot(6, 1, true, "Rosé"), slot(6, 2, true, "Red")];

const looseAllocation = { id: "alloc-1", wine_id: "wine-e2e-1", location_id: "loc-1", location_name: "Weinecke", bin_id: null, bin_name: "", quantity: 3 };

async function mockStorage(page: Page, allocations: unknown[] = [looseAllocation]) {
  await page.addInitScript(({ fridge, slots, allocations }) => {
    const previous = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url, window.location.origin);
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
      if (url.pathname === "/api/v1/storage/locations") return json([fridge]);
      if (url.pathname === "/api/v1/storage/locations/loc-1/slots") return json(slots);
      if (url.pathname === "/api/v1/storage/allocations") return json(allocations);
      if (url.pathname === "/api/v1/storage/relocations") {
        window.sessionStorage.setItem("rack-relocation", String(init?.body || ""));
        return json([]);
      }
      return previous(input, init);
    };
  }, { fridge, slots, allocations });
}

// The rack head is not hidden under the sticky app bar: its centre hits the head itself.
async function expectHeadVisible(head: Locator) {
  const visible = await head.evaluate((element) => { const box = element.getBoundingClientRect(); const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2); return box.top >= 0 && box.bottom <= window.innerHeight && Boolean(hit && element.contains(hit)); });
  expect(visible).toBe(true);
}

async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

for (const viewport of [{ width: 360, height: 800 }, { width: 390, height: 844 }, { width: 430, height: 932 }]) {
  test(`draws the rack with front bottles at ${viewport.width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    await mockApi(page);
    await mockStorage(page);
    await page.goto("/");
    await page.getByRole("button", { name: "Apri menu account", exact: true }).click();
    await page.getByRole("menuitem", { name: "Impostazioni" }).click();
    await page.getByRole("tab", { name: "Collocazione", exact: true }).click();
    const rack = page.locator(".cellar-rack");
    await expect(rack).toBeVisible();
    await expect(rack.locator(".cellar-rack-slot")).toHaveCount(6 * 6 + 6 * 2);
    await expect(rack.locator(".cellar-rack-slot.is-red")).toHaveCount(3);
    await expect(rack.locator(".cellar-rack-vintage")).toHaveCount(slots.length);
    await expect(rack.locator(".cellar-rack-vintage").first()).toHaveText("'19");
    const vintageFits = await rack.locator(".cellar-rack-vintage").evaluateAll((marks) => marks.every((mark) => mark.scrollWidth <= mark.parentElement!.clientWidth));
    expect(vintageFits).toBe(true);
    const head = rack.locator(".cellar-rack-head");
    await expect(head).toContainText("Weinecke");
    await rack.getByRole("button", { name: "Fila 6 · davanti 1 · Barolo 2019" }).click();
    await expect(head).toContainText("Barolo 2019");
    await expect(head).toContainText("Rinaldi");
    await expect(head).toContainText("Fila 6 · davanti 1");
    await expectHeadVisible(head);
    await rack.screenshot({ path: testInfo.outputPath("rack-inspected.png") });
    await rack.getByRole("button", { name: "Fila 6 · davanti 1 · Barolo 2019" }).click();
    await expect(head).toContainText("Weinecke");
    await expectNoHorizontalOverflow(page);
    await rack.screenshot({ path: testInfo.outputPath("rack.png") });
    await page.getByRole("button", { name: "Modifica rack" }).click();
    await expect(page.getByLabel("Extra davanti")).toHaveValue("2");
    await expectNoHorizontalOverflow(page);
  });
}

test("picks a free slot when moving a bottle", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockApi(page);
  await mockStorage(page);
  await page.goto("/");
  await page.getByRole("button", { name: /^Cantina/ }).first().click();
  await page.locator('[data-wine-row-id="wine-e2e-1"] article').click();
  await page.locator(".wine-detail:visible summary", { hasText: "Giacenza e acquisti" }).first().click();
  const section = page.locator(".wine-storage-section:visible").first();
  await section.getByRole("button", { name: "Sposta" }).click();
  await section.getByPlaceholder("Cerca o scrivi una location").fill("Weinecke");
  const picker = section.locator(".storage-move-slot");
  await expect(picker).toBeVisible();
  await expect(picker.getByRole("button", { name: "Fila 6 · davanti 1 · Barolo 2019" })).toBeDisabled();
  await picker.getByRole("button", { name: "Fila 3 · posto 2 · libero" }).click();
  await expect(section.locator(".storage-move-count")).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
  await section.screenshot({ path: testInfo.outputPath("move.png") });
  await section.getByRole("button", { name: /Sposta 1 bottiglia in Weinecke · Fila 3 · posto 2/ }).click();
  await expect.poll(() => page.evaluate(() => JSON.parse(window.sessionStorage.getItem("rack-relocation") || "{}"))).toMatchObject({ slot_row: 3, slot_column: 2, slot_front: false, quantity: 1, location_id: "loc-1" });
});

test("free tier sees no rack and no slot picker", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockApi(page, [], false, memberships, [wine], { ...session, is_free_tier: true });
  await mockStorage(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Apri menu account", exact: true }).click();
  await page.getByRole("menuitem", { name: "Impostazioni" }).click();
  await page.getByRole("tab", { name: "Collocazione", exact: true }).click();
  await expect(page.getByText("Con l'abbonamento puoi disegnare il tuo frigo")).toBeVisible();
  await expect(page.locator(".cellar-rack")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Disegna rack" })).toHaveCount(0);
});

for (const viewport of [{ width: 360, height: 800 }, { width: 390, height: 844 }]) {
  test(`fills an empty slot by picking a wine at ${viewport.width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    const stocked = { ...wine, storage_allocations: [{ id: "alloc-loose", wine_id: wine.id, location_id: null, location_name: "", bin_id: null, bin_name: "", quantity: 2 }] };
    await mockApi(page, [], false, memberships, [stocked]);
    await mockStorage(page);
    await page.goto("/");
    await page.getByRole("button", { name: "Apri menu account", exact: true }).click();
    await page.getByRole("menuitem", { name: "Impostazioni" }).click();
    await page.getByRole("tab", { name: "Collocazione", exact: true }).click();
    await page.locator(".cellar-rack").getByRole("button", { name: "Fila 3 · posto 2 · libero" }).click();
    const filler = page.getByRole("region", { name: "Scegli il vino per lo slot" });
    await expect(filler).toContainText("Fila 3 · posto 2: quale vino?");
    await filler.getByRole("searchbox", { name: "Cerca vino" }).fill(wine.name.slice(0, 4));
    const choice = filler.getByRole("button", { name: new RegExp(wine.name) });
    await expect(choice).toContainText("da collocare");
    await expectNoHorizontalOverflow(page);
    await page.locator(".storage-location-list").screenshot({ path: testInfo.outputPath("filler.png") });
    await choice.click();
    await expect.poll(() => page.evaluate(() => JSON.parse(window.sessionStorage.getItem("rack-relocation") || "{}"))).toMatchObject({ wine_id: wine.id, source_allocation_id: "alloc-loose", slot_row: 3, slot_column: 2, slot_front: false, quantity: 1, location_id: "loc-1" });
    await expect(filler).toHaveCount(0);
  });
}

for (const viewport of [{ width: 360, height: 800 }, { width: 390, height: 844 }, { width: 430, height: 932 }]) {
  test(`wine detail lights the wine's bottles in the rack at ${viewport.width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    const placed = (row: number, column: number, front: boolean) => ({ ...looseAllocation, id: `a-${row}-${column}-${front}`, quantity: 1, slot_row: row, slot_column: column, slot_front: front });
    await mockApi(page);
    await mockStorage(page, [placed(1, 1, false), placed(1, 2, false), placed(6, 1, true), placed(6, 2, true)]);
    await page.goto("/");
    await page.getByRole("button", { name: /^Cantina/ }).first().click();
    await page.locator('[data-wine-row-id="wine-e2e-1"] article').click();
    await page.locator(".wine-detail:visible summary", { hasText: "Giacenza e acquisti" }).first().click();
    const section = page.locator(".wine-storage-section:visible").first();
    await expect(section.getByText("Weinecke · Fila 6 · davanti 1")).toBeVisible();
    const rack = section.locator(".cellar-rack.has-highlight");
    await expect(rack).toBeVisible();
    await expect(rack.locator(".cellar-rack-slot.is-highlighted")).toHaveCount(4);
    await expect(rack.getByRole("button", { name: "Fila 2 · posto 1 · Barolo 2019" })).not.toHaveClass(/is-highlighted/);
    await expectNoHorizontalOverflow(page);
    await rack.scrollIntoViewIfNeeded();
    await section.locator(".wine-storage-rack").screenshot({ path: testInfo.outputPath("highlight.png"), animations: "disabled" });
  });
}

test("moves a bottle to an empty slot by tapping it in the wine's rack", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const placed = { ...looseAllocation, id: "a-1-1-false", quantity: 1, slot_row: 1, slot_column: 1, slot_front: false };
  await mockApi(page);
  await mockStorage(page, [placed]);
  await page.goto("/");
  await page.getByRole("button", { name: /^Cantina/ }).first().click();
  await page.locator('[data-wine-row-id="wine-e2e-1"] article').click();
  await page.locator(".wine-detail:visible summary", { hasText: "Giacenza e acquisti" }).first().click();
  const rack = page.locator(".wine-storage-section:visible .wine-storage-rack").first();
  const bottle = rack.getByRole("button", { name: "Fila 1 · posto 1 · Barolo 2019 · questo vino" });
  await bottle.click();
  await expect(bottle).toHaveAttribute("aria-pressed", "true");
  await expect(rack.getByText("Tocca uno slot vuoto per spostarla.")).toBeVisible();
  await expect(rack.locator(".cellar-rack-slot.is-target").first()).toBeVisible();
  // A bottle low in the rack shows its name in the head, which stays below the app bar.
  await rack.getByRole("button", { name: "Fila 6 · davanti 1 · Barolo 2019 · questo vino" }).click();
  await expect(rack.locator(".cellar-rack-head")).toContainText("Fila 6 · davanti 1");
  await expectHeadVisible(rack.locator(".cellar-rack-head"));
  await rack.screenshot({ path: testInfo.outputPath("picked-low.png"), animations: "disabled" });
  await bottle.click();
  await expectNoHorizontalOverflow(page);
  await rack.screenshot({ path: testInfo.outputPath("picked.png"), animations: "disabled" });
  // Tapping it again puts it back down.
  await bottle.click();
  await expect(bottle).toHaveAttribute("aria-pressed", "false");
  await bottle.click();
  await rack.getByRole("button", { name: "Fila 4 · posto 3 · libero" }).click();
  await expect.poll(() => page.evaluate(() => JSON.parse(window.sessionStorage.getItem("rack-relocation") || "{}"))).toMatchObject({ wine_id: "wine-e2e-1", source_allocation_id: "a-1-1-false", quantity: 1, location_id: "loc-1", slot_row: 4, slot_column: 3, slot_front: false });
  await expect(rack.getByText("Tocca uno slot vuoto per spostarla.")).toHaveCount(0);
});
