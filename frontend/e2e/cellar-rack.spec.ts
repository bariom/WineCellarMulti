import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { memberships, mockApi, openSommelierFeature, session, wine } from "./fixtures/app";

const fridge = { id: "loc-1", name: "Weinecke", description: "", is_default: true, sort_order: 0, bottle_count: 9, rack_rows: 6, rack_columns: 6, rack_front_slots: 2, bins: [] };
const slot = (row: number, column: number, front: boolean, wine_type: string, wine_id = "wine-e2e-1") => ({ allocation_id: `a-${row}-${column}-${front}`, wine_id, wine_name: "Barolo", producer: "Rinaldi", vintage: "2019", wine_type, slot_row: row, slot_column: column, slot_front: front });
const slots = [slot(1, 1, false, "Red"), slot(1, 2, false, "Red"), slot(2, 1, false, "White", "wine-other"), slot(6, 4, false, "Sparkling", "wine-other"), slot(6, 1, true, "Rosé"), slot(6, 2, true, "Red")];

const looseAllocation = { id: "alloc-1", wine_id: "wine-e2e-1", location_id: "loc-1", location_name: "Weinecke", bin_id: null, bin_name: "", quantity: 3 };

async function mockStorage(page: Page, allocations: unknown[] = [looseAllocation], location: typeof fridge & { rack_shape?: string } = fridge, placed = slots) {
  await page.addInitScript(({ fridge, slots, allocations }) => {
    const previous = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url, window.location.origin);
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
      if (url.pathname === "/api/v1/storage/locations") return json([fridge]);
      if (url.pathname === "/api/v1/storage/locations/loc-1" && init?.method === "PATCH") {
        window.sessionStorage.setItem("rack-layout", String(init.body));
        Object.assign(fridge, JSON.parse(String(init.body)));
        return json(fridge);
      }
      if (url.pathname === "/api/v1/storage/locations/loc-1/slots") return json(slots);
      if (url.pathname === "/api/v1/storage/allocations") return json(allocations);
      if (url.pathname === "/api/v1/storage/relocations") {
        window.sessionStorage.setItem("rack-relocation", String(init?.body || ""));
        return json([]);
      }
      if (url.pathname === "/api/v1/inventory/movements" && init?.method === "POST") {
        window.sessionStorage.setItem("rack-exit", String(init?.body || ""));
        return json([]);
      }
      if (/^\/api\/v1\/wines\/[^/]+\/consume$/.test(url.pathname)) {
        window.sessionStorage.setItem("rack-consume", `${url.pathname} ${String(init?.body || "")}`);
        return json({});
      }
      return previous(input, init);
    };
  }, { fridge: location, slots: placed, allocations });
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
    // Two taps within 400 ms open the take-out menu instead.
    await page.waitForTimeout(450);
    await rack.getByRole("button", { name: "Fila 6 · davanti 1 · Barolo 2019" }).click();
    await expect(head).toContainText("Weinecke");
    await expectNoHorizontalOverflow(page);
    await rack.screenshot({ path: testInfo.outputPath("rack.png") });
    await page.getByRole("button", { name: "Modifica rack" }).click();
    await expect(page.getByLabel("Extra davanti")).toHaveValue("2");
    await expectNoHorizontalOverflow(page);
  });
}

async function openRackSettings(page: Page) {
  await page.goto("/");
  if (page.viewportSize()!.width >= 1100) await page.getByRole("button", { name: "Impostazioni", exact: true }).click();
  else {
    await page.getByRole("button", { name: "Apri menu account", exact: true }).click();
    await page.getByRole("menuitem", { name: "Impostazioni" }).click();
  }
  await page.getByRole("tab", { name: "Collocazione", exact: true }).click();
}

// Every slot lies inside its rack, and the shelf's centre is where the drawing says.
async function shelfBoxes(rack: Locator) {
  return rack.locator(".cellar-rack-row").evaluateAll((rows) => rows.map((row) => {
    const slots = [...row.querySelectorAll(".cellar-rack-back .cellar-rack-slot")].map((slot) => slot.getBoundingClientRect());
    return { left: slots[0].left, right: slots[slots.length - 1].right, pitch: slots.length > 1 ? slots[1].left - slots[0].left : 0 };
  }));
}

for (const viewport of [{ width: 360, height: 800 }, { width: 390, height: 844 }, { width: 430, height: 932 }, { width: 1280, height: 900 }]) {
  test(`draws a small fridge of 2, 4, 4 and 2 bottles and saves its shape at ${viewport.width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    await mockApi(page);
    await mockStorage(page, [], { ...fridge, rack_rows: 4, rack_columns: 4, rack_front_slots: 0 }, [slot(1, 1, false, "Red"), slot(2, 3, false, "White"), slot(4, 2, false, "Sparkling")]);
    await openRackSettings(page);
    await page.getByRole("button", { name: "Modifica rack" }).click();
    const form = page.locator(".cellar-rack-form");
    await form.getByRole("radio", { name: "Libera" }).check();
    for (const row of [1, 4]) for (let tap = 0; tap < 2; tap += 1) await form.getByRole("button", { name: `Fila ${row}: una in meno` }).click();
    await expect(form.getByRole("group", { name: "Disegno del rack" }).getByRole("button", { pressed: true })).toHaveCount(12);
    await expectNoHorizontalOverflow(page);
    await form.screenshot({ path: testInfo.outputPath("shape-form.png") });
    await form.getByRole("button", { name: "Salva rack" }).click();
    await expect.poll(() => page.evaluate(() => JSON.parse(window.sessionStorage.getItem("rack-layout") || "{}"))).toEqual({ rack_rows: 4, rack_columns: 4, rack_front_slots: 0, rack_shape: "11/1111/1111/11" });
    const rack = page.locator(".cellar-rack.is-shaped");
    await expect(rack.locator(".cellar-rack-slot")).toHaveCount(12);
    await expect(rack.locator(".cellar-rack-head")).toContainText("3 / 12 posti");
    const shelves = await shelfBoxes(rack);
    for (const shelf of shelves) {
      expect(Math.abs((shelf.left + shelf.right) / 2 - (shelves[1].left + shelves[1].right) / 2)).toBeLessThan(1);
      expect(Math.abs(shelf.pitch - shelves[1].pitch)).toBeLessThan(1);
    }
    expect(shelves[0].left - shelves[1].left).toBeGreaterThan(shelves[1].pitch * .9);
    await expectNoHorizontalOverflow(page);
    await page.locator(".storage-location-list").screenshot({ path: testInfo.outputPath("shape-rack.png") });
  });
}

test("a staggered rack with gaps fills down the column within half a place", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const stocked = { ...wine, storage_allocations: [{ id: "alloc-loose", wine_id: wine.id, location_id: null, location_name: "", bin_id: null, bin_name: "", quantity: 4 }] };
  await mockApi(page, [], false, memberships, [stocked]);
  await mockStorage(page, [], { ...fridge, rack_rows: 5, rack_front_slots: 0, rack_shape: "11111/111111/11011/111111/11111" }, [slot(2, 2, false, "Red"), slot(5, 5, false, "Rosé")]);
  await openRackSettings(page);
  const rack = page.locator(".cellar-rack.is-shaped");
  await expect(rack.locator(".cellar-rack-slot")).toHaveCount(26);
  await expect(rack.getByRole("button", { name: /^Fila 3 · posto 3/ })).toHaveCount(0);
  const shelves = await shelfBoxes(rack);
  expect(Math.abs(shelves[0].left - shelves[1].left - shelves[1].pitch / 2)).toBeLessThan(1);
  await rack.getByRole("button", { name: "Fila 1 · posto 3 · libero" }).click();
  const filler = page.getByRole("region", { name: "Scegli il vino per lo slot" });
  await filler.getByRole("button", { name: "Una in più" }).click();
  await filler.getByRole("button", { name: "Una in più" }).click();
  await filler.getByRole("radio", { name: "In verticale" }).check();
  const selected = () => rack.locator(".cellar-rack-slot.is-selected").evaluateAll((items) => items.map((item) => item.getAttribute("aria-label")));
  // Below 1-3 the nearest places are 2-3, then the gap of shelf 3 is skipped, then 4-3.
  await expect.poll(selected).toEqual(["Fila 1 · posto 3 · libero", "Fila 2 · posto 3 · libero", "Fila 4 · posto 3 · libero"]);
  await expectNoHorizontalOverflow(page);
  await rack.screenshot({ path: testInfo.outputPath("staggered.png") });
  // Along the row the gap is stepped over.
  await filler.getByRole("button", { name: "Annulla" }).click();
  await rack.getByRole("button", { name: "Fila 3 · posto 2 · libero" }).click();
  await filler.getByRole("button", { name: "Una in più" }).click();
  await filler.getByRole("radio", { name: "In orizzontale" }).check();
  await expect.poll(selected).toEqual(["Fila 3 · posto 2 · libero", "Fila 3 · posto 4 · libero"]);
});

test("the free-form drawing opens gaps, keeps shelves while a number is typed and goes back to a rectangle", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await mockApi(page);
  await mockStorage(page, [], { ...fridge, rack_rows: 3, rack_columns: 4, rack_front_slots: 1, rack_shape: "11/1111/111" }, []);
  await openRackSettings(page);
  await expect(page.locator(".cellar-rack.is-shaped .cellar-rack-slot.is-front")).toHaveCount(3);
  await page.locator(".cellar-rack").screenshot({ path: testInfo.outputPath("shape-front.png") });
  await page.getByRole("button", { name: "Modifica rack" }).click();
  const form = page.locator(".cellar-rack-form");
  const drawing = form.getByRole("group", { name: "Disegno del rack" });
  await drawing.getByRole("button", { name: "Fila 1 · posto 2" }).click();
  // The last place of a shelf stays.
  await expect(drawing.getByRole("button", { name: "Fila 1 · posto 1" })).toBeDisabled();
  await drawing.getByRole("button", { name: "Fila 2 · posto 2" }).click();
  await form.getByLabel("Ripiani").fill("");
  await expect(drawing.getByRole("button", { pressed: true })).toHaveCount(1);
  await form.getByLabel("Ripiani").fill("4");
  await form.getByRole("button", { name: "Fila 4: una in più" }).click();
  await form.screenshot({ path: testInfo.outputPath("gaps.png") });
  await form.getByRole("button", { name: "Salva rack" }).click();
  const layout = () => page.evaluate(() => JSON.parse(window.sessionStorage.getItem("rack-layout") || "{}"));
  await expect.poll(layout).toEqual({ rack_rows: 4, rack_columns: 4, rack_front_slots: 1, rack_shape: "10/1011/111/1111" });
  await expect(page.locator(".cellar-rack.is-shaped .cellar-rack-row")).toHaveCount(4);
  await page.getByRole("button", { name: "Modifica rack" }).click();
  await page.locator(".cellar-rack-form").getByRole("radio", { name: "Rettangolare" }).check();
  await expect(page.getByLabel("Bottiglie per ripiano")).toHaveValue("4");
  await page.getByRole("button", { name: "Salva rack" }).click();
  await expect.poll(layout).toEqual({ rack_rows: 4, rack_columns: 4, rack_front_slots: 1, rack_shape: null });
  await expect(page.locator(".cellar-rack:not(.is-shaped) .cellar-rack-slot")).toHaveCount(20);
});

test("removing the shelf of the selected slot closes the picker", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const stocked = { ...wine, storage_allocations: [{ id: "alloc-loose", wine_id: wine.id, location_id: null, location_name: "", bin_id: null, bin_name: "", quantity: 2 }] };
  await mockApi(page, [], false, memberships, [stocked]);
  await mockStorage(page, [], fridge, []);
  await openRackSettings(page);
  await page.locator(".cellar-rack").getByRole("button", { name: "Fila 6 · posto 1 · libero" }).click();
  const filler = page.getByRole("region", { name: "Scegli il vino per lo slot" });
  await filler.getByRole("button", { name: "Una in più" }).click();
  await page.getByRole("button", { name: "Modifica rack" }).click();
  await page.getByLabel("Ripiani").fill("5");
  await page.getByRole("button", { name: "Salva rack" }).click();
  await expect(page.locator(".cellar-rack .cellar-rack-row")).toHaveCount(5);
  await expect(filler).toHaveCount(0);
});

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
  await expect(section.locator(".storage-move-direction")).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
  await section.screenshot({ path: testInfo.outputPath("move.png") });
  await section.getByRole("button", { name: /Sposta 1 bottiglia in Weinecke · Fila 3 · posto 2/ }).click();
  await expect.poll(() => page.evaluate(() => JSON.parse(window.sessionStorage.getItem("rack-relocation") || "{}"))).toMatchObject({ slot_row: 3, slot_column: 2, slot_front: false, quantity: 1, location_id: "loc-1" });
});

test("places several bottles from a slot along the row or down the column", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockApi(page);
  await mockStorage(page);
  await page.goto("/");
  await page.getByRole("button", { name: /^Cantina/ }).first().click();
  await page.locator('[data-wine-row-id="wine-e2e-1"] article').click();
  await page.locator(".wine-detail:visible summary", { hasText: "Giacenza e acquisti" }).first().click();
  const section = page.locator(".wine-storage-section:visible").first();
  await section.getByRole("button", { name: "Sposta" }).click();
  await section.getByRole("button", { name: "Una in più" }).click();
  await section.getByRole("button", { name: "Una in più" }).click();
  await section.getByPlaceholder("Cerca o scrivi una location").fill("Weinecke");
  const picker = section.locator(".storage-move-slot");
  // Row 5 from slot 1: across the row there is room for 3.
  await picker.getByRole("button", { name: "Fila 5 · posto 1 · libero" }).click();
  await expect(picker.getByRole("radio", { name: "In orizzontale" })).toBeChecked();
  await expect(picker.locator(".cellar-rack-slot.is-selected")).toHaveCount(3);
  // Down column 1 only rows 5 and 6 are left: refused, nothing is sent.
  await picker.getByRole("radio", { name: "In verticale" }).check();
  await expect(picker.locator(".cellar-rack-slot.is-selected")).toHaveCount(2);
  await expect(picker.getByRole("alert")).toContainText("ci sono solo 2 posti liberi nella colonna");
  const submit = section.getByRole("button", { name: /^Sposta 3 bottiglie/ });
  await expect(submit).toBeDisabled();
  await expectNoHorizontalOverflow(page);
  await section.screenshot({ path: testInfo.outputPath("short.png") });
  // Column 3 from row 1 skips nothing and fits.
  await picker.getByRole("button", { name: "Fila 1 · posto 3 · libero" }).click();
  await expect(picker.getByRole("alert")).toHaveCount(0);
  await expect(picker.locator(".cellar-rack-slot.is-selected")).toHaveCount(3);
  await section.screenshot({ path: testInfo.outputPath("column.png") });
  await expect(submit).toHaveText(/Sposta 3 bottiglie in Weinecke · da Fila 1 · posto 3/);
  await submit.click();
  await expect.poll(() => page.evaluate(() => JSON.parse(window.sessionStorage.getItem("rack-relocation") || "{}"))).toMatchObject({ quantity: 3, slot_row: 1, slot_column: 3, slot_front: false, slot_direction: "column" });
});

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true, isMobile: true });

  test("double-tapping a bottle takes it out of the rack as drunk, another exit or just unslotted", async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockApi(page);
    await mockStorage(page);
    await page.goto("/");
    await page.getByRole("button", { name: "Apri menu account", exact: true }).tap();
    await page.getByRole("menuitem", { name: "Impostazioni" }).tap();
    await page.getByRole("tab", { name: "Collocazione", exact: true }).tap();
    const rack = page.locator(".cellar-rack");
    const head = rack.locator(".cellar-rack-head");
    const stored = (key: string) => page.evaluate((name) => window.sessionStorage.getItem(name) || "", key);
    // Raw taps: the checks of locator.tap() can take longer than the 400 ms double-tap window.
    const doubleTap = async (name: string) => {
      const bottle = rack.getByRole("button", { name });
      await bottle.evaluate((element) => element.scrollIntoView({ block: "center" }));
      const box = (await bottle.boundingBox())!;
      for (let tap = 0; tap < 2; tap += 1) await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    };

    await doubleTap("Fila 2 · posto 1 · Barolo 2019");
    const menu = head.getByRole("group", { name: "Cosa è successo a questa bottiglia" });
    await expect(menu).toBeVisible();
    await expect(head).toContainText("Fila 2 · posto 1");
    await expectHeadVisible(head);
    await expectNoHorizontalOverflow(page);
    await rack.screenshot({ path: testInfo.outputPath("exit-menu.png") });
    await menu.getByRole("button", { name: "Altra uscita" }).tap();
    await rack.screenshot({ path: testInfo.outputPath("exit-other.png") });
    await expect(menu.getByRole("button", { name: "Ritirata dal comproprietario" })).toHaveCount(0);
    await menu.getByRole("button", { name: "Rotta" }).tap();
    await expect.poll(async () => JSON.parse(await stored("rack-exit") || "{}")).toMatchObject({ wine_id: "wine-other", movement_type: "breakage", quantity: 1, storage_allocation_id: "a-2-1-false" });
    await expect(page.getByRole("status").filter({ hasText: "registrata come «rotta»" })).toBeVisible();
    await expect(menu).toHaveCount(0);

    await doubleTap("Fila 1 · posto 1 · Barolo 2019");
    await head.getByRole("button", { name: "Togli solo dal rack" }).tap();
    const unslotted = JSON.parse(await stored("rack-relocation"));
    expect(unslotted).toMatchObject({ wine_id: "wine-e2e-1", source_allocation_id: "a-1-1-false", quantity: 1, location_id: "loc-1" });
    expect(unslotted.slot_row).toBeUndefined();
    await expect(page.getByRole("status").filter({ hasText: "resta in Weinecke, senza slot" })).toBeVisible();

    // A single tap offers the same menu, for those who do not know the gesture.
    await rack.getByRole("button", { name: "Fila 1 · posto 2 · Barolo 2019" }).tap();
    await page.waitForTimeout(450);
    await expect(menu).toHaveCount(0);
    await page.getByRole("button", { name: "Togli…" }).tap();
    await head.getByRole("button", { name: "Bevuta" }).tap();
    await expect.poll(() => stored("rack-consume")).toContain("/api/v1/wines/wine-e2e-1/consume");
    expect(JSON.parse((await stored("rack-consume")).split(" ").slice(1).join(" "))).toMatchObject({ quantity: 1, storage_allocation_id: "a-1-2-false" });
    await expect(page.getByRole("status").filter({ hasText: "registrata come bevuta" })).toBeVisible();
  });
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

  test(`fills several slots from settings along the row or down the column at ${viewport.width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    const stocked = { ...wine, storage_allocations: [{ id: "alloc-loose", wine_id: wine.id, location_id: null, location_name: "", bin_id: null, bin_name: "", quantity: 3 }] };
    await mockApi(page, [], false, memberships, [stocked]);
    await mockStorage(page);
    await page.goto("/");
    await page.getByRole("button", { name: "Apri menu account", exact: true }).click();
    await page.getByRole("menuitem", { name: "Impostazioni" }).click();
    await page.getByRole("tab", { name: "Collocazione", exact: true }).click();
    const rack = page.locator(".cellar-rack");
    await rack.getByRole("button", { name: "Fila 5 · posto 1 · libero" }).click();
    const filler = page.getByRole("region", { name: "Scegli il vino per lo slot" });
    const choice = filler.getByRole("button", { name: new RegExp(wine.name) });
    await expect(choice).toContainText("3 bott.");
    await filler.getByRole("button", { name: "Una in più" }).click();
    await filler.getByRole("button", { name: "Una in più" }).click();
    await expect(filler.getByRole("button", { name: "Una in più" })).toBeDisabled();
    await expect(filler.getByRole("radio", { name: "In orizzontale" })).toBeChecked();
    await expect(rack.locator(".cellar-rack-slot.is-selected")).toHaveCount(3);
    // Down column 1 only rows 5 and 6 are left: the wine cannot be picked.
    await filler.getByRole("radio", { name: "In verticale" }).check();
    await expect(rack.locator(".cellar-rack-slot.is-selected")).toHaveCount(2);
    await expect(filler.getByRole("alert")).toContainText("ci sono solo 2 posti liberi nella colonna");
    await expect(choice).toBeDisabled();
    await expectNoHorizontalOverflow(page);
    await page.locator(".storage-location-list").screenshot({ path: testInfo.outputPath("filler-short.png") });
    await filler.getByRole("radio", { name: "In orizzontale" }).check();
    await expect(filler.getByRole("alert")).toHaveCount(0);
    await page.locator(".storage-location-list").screenshot({ path: testInfo.outputPath("filler-row.png") });
    await choice.click();
    await expect.poll(() => page.evaluate(() => JSON.parse(window.sessionStorage.getItem("rack-relocation") || "{}"))).toMatchObject({ wine_id: wine.id, source_allocation_id: "alloc-loose", slot_row: 5, slot_column: 1, slot_front: false, quantity: 3, slot_direction: "row", location_id: "loc-1" });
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
  // Tapping it again, after the double-tap window, puts it back down.
  await page.waitForTimeout(450);
  await bottle.click();
  await expect(bottle).toHaveAttribute("aria-pressed", "false");
  // Two quick taps open the take-out menu: pick it up again after a pause.
  await page.waitForTimeout(450);
  await bottle.click();
  await rack.getByRole("button", { name: "Fila 4 · posto 3 · libero" }).click();
  await expect.poll(() => page.evaluate(() => JSON.parse(window.sessionStorage.getItem("rack-relocation") || "{}"))).toMatchObject({ wine_id: "wine-e2e-1", source_allocation_id: "a-1-1-false", quantity: 1, location_id: "loc-1", slot_row: 4, slot_column: 3, slot_front: false });
  await expect(rack.getByText("Tocca uno slot vuoto per spostarla.")).toHaveCount(0);
});

test("the Sommelier says where a recommended wine is and shows it lit in the rack", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const placed = { ...looseAllocation, id: "a-1-2-false", quantity: 1, slot_row: 1, slot_column: 2, slot_front: false };
  await mockApi(page, [], true, memberships, [{ ...wine, storage_allocations: [placed] }], { ...session, cellar_ai_assistant_available: true });
  await mockStorage(page, [placed]);
  await page.addInitScript(({ id, name, producer }) => {
    const previous = window.fetch;
    window.fetch = async (input, init) => {
      const path = new URL(String(input instanceof Request ? input.url : input), location.href).pathname;
      if (path === "/api/v1/ai/cellar-assistant/ask") return Response.json({ answer: `Per la cena di questa sera ti consiglio il ${name}.`, wines: [{ id, name, producer, vintage: "2019" }], tools_used: [], model: "test-model", reasoning_effort: "low", estimated_cost_usd: "0.01" });
      if (path === "/api/v1/ai/cellar-commands") return Response.json({ command_id: "c", status: "unsupported", intent: "unsupported", message: "", candidates: [], catalog_candidates: [], wishlist_lists: [], matched_wine: null, tasting: null, purchase_draft: null, strategy_purpose: null, strategy_quantity: null, strategy_bulk: false, collection_bulk: false, model: "test-model", estimated_cost_usd: "0" });
      return previous(input, init);
    };
  }, { id: wine.id, name: wine.name, producer: wine.producer });
  await page.goto("/");
  await openSommelierFeature(page, /^Chiedi alla tua cantina/);
  await page.getByLabel("Chiedi o racconta", { exact: true }).fill("Cosa apro stasera?");
  await page.getByLabel("Chiedi o racconta", { exact: true }).press("Enter");
  const link = page.locator(".cellar-assistant-wine-link").first();
  await expect(link.locator(".wine-place")).toContainText("Weinecke · Fila 1 · posto 2");
  await expectNoHorizontalOverflow(page);
  await link.screenshot({ path: testInfo.outputPath("assistant-place.png") });
  await link.getByRole("button", { name: "Mostrami dove si trova" }).click();
  const rack = page.locator(".wine-storage-section:visible .cellar-rack.has-highlight").first();
  await expect(rack).toBeInViewport({ ratio: 0.6 });
  await expect(rack.getByRole("button", { name: /^Fila 1 · posto 2/ })).toHaveClass(/is-highlighted/);
  await page.screenshot({ path: testInfo.outputPath("shown.png") });
});

test("the daily suggestion says where the wine is and shows it in the rack", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const placed = { ...looseAllocation, id: "a-1-2-false", quantity: 1, slot_row: 1, slot_column: 2, slot_front: false };
  await mockApi(page, [], true, memberships, [{ ...wine, storage_allocations: [placed] }]);
  await mockStorage(page, [placed]);
  await page.goto("/");
  await page.getByRole("button", { name: /^Cantina/ }).first().click();
  await page.getByRole("button", { name: "Consiglio disponibile" }).first().click();
  const sommelier = page.getByRole("complementary", { name: "Sommelier della cantina" });
  const place = sommelier.locator(".wine-place").first();
  await expect(place).toContainText("Weinecke · Fila 1 · posto 2");
  await expectNoHorizontalOverflow(page);
  await sommelier.screenshot({ path: testInfo.outputPath("daily-place.png") });
  await place.getByRole("button", { name: "Mostrami dove si trova" }).click();
  const rack = page.locator(".wine-storage-section:visible .cellar-rack.has-highlight").first();
  await expect(rack).toBeInViewport({ ratio: 0.6 });
  await expect(rack.getByRole("button", { name: /^Fila 1 · posto 2/ })).toHaveClass(/is-highlighted/);
  await page.screenshot({ path: testInfo.outputPath("daily-shown.png") });
});

for (const viewport of [{ width: 360, height: 800 }, { width: 390, height: 844 }, { width: 430, height: 932 }]) {
  test(`the wine detail says where the bottles are and shows them in the rack at ${viewport.width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    const placed = { ...looseAllocation, id: "a-1-2-false", location_name: "Cantinetta del soggiorno", quantity: 1, slot_row: 1, slot_column: 2, slot_front: false };
    await mockApi(page, [], false, memberships, [{ ...wine, storage_allocations: [placed, { ...looseAllocation, id: "alloc-2", quantity: 3 }] }]);
    await mockStorage(page, [placed]);
    await page.goto("/");
    await page.getByRole("button", { name: /^Cantina/ }).first().click();
    await page.locator('[data-wine-row-id="wine-e2e-1"] article').click();
    const place = page.locator(".wine-detail:visible .detail-hero-place .wine-place").first();
    await expect(place).toContainText("Cantinetta del soggiorno · Fila 1 · posto 2 · Weinecke");
    await expectNoHorizontalOverflow(page);
    // Status and quantity stay above the drinking window, which the line pushes down only a little.
    await page.locator(".wine-detail:visible .detail-hero-metrics").first().screenshot({ path: testInfo.outputPath("hero-place.png") });
    await place.getByRole("button", { name: "Mostra nel rack" }).click();
    const rack = page.locator(".wine-storage-section:visible .cellar-rack.has-highlight").first();
    await expect(rack).toBeInViewport({ ratio: 0.6 });
    await expect(rack.getByRole("button", { name: /^Fila 1 · posto 2/ })).toHaveClass(/is-highlighted/);
  });
}

test("on the free plan the wine detail names the place without a rack button", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockApi(page, [], false, memberships, [{ ...wine, storage_allocations: [looseAllocation] }], { ...session, is_free_tier: true });
  await mockStorage(page);
  await page.goto("/");
  await page.getByRole("button", { name: /^Cantina/ }).first().click();
  await page.locator('[data-wine-row-id="wine-e2e-1"] article').click();
  const place = page.locator(".wine-detail:visible .detail-hero-place .wine-place").first();
  await expect(place).toContainText("Weinecke");
  await expect(place.getByRole("button")).toHaveCount(0);
});
