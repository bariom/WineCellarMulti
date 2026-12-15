import { expect, test, type Page } from "@playwright/test";
import { memberships, mockApi, session, wine } from "./fixtures/app";

const recognition = {
  recognition_id: "scan-1", status: "recognized", producer: "Brezza", estate: "", wine_name: "Barolo Cannubi", cuvee: "",
  vintage: "2019", appellation: "Barolo DOCG", region: "Piemonte", country: "Italia", wine_type: "Red",
  label_text: ["BAROLO CANNUBI"], alternative_candidates: [], needs_user_confirmation: false, recognition_notes: [],
  provider: "luna", matches: [], estimated_cost_usd: "0.0018",
};

/** Answers the label scan, the affinity and the quick look; keeps the AI request's body. */
async function mockQuickLook(page: Page, match: object = { score: 0.75, confidence: 0.6, matching_traits: ["body", "tannin"], conflicting_traits: [], estimated_cost_usd: "0.0123" }) {
  await page.evaluate(([scan, match]) => {
    const original = window.fetch;
    window.fetch = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes("/catalog/recognize-bottle")) return Response.json(scan);
      if (url.includes("/wishlist/taste-match-preview")) return Response.json(match);
      if (url.includes("/catalog/quick-look")) return Response.json({ grapes_text: "Nebbiolo 100%", notes: "", generated: false, estimated_cost_usd: 0 });
      if (url.includes("/ai/wine-quick-look")) {
        sessionStorage.setItem("quick-look-body", String(init?.body));
        return Response.json({ grapes_text: "Nebbiolo 100%", notes: "Barolo austero e floreale: rosa, ciliegia e catrame, tannino fitto. Chiede tempo e piatti importanti.", generated: true, estimated_cost_usd: 0.0021 });
      }
      return original(input, init);
    };
  }, [recognition, match] as const);
}

test("will I like it: with no ratings and no stated taste, the questions come before the camera", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await mockApi(page, [], true, memberships, [wine], { ...session, can_use_label_recognition: true });
  await page.goto("/");
  await page.evaluate(() => {
    const original = window.fetch;
    window.fetch = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes("/taste-profile/me/declared")) return Response.json({ answers: {}, updated_at: null });
      if (url.endsWith("/taste-profile/me")) return Response.json({ profiles: [], evidence: {} });
      return original(input, init);
    };
  });
  const open = page.getByRole("button", { name: /Mi piacerà\?/ });
  const warning = page.locator("dialog.app-dialog[open]");
  await open.click();
  await expect(warning).toContainText("Cosa cerchi in un vino");
  await page.screenshot({ path: testInfo.outputPath("taste-warning-360.png") });
  await warning.getByRole("button", { name: "Scansiona comunque" }).click();
  const scanner = page.getByRole("dialog", { name: "Scansiona etichetta" });
  await expect(scanner).toBeVisible();
  await scanner.getByRole("button", { name: "Chiudi", exact: true }).click();
  await expect(scanner).toHaveCount(0);

  await open.click();
  await warning.getByRole("button", { name: "Rispondi alle domande" }).click();
  await expect(scanner).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Cosa cerchi in un vino" })).toBeInViewport();
  await expect(page.getByRole("radio", { name: "Quanto corpo cerchi in un vino? 1/5" })).toBeVisible();
});

const LABEL = {
  name: "label.svg",
  mimeType: "image/svg+xml",
  buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="300"><rect width="240" height="300" fill="#602339"/></svg>'),
};

test("will I like it: a user Vinaris does not know yet is sent to what they look for in a wine", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockApi(page, [], true, memberships, [wine], { ...session, can_use_label_recognition: true });
  await page.goto("/");
  await mockQuickLook(page, { score: null, confidence: 0, matching_traits: [], conflicting_traits: [], unavailable_reason: "missing_user_profile" });
  await page.getByRole("button", { name: /Mi piacerà\?/ }).click();
  const scanner = page.getByRole("dialog", { name: "Scansiona etichetta" });
  await scanner.locator('input[type="file"]').setInputFiles(LABEL);

  await expect(scanner.getByText("Affinità non ancora disponibile")).toBeVisible();
  const link = scanner.getByRole("button", { name: "Dicci cosa cerchi in un vino" });
  for (const width of [360, 390, 430]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await link.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath(`quick-look-taste-gap-${width}.png`) });
  }
  await link.click();
  await expect(scanner).toBeHidden();
  await expect(page.getByRole("heading", { name: "Cosa cerchi in un vino" })).toBeInViewport();
});

test("will I like it: scan a label from home, explain it on request, then add it to the wishlist", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockApi(page, [], true, memberships, [wine], { ...session, can_use_label_recognition: true });
  await page.goto("/");
  await mockQuickLook(page);
  await page.getByRole("button", { name: /Mi piacerà\?/ }).click();
  const scanner = page.getByRole("dialog", { name: "Scansiona etichetta" });
  await expect(scanner).toBeVisible();
  await scanner.locator('input[type="file"]').setInputFiles({
    name: "label.svg",
    mimeType: "image/svg+xml",
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="300"><rect width="240" height="300" fill="#602339"/></svg>'),
  });

  await expect(scanner.getByRole("heading", { name: "Barolo Cannubi" })).toBeVisible();
  await expect(scanner.getByText("4.5/6")).toBeVisible();
  await expect(scanner.locator(".wishlist-live-affinity i.half")).toHaveCount(1);
  await expect(scanner.getByText("Nebbiolo 100%")).toBeVisible();
  await expect(scanner.getByText(/Profilo sensoriale AI · \$0.0123/)).toBeVisible();
  await scanner.getByRole("button", { name: "Spiegami questo vino" }).click();
  await expect(scanner.getByText(/Barolo austero e floreale/)).toBeVisible();
  await expect(scanner.getByText(/Salvato nel catalogo Vinaris/)).toBeVisible();
  const body = await page.evaluate(() => JSON.parse(sessionStorage.getItem("quick-look-body") || "null"));
  expect(body).toMatchObject({ name: "Barolo Cannubi", producer: "Brezza", vintage: "2019", locale: "it" });

  const wishlist = scanner.getByRole("button", { name: "Aggiungi alla wishlist" });
  const cellar = scanner.getByRole("button", { name: "Aggiungi in cantina" });
  for (const width of [360, 390, 430]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    const [wishlistBox, cellarBox] = await Promise.all([wishlist.boundingBox(), cellar.boundingBox()]);
    expect(wishlistBox!.y + wishlistBox!.height).toBeLessThanOrEqual(844);
    expect(wishlistBox!.x + wishlistBox!.width <= cellarBox!.x).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`quick-look-${width}.png`) });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await wishlist.click();
  await expect(scanner).toBeHidden();
  await expect(page.getByRole("textbox", { name: "Nome", exact: true }).first()).toHaveValue("Barolo Cannubi");
});

test("will I like it: a vintage missing from the front label is asked for before the affinity", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockApi(page, [], true, memberships, [wine], { ...session, can_use_label_recognition: true });
  await page.goto("/");
  await page.evaluate((scan) => {
    const original = window.fetch;
    window.fetch = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes("/catalog/recognize-bottle")) return Response.json(scan);
      if (url.includes("/wishlist/taste-match-preview")) {
        sessionStorage.setItem("preview-body", String(init?.body));
        return Response.json({ score: 0.7, confidence: 0.6, matching_traits: [], conflicting_traits: [] });
      }
      if (url.includes("/catalog/quick-look")) return Response.json({ grapes_text: "", notes: "", generated: false, estimated_cost_usd: 0 });
      return original(input, init);
    };
  }, { ...recognition, vintage: "" });
  await page.getByRole("button", { name: /Mi piacerà\?/ }).click();
  const scanner = page.getByRole("dialog", { name: "Scansiona etichetta" });
  await scanner.locator('input[type="file"]').setInputFiles(LABEL);

  const question = page.locator("dialog.app-dialog[open]");
  await expect(question).toContainText("non leggo l’annata");
  await expect(question.getByRole("button", { name: "Senza annata" })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("quick-look-vintage-question-390.png") });
  await question.getByRole("textbox").fill("2021");
  await question.getByRole("button", { name: "Usa questa annata" }).click();

  await expect(scanner.getByText("4/6")).toBeVisible();
  await expect(scanner.getByText("Brezza · 2021")).toBeVisible();
  const body = await page.evaluate(() => JSON.parse(sessionStorage.getItem("preview-body") || "null"));
  expect(body).toMatchObject({ name: "Barolo Cannubi", vintage: "2021" });
});

test("will I like it needs label recognition and AI credit or a key", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  // Recognition on, but no AI credit and no key.
  await mockApi(page, [], false, memberships, [wine], { ...session, can_use_label_recognition: true });
  await page.goto("/");
  await expect(page.locator(".cellar-home-hero").first()).toBeVisible();
  await expect(page.getByRole("button", { name: /Mi piacerà\?/ })).toHaveCount(0);
});

test("will I like it sits with the home tools, beside the cellar's figures", async ({ page }, testInfo) => {
  await mockApi(page, [], true, memberships, [wine], { ...session, can_use_label_recognition: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  const entry = page.getByRole("button", { name: /Mi piacerà\?/ });
  const hero = page.locator(".cellar-home-hero").first();
  await expect(entry).toBeVisible();
  const [entryBox, heroBox] = await Promise.all([entry.boundingBox(), hero.boundingBox()]);
  // Desktop: in the right column, clear of the title and figures.
  expect(entryBox!.x).toBeGreaterThanOrEqual(heroBox!.x + heroBox!.width);
  expect(entryBox!.height).toBeLessThanOrEqual(48);
  await page.screenshot({ path: testInfo.outputPath("home-1440.png"), clip: { x: 0, y: 0, width: 1440, height: 420 } });
  for (const width of [360, 390, 430]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(entry).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    const [phoneEntry, phoneHero] = await Promise.all([entry.boundingBox(), hero.boundingBox()]);
    // Phone: one line under the figures.
    expect(phoneEntry!.y).toBeGreaterThanOrEqual(phoneHero!.y + phoneHero!.height - 1);
    expect(phoneEntry!.height).toBeLessThanOrEqual(56);
    await page.screenshot({ path: testInfo.outputPath(`home-${width}.png`), clip: { x: 0, y: 0, width, height: 520 } });
  }
  // The Add menu offers it too.
  await page.getByRole("button", { name: "Aggiungi", exact: true }).first().click();
  await expect(page.getByRole("dialog", { name: "Cosa vuoi aggiungere?" }).getByRole("button", { name: /Mi piacerà\?/ })).toBeVisible();
});

test("on desktop, will I like it lines up under the assistant bar", async ({ page }, testInfo) => {
  await mockApi(page, [], true, memberships, [wine], { ...session, can_use_label_recognition: true, cellar_ai_assistant_available: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  const ask = page.locator(".home-assistant-ask");
  const entry = page.getByRole("button", { name: /Mi piacerà\?/ });
  await expect(ask).toBeVisible();
  await expect(entry).toBeVisible();
  const [askBox, entryBox] = await Promise.all([ask.boundingBox(), entry.boundingBox()]);
  expect(entryBox!.y).toBeGreaterThanOrEqual(askBox!.y + askBox!.height);
  expect(entryBox!.y - (askBox!.y + askBox!.height)).toBeLessThanOrEqual(16);
  expect(Math.abs(entryBox!.x - askBox!.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(entryBox!.width - askBox!.width)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: testInfo.outputPath("home-1440-assistant.png"), clip: { x: 0, y: 0, width: 1440, height: 420 } });
});
