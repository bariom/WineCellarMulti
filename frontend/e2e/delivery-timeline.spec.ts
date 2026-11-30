import { expect, test } from "@playwright/test";
import { memberships, mockApi, session, wine } from "./fixtures/app";

const isoDaysFromToday = (days: number) => {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
};

test("the delivery timeline flags past deliveries that never arrived", async ({ page }, testInfo) => {
  const wines = [
    { ...wine, id: "missed-wine", name: "Barolo in ritardo", status: "ordered", expected_delivery: isoDaysFromToday(-12) },
    { ...wine, id: "received-wine", name: "Barolo arrivato", status: "in_cellar", expected_delivery: isoDaysFromToday(-20) },
    { ...wine, id: "future-wine", name: "Barolo in arrivo", status: "ordered", expected_delivery: isoDaysFromToday(40) },
  ];
  await page.setViewportSize({ width: 1440, height: 1000 });
  await mockApi(page, [], false, memberships, wines, session);
  await page.goto("/");
  await page.locator(".dashboard-analysis-switcher > summary").click();
  await page.getByRole("tab", { name: "Timeline", exact: true }).click();

  const missed = page.getByRole("region", { name: "Consegne mancate", exact: true });
  await expect(missed).toBeVisible();
  await expect(missed.locator(".delivery-event")).toHaveCount(1);
  await expect(missed.locator(".delivery-event")).toContainText("Barolo in ritardo");
  await expect(missed.locator(".delivery-event")).toContainText("Consegna mancata");
  await expect(missed.locator(".delivery-event")).toContainText("12 g di ritardo");
  await expect(missed).not.toContainText("Barolo arrivato");
  await expect(page.locator(".timeline-card .delivery-timeline")).toContainText("Barolo in arrivo");
  await expect(page.locator(".timeline-kpi-missed")).toContainText("1");

  for (const [width, height] of [[360, 800], [390, 844], [430, 932], [1440, 1000]]) {
    await page.setViewportSize({ width, height });
    await missed.scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    if (width === 390 || width === 1440) await page.locator(".timeline-card").screenshot({ path: testInfo.outputPath(`missed-deliveries-${width}.png`) });
  }
});

// Each delivery counts once, in the nearest period: six bottles due in ten days are not also
// "in 90 days" and "in 12 months", and the periods add up to the bottles on their way.
test("delivery periods count each bottle once, in the nearest period", async ({ page }, testInfo) => {
  const wines = [
    { ...wine, id: "soon", name: "Arriva presto", status: "ordered", quantity: 6, expected_delivery: isoDaysFromToday(10) },
    { ...wine, id: "quarter", name: "Arriva in due mesi", status: "ordered", quantity: 2, expected_delivery: isoDaysFromToday(60) },
    { ...wine, id: "year", name: "Arriva in autunno", status: "ordered", quantity: 3, expected_delivery: isoDaysFromToday(200) },
    { ...wine, id: "later", name: "En primeur lontano", status: "ordered", quantity: 1, expected_delivery: isoDaysFromToday(500) },
  ];
  await page.setViewportSize({ width: 1440, height: 1000 });
  await mockApi(page, [], false, memberships, wines, session);
  await page.goto("/");
  await page.locator(".dashboard-analysis-switcher > summary").click();
  await page.getByRole("tab", { name: "Timeline", exact: true }).click();
  const kpis = page.getByLabel("Bottiglie in arrivo per periodo");
  const value = (label: string) => kpis.locator("div").filter({ hasText: label }).locator("strong");
  await expect(value("Entro 30 giorni")).toHaveText("6");
  await expect(value("Tra 31 e 90 giorni")).toHaveText("2");
  await expect(value("Tra 3 e 12 mesi")).toHaveText("3");
  await expect(value("Oltre 12 mesi")).toHaveText("1");
  await expect(value("Bottiglie in totale")).toHaveText("12");
  await kpis.scrollIntoViewIfNeeded();
  await page.locator(".dashboard-card.priority-card").filter({ has: kpis }).screenshot({ path: testInfo.outputPath("delivery-periods-1440.png") });
});
