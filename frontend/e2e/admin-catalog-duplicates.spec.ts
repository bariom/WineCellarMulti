import { expect, test } from "@playwright/test";
import { answerAppDialog, memberships, mockApi, session, wine } from "./fixtures/app";

for (const locale of ["it", "en"] as const) {
  test(`an app administrator counts the catalog and merges a duplicate (${locale})`, async ({ page }, testInfo) => {
    const it = locale === "it";
    await page.setViewportSize({ width: 1440, height: 1000 });
    await mockApi(page, [], false, memberships, [wine], { ...session, locale, is_app_admin: true });
    await page.addInitScript(() => {
      const original = window.fetch;
      const entry = (id: string, producer: string, name: string, wines: number, is_active = true) => ({ id, producer, name, wines, is_active, type: "Red", region: "Ticino", appellation: "Ticino DOC", country: "Svizzera", format: "", grapes_text: "Merlot", source: "user" });
      let pairs = [
        { entries: [entry("a", "Azienda Agricola Vitivinicola Cadenazzi", "Vino 1", 3), entry("b", "Cadenazzi", "Vino 1", 1, false)], same_name: true },
        { entries: [entry("c", "Bibi Graetz", "Testamatta", 4), entry("d", "Bibi Graetz", "Testamata", 0)], same_name: false },
      ];
      let total = 1234;
      let merges = 0;
      const allPairs = pairs;
      window.fetch = async (input, init) => {
        const path = new URL(String(input), location.href).pathname;
        if (path.endsWith("/wines/catalog/summary")) return Response.json({ total, approved: total - 34, pending: 34 });
        if (path.endsWith("/wines/catalog/duplicates")) return Response.json({ total: pairs.length, pairs });
        if (path.includes("/distinct/")) {
          if (!path.endsWith("/wines/catalog/c/distinct/d")) return Response.json({ detail: "Wrong pair" }, { status: 404 });
          pairs = init?.method === "PUT" ? pairs.slice(0, 1) : allPairs;
          return new Response(null, { status: 204 });
        }
        if (path.endsWith("/merge") && init?.method === "POST") {
          merges++;
          if (merges === 1) return Response.json({ detail: "Temporary merge failure" }, { status: 503 });
          sessionStorage.setItem("catalog-merge", JSON.stringify([path, JSON.parse(String(init.body))]));
          const kept = pairs[0].entries[1];
          pairs = pairs.slice(1);
          total--;
          return Response.json({ entry: kept, wines: 3, wishlist: 1, tastings: 2 });
        }
        if (path.endsWith("/admin/operations/overview")) return Response.json(null);
        if (path.endsWith("/admin/operations/vineyards")) return Response.json({ located: 0, pending: 0, not_found: 0, filtered: 0, candidates: [], precision_counts: {} });
        if (path.endsWith("/admin/operations/ai-pricing")) return Response.json({ price_book: {}, ai_pack_markup_percent: "15", free_tier_ai_pack_markup_percent: "100", updated_at: null });
        if (path.endsWith("/wine-pulse/status")) return Response.json({ published: 0, latest_run: null, sources: [], next_cycle: null });
        if (path.endsWith("/taste-profile/admin/summary")) return Response.json({ wines_with_profile: 0, wines_without_profile: 1 });
        return original(input, init);
      };
    });
    await page.goto("/");
    await page.getByRole("button", { name: it ? "Impostazioni" : "Settings", exact: true }).click();
    await page.getByRole("tab", { name: it ? "Operatività" : "Operations", exact: true }).click();
    await page.getByRole("button", { name: it ? /Catalogo vini/ : /Wine catalog/ }).click();
    const total = page.locator(".admin-catalog-total");
    await expect(total).toContainText(it ? "1234 vini nel catalogo centrale" : "1,234 wines in the central catalog");
    await expect(total).toContainText(it ? "34 da approvare" : "34 pending");
    await page.locator("summary").filter({ hasText: it ? "Schede doppie" : "Duplicate entries" }).click();
    const panel = page.getByRole("region", { name: it ? "Schede doppie del catalogo" : "Duplicate catalog entries" });
    await panel.getByRole("button", { name: it ? "Cerca schede doppie" : "Find duplicates" }).click();
    await expect(panel).toContainText(it ? "2 possibili doppioni" : "2 possible duplicates");
    await expect(panel.getByRole("listitem").nth(1)).toContainText(it ? "Nomi solo simili" : "Names are only alike");
    for (const width of [360, 390, 430, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      await panel.scrollIntoViewIfNeeded();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
      const card = (await panel.getByRole("listitem").first().boundingBox())!;
      const [left, right] = await Promise.all([0, 1].map(async (index) => (await panel.getByRole("listitem").first().getByRole("button").nth(index).boundingBox())!));
      expect(left.x + left.width).toBeLessThanOrEqual(right.x);
      expect(right.x + right.width).toBeLessThanOrEqual(card.x + card.width);
      expect(Math.abs(left.y - right.y)).toBeLessThan(1);
      expect(Math.min(left.height, right.height)).toBeGreaterThanOrEqual(44);
      await panel.screenshot({ path: testInfo.outputPath(`catalog-duplicates-${locale}-${width}.png`) });
      await total.screenshot({ path: testInfo.outputPath(`catalog-total-${locale}-${width}.png`) });
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await panel.getByRole("button", { name: it ? /^Non è un doppione: Bibi Graetz - Testamatta/ : /^Not a duplicate: Bibi Graetz - Testamatta/ }).click();
    await expect(panel.getByRole("status")).toContainText(it ? "non saranno più proposte" : "will not be proposed");
    await expect(panel.getByRole("listitem")).toHaveCount(1);
    await panel.screenshot({ path: testInfo.outputPath(`catalog-duplicates-${locale}-distinct.png`) });
    await panel.getByRole("button", { name: it ? "Annulla" : "Undo", exact: true }).click();
    await expect(panel.getByRole("listitem")).toHaveCount(2);
    await expect(panel.getByRole("status")).toHaveCount(0);
    const keep = panel.getByRole("button", { name: `${it ? "Tieni questa" : "Keep this one"}: Cadenazzi - Vino 1`, exact: true });
    await keep.click();
    const question = await answerAppDialog(page, false);
    expect(question).toContain("Azienda Agricola Vitivinicola Cadenazzi - Vino 1");
    await keep.click();
    await answerAppDialog(page);
    await expect(panel.getByRole("alert")).toContainText("Temporary merge failure");
    await expect(panel.getByRole("listitem")).toHaveCount(2);
    await keep.click();
    await answerAppDialog(page);
    await expect(panel.getByRole("status")).toContainText(it ? "3 posizioni in cantina, 1 vini in wishlist, 2 degustazioni" : "3 cellar wines, 1 wishlist wines, 2 tastings");
    await expect(panel.getByRole("alert")).toHaveCount(0);
    await expect(panel.getByRole("listitem")).toHaveCount(1);
    await expect(total).toContainText(it ? "1233" : "1,233");
    expect(JSON.parse(await page.evaluate(() => sessionStorage.getItem("catalog-merge") || "[]"))).toEqual(["/api/v1/wines/catalog/b/merge", { duplicate_id: "a" }]);
    await panel.screenshot({ path: testInfo.outputPath(`catalog-duplicates-${locale}-merged.png`) });
  });
}
