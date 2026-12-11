import { expect, test, type Page } from "@playwright/test";
import { mockApi } from "./fixtures/app";

/** Answers the label-aging calls and keeps each PUT body, before the detail asks for the rule. */
async function mockLabelAging(page: Page, rule: { peak_years: number; end_years: number } | null) {
  await page.evaluate((initial) => {
    let current = initial;
    const original = window.fetch;
    window.fetch = async (input, init) => {
      if (String(input).includes("/label-aging")) {
        if (init?.method === "PUT") {
          const body = JSON.parse(String(init.body));
          sessionStorage.setItem("label-aging-body", String(init.body));
          if (body.save_label) current = { peak_years: body.peak_years, end_years: body.end_years };
          return Response.json({ label_aging: body.save_label ? current : null, wines: [] });
        }
        return Response.json(current);
      }
      return original(input, init);
    };
  }, rule);
}

async function openDetail(page: Page, rule: { peak_years: number; end_years: number } | null) {
  await mockApi(page);
  await page.goto("/");
  await mockLabelAging(page, rule);
  await page.getByRole("button", { name: /^Cantina/ }).first().click();
  await page.locator('[data-wine-row-id="wine-e2e-1"] article').click();
  const detail = page.locator(".wine-detail:visible").first();
  await expect(detail).toBeVisible();
  return detail;
}

const savedBody = (page: Page) => page.evaluate(() => JSON.parse(sessionStorage.getItem("label-aging-body") || "null"));

test("a bottle at its limit proposes the label's typical aging", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const detail = await openDetail(page, null);
  await detail.getByRole("button", { name: "Registra bevuta", exact: true }).click();
  const check = page.getByRole("group", { name: "Com'era?" });
  await expect(check.getByRole("radio")).toHaveCount(4);
  // No answer, no proposal.
  await expect(check.getByRole("checkbox")).toHaveCount(0);
  await check.getByRole("radio", { name: /Al limite/ }).click();
  // The fixture is a 2019, drunk today: at its limit after this many years.
  const years = new Date().getFullYear() - 2019;
  await expect(check).toContainText(`Era al limite a ${years} anni dalla vendemmia`);
  const label = check.getByRole("checkbox", { name: /Ricorda la durata tipica di Nebbiolo di Test/ });
  const vintage = check.getByRole("checkbox", { name: /Anticipa la finestra del 2019/ });
  await expect(label).toBeChecked();
  // The rule covers this vintage too, so its own box is ticked and locked.
  await expect(vintage).toBeChecked();
  await expect(vintage).toBeDisabled();
  for (const width of [360, 390, 430]) {
    await page.setViewportSize({ width, height: 844 });
    await check.scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await check.screenshot({ path: testInfo.outputPath(`maturity-check-${width}.png`) });
  }
  await page.getByRole("button", { name: "Salva degustazione", exact: true }).click();
  await expect.poll(() => savedBody(page)).toEqual({ peak_years: years - 1, end_years: years, save_label: true });
});

test("unticking the label rule changes only this vintage", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const detail = await openDetail(page, null);
  await detail.getByRole("button", { name: "Registra bevuta", exact: true }).click();
  const check = page.getByRole("group", { name: "Com'era?" });
  await check.getByRole("radio", { name: /Passato/ }).click();
  await check.getByRole("checkbox", { name: /Ricorda la durata tipica/ }).uncheck();
  await expect(check.getByRole("checkbox", { name: /Anticipa la finestra/ })).toBeEnabled();
  await page.getByRole("button", { name: "Salva degustazione", exact: true }).click();
  const years = new Date().getFullYear() - 2019;
  await expect.poll(() => savedBody(page)).toEqual({ peak_years: years - 2, end_years: years - 1, save_label: false });
});

test("the drinking window shows and edits the label's typical aging", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const detail = await openDetail(page, { peak_years: 4, end_years: 5 });
  const row = detail.locator(".label-aging");
  await expect(row).toContainText("Durata tipica dell'etichetta");
  await expect(row).toContainText("Picco entro 4 anni · beva entro 5");
  await row.getByRole("button", { name: "Modifica" }).click();
  await row.getByRole("button", { name: "Da bere entro: più" }).click();
  // The peak cannot pass the end: lowering the end below it drags the peak down.
  for (let step = 0; step < 3; step += 1) await row.getByRole("button", { name: "Da bere entro: meno" }).click();
  await expect(row.locator(".label-aging-stepper strong")).toHaveText(["3", "3"]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await row.screenshot({ path: testInfo.outputPath("label-aging-editor-390.png") });
  await row.getByRole("button", { name: "Salva" }).click();
  await expect.poll(() => savedBody(page)).toEqual({ peak_years: 3, end_years: 3, save_label: true });
  await expect(row).toContainText("Picco entro 3 anni · beva entro 3");
});
