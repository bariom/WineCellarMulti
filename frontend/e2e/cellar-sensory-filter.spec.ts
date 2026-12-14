import { expect, test, type Page } from "@playwright/test";
import { memberships, mockApi, wine } from "./fixtures/app";

const wines = [
  { ...wine, id: "fruity", name: "Barbera Fruttata", grapes: [{ name: "Barbera", percentage: 100 }] },
  { ...wine, id: "tannic", name: "Barolo Austero", grapes: [{ name: "Nebbiolo", percentage: 100 }] },
  { ...wine, id: "blend", name: "Langhe Rosso", grapes: [{ name: "Nebbiolo", percentage: 60 }, { name: "Barbera", percentage: 40 }] },
  { ...wine, id: "unprofiled", name: "Rosso Senza Profilo", grapes: [{ name: "Dolcetto", percentage: 100 }] },
];

const dimensions = {
  fruity: { fruit: 0.82, tannin: 0.3 },
  tannic: { fruit: 0.4, tannin: 0.9 },
  blend: { fruit: 0.7, tannin: 0.6 },
};

async function openCellarFilters(page: Page) {
  await mockApi(page, [], false, memberships, wines);
  // The fixture's fetch answers every "/sensory" path from this key.
  await page.addInitScript((value) => window.sessionStorage.setItem("vinaris-test-sensory", value), JSON.stringify({ dimensions }));
  await page.goto("/");
  await page.getByRole("button", { name: /^Cantina/ }).first().click();
  await page.locator(".mobile-cellar-filter-trigger").filter({ visible: true }).click();
  const panel = page.locator("#cellar-advanced-filters");
  await expect(panel).toHaveAttribute("open", "");
  return panel;
}

const row = (page: Page, id: string) => page.locator(`[data-wine-row-id="${id}"]`);

test("cellar filters by sensory level, picks grapes by typing and sorts by a trait", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const panel = await openCellarFilters(page);

  // High fruit and low tannin: only the Barbera; the wine without a profile is counted as left out.
  await panel.getByRole("group", { name: "Frutto" }).getByRole("button", { name: "Alto" }).click();
  await panel.getByRole("group", { name: "Tannino" }).getByRole("button", { name: "Basso" }).click();
  await expect(panel.getByRole("group", { name: "Frutto" }).getByRole("button", { name: "Alto" })).toHaveAttribute("aria-pressed", "true");
  await expect(row(page, "fruity")).toHaveCount(1);
  await expect(row(page, "tannic")).toHaveCount(0);
  await expect(row(page, "blend")).toHaveCount(0);
  await expect(page.locator(".cellar-sensory-note")).toHaveText("1 vino trovato · 1 senza profilo sensoriale non considerati");
  const chips = page.locator(".active-cellar-filters");
  await expect(chips).toContainText("Frutto alto");
  await expect(chips).toContainText("Tannino basso");

  // Tapping the chosen level again clears it; the chip removes the other one.
  await panel.getByRole("group", { name: "Frutto" }).getByRole("button", { name: "Alto" }).click();
  await chips.getByRole("button", { name: /Tannino basso/ }).click();
  await expect(page.locator(".cellar-sensory-note")).toHaveCount(0);
  await expect(row(page, "unprofiled")).toHaveCount(1);

  // Grapes: typing suggests with counts, Enter adds; each grape is its own chip.
  const grapeSearch = panel.getByRole("combobox", { name: "Cerca un'uva" });
  await grapeSearch.fill("nebb");
  await expect(panel.getByRole("option", { name: /Nebbiolo\s*2 vini/ })).toBeVisible();
  await grapeSearch.press("Enter");
  await expect(chips.getByRole("button", { name: /Nebbiolo/ })).toBeVisible();
  await expect(row(page, "fruity")).toHaveCount(0);
  await expect(row(page, "tannic")).toHaveCount(1);
  await panel.getByRole("button", { name: "Togli Nebbiolo" }).click();
  await panel.locator(".grape-filter-popular").getByRole("button", { name: "Dolcetto" }).click();
  await expect(row(page, "unprofiled")).toHaveCount(1);
  await expect(row(page, "fruity")).toHaveCount(0);
  await chips.getByRole("button", { name: /Dolcetto/ }).click();

  // Sorting by a trait puts the highest first and shows its value on the row.
  await panel.getByRole("combobox", { name: "Ordina" }).selectOption("sensory_tannin");
  const ids = await page.locator("[data-wine-row-id]").evaluateAll((items) => items.map((item) => item.getAttribute("data-wine-row-id")));
  expect(ids.slice(0, 3)).toEqual(["tannic", "blend", "fruity"]);
  await expect(row(page, "tannic")).toContainText("Tannino 9,0");
});

for (const viewport of [{ width: 360, height: 800 }, { width: 390, height: 844 }, { width: 430, height: 932 }, { width: 1440, height: 900 }]) {
  test(`cellar filter panel fits at ${viewport.width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    const panel = await openCellarFilters(page);
    await expect(panel.getByRole("group", { name: "Mineralità" })).toBeVisible();
    // Secondary filters start folded.
    await expect(panel.getByRole("combobox", { name: "Stato" })).toBeHidden();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    const rows = await panel.locator(".sensory-level-row").evaluateAll((items) => items.map((item) => {
      const box = item.getBoundingClientRect();
      const seg = item.querySelector(".sensory-level-seg")!.getBoundingClientRect();
      return { right: box.right, segRight: seg.right };
    }));
    for (const item of rows) expect(item.segRight).toBeLessThanOrEqual(item.right + 0.5);
    await panel.screenshot({ path: testInfo.outputPath(`cellar-filters-${viewport.width}.png`) });
  });
}
