import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { mockApi, openRecordTasting, wine, tastingArchive, memberships, session } from "./fixtures/app";
import { gpsPhoto } from "./fixtures/gpsPhoto";

async function picture(page: Page) {
  return page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 2200; canvas.height = 1200;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#567565"; context.fillRect(0, 0, 2200, 1200);
    context.fillStyle = "#ead9aa"; context.fillRect(700, 180, 800, 840);
    context.fillStyle = "#71334a"; context.fillRect(800, 500, 600, 420);
    return canvas.toDataURL("image/png").split(",")[1];
  });
}

// Real-world EXIF/XMP layouts (see fixtures/gps): Florence 43.77 N, 11.25 E unless noted.
const GPS_FIXTURES: Array<[string, { latitude: number; longitude: number } | null]> = [
  ["b-big-endian.jpg", { latitude: 43.77, longitude: 11.25 }],
  ["c-pointer-type-ifd.jpg", { latitude: 43.77, longitude: 11.25 }],
  ["d-ref-count-1.jpg", { latitude: 43.77, longitude: 11.25 }],
  ["e-zero-seconds-denominator.jpg", { latitude: 43.77, longitude: 11.25 }],
  ["f-decimal-minutes.jpg", { latitude: 43.77, longitude: 11.25 }],
  ["i-xmp-only.jpg", { latitude: 43.77, longitude: 11.25 }],
  ["j-xmp-only-decimal.jpg", { latitude: 43.77, longitude: 11.25 }],
  ["k-png-exif.png", { latitude: 43.77, longitude: 11.25 }],
  ["l-webp-pillow.webp", { latitude: 43.77, longitude: 11.25 }],
  ["n-south-west.jpg", { latitude: -33.867778, longitude: -151.21 }],
  ["o-no-gps.jpg", null],
  ["p-zero-zero.jpg", null],
  ["q-android-redacted.jpg", null],
];
const gpsFixture = (name: string) => readFileSync(new URL(`./fixtures/gps/${name}`, import.meta.url));

test("photo GPS is read from the EXIF and XMP layouts cameras, phones and editors write", async ({ page }) => {
  await mockApi(page);
  await page.goto("/");
  for (const [name, expected] of GPS_FIXTURES) {
    const location = await page.evaluate(async ({ data, name }) => {
      const path = "/src/domain/photoLocation.ts";
      const { photoLocation } = await import(path);
      return photoLocation(new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], name));
    }, { data: gpsFixture(name).toString("base64"), name });
    if (expected === null) expect(location, name).toBeNull();
    else {
      expect(location, name).not.toBeNull();
      expect(location.latitude, name).toBeCloseTo(expected.latitude, 5);
      expect(location.longitude, name).toBeCloseTo(expected.longitude, 5);
    }
  }
});

test("a gallery photo with GPS only in XMP keeps its location in the memory", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockApi(page);
  await page.goto("/");
  await openRecordTasting(page);
  const dialog = page.getByRole("dialog", { name: "Registra bevuta" });
  await dialog.getByRole("button", { name: /Un altro vino/ }).click();
  await dialog.getByLabel("Nome del vino", { exact: true }).fill("Ricordo XMP");
  const memory = dialog.getByRole("region", { name: "Foto ricordo", exact: true });
  await memory.getByLabel("Scegli foto ricordo", { exact: true }).setInputFiles({ name: "esportata.jpg", mimeType: "image/jpeg", buffer: gpsFixture("i-xmp-only.jpg") });
  await expect(memory.getByText("Posizione della foto inclusa nel ricordo. Potrai mostrarla sulla mappa.")).toBeVisible();
  const compressed = (await memory.getByRole("img", { name: "Foto ricordo della bevuta" }).getAttribute("src"))!;
  // The compressed upload carries the location as EXIF GPS, which the server reads.
  const location = await page.evaluate(async value => {
    const path = "/src/domain/photoLocation.ts";
    const { photoLocation } = await import(path);
    return photoLocation(new File([await (await fetch(value)).blob()], "compressed.jpg"));
  }, compressed);
  expect(location.latitude).toBeCloseTo(43.77, 6);
  expect(location.longitude).toBeCloseTo(11.25, 6);
});

test("a photo whose GPS the phone redacted can be placed by hand", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockApi(page);
  // The fixture answers /api/ inside the page; wrap it so the map config carries a geocoding key.
  await page.addInitScript(() => {
    const fixtureFetch = window.fetch;
    window.fetch = async (input, init) => String(input).includes("/api/v1/map-config")
      ? new Response(JSON.stringify({ satellite_enabled: false, arcgis_api_key: "test-key" }), { headers: { "Content-Type": "application/json" } })
      : fixtureFetch(input, init);
  });
  await page.route("https://geocode-api.arcgis.com/**", route => route.fulfill({ json: { candidates: [{ address: "Cuntrada di Rinaldi 25, 6835 Morbio Superiore", score: 100, location: { x: 9.0236, y: 45.8618 } }] } }));
  await page.goto("/");
  await openRecordTasting(page);
  const dialog = page.getByRole("dialog", { name: "Registra bevuta" });
  await dialog.getByRole("button", { name: /Un altro vino/ }).click();
  await dialog.getByLabel("Nome del vino", { exact: true }).fill("Ricordo senza GPS");
  const memory = dialog.getByRole("region", { name: "Foto ricordo", exact: true });
  await memory.getByLabel("Scegli foto ricordo", { exact: true }).setInputFiles({ name: "android.jpg", mimeType: "image/jpeg", buffer: gpsFixture("q-android-redacted.jpg") });
  await expect(memory.getByRole("status")).toContainText("Il telefono ha rimosso la posizione da questa foto");
  await expect(memory.getByText(/Carica da file \(su iPhone/)).toHaveCount(0);
  await memory.getByRole("button", { name: "Indica il luogo", exact: true }).click();
  const picker = memory.getByRole("group", { name: "Indica il luogo della foto" });
  await expect(picker.getByRole("button", { name: "Usa questo luogo" })).toBeDisabled();
  const search = picker.getByRole("searchbox", { name: "Cerca indirizzo o località" });
  await search.fill("Rinaldi 25 Morbio");
  // Enter searches; it must not submit the tasting form.
  await search.press("Enter");
  await expect(dialog).toBeVisible();
  await picker.getByRole("button", { name: /Morbio Superiore/ }).click();
  await expect(picker.locator(".memory-location-coordinates")).toHaveText("45.86180, 9.02360");
  // A tap on the map refines the point.
  const map = picker.locator(".leaflet-container");
  await map.scrollIntoViewIfNeeded();
  const box = (await map.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2 + 40, box.y + box.height / 2);
  await expect(picker.locator(".memory-location-coordinates")).not.toHaveText("45.86180, 9.02360");
  const [latitude, longitude] = (await picker.locator(".memory-location-coordinates").textContent())!.split(", ").map(Number);
  expect(longitude).toBeGreaterThan(9.0236);
  expect(latitude).toBeCloseTo(45.8618, 3);
  for (const width of [360, 390, 430, 1440]) {
    await page.setViewportSize({ width, height: width === 1440 ? 1000 : 844 });
    const container = (await memory.boundingBox())!;
    // The picker's own controls; Leaflet's zoom buttons keep the library size used by every app map.
    for (const button of await picker.locator(".memory-location-search button, .memory-location-actions button").all()) {
      const bounds = (await button.boundingBox())!;
      expect(bounds.x).toBeGreaterThanOrEqual(container.x);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(container.x + container.width + 0.5);
      expect(bounds.height).toBeGreaterThanOrEqual(44);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    if (width === 390) await memory.screenshot({ path: testInfo.outputPath("manual-place-picker-390.png") });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await picker.getByRole("button", { name: "Usa questo luogo" }).click();
  await expect(picker).toHaveCount(0);
  await expect(memory.getByText(/Luogo indicato a mano incluso nel ricordo \(45\.86/)).toBeVisible();
  const compressed = (await memory.getByRole("img", { name: "Foto ricordo della bevuta" }).getAttribute("src"))!;
  const saved = await page.evaluate(async value => {
    const path = "/src/domain/photoLocation.ts";
    const { photoLocation } = await import(path);
    return photoLocation(new File([await (await fetch(value)).blob()], "compressed.jpg"));
  }, compressed);
  expect(saved.latitude).toBeCloseTo(latitude, 5);
  expect(saved.longitude).toBeCloseTo(longitude, 5);
  await memory.screenshot({ path: testInfo.outputPath("manual-place-set-390.png") });
  await memory.getByRole("button", { name: "Rimuovi luogo" }).click();
  await expect(memory.getByRole("status")).toContainText("Il telefono ha rimosso la posizione");
  const cleared = (await memory.getByRole("img", { name: "Foto ricordo della bevuta" }).getAttribute("src"))!;
  expect(await page.evaluate(async value => {
    const path = "/src/domain/photoLocation.ts";
    const { photoLocation } = await import(path);
    return photoLocation(new File([await (await fetch(value)).blob()], "compressed.jpg"));
  }, cleared)).toBeNull();
});

for (const origin of ["cellar", "external"] as const) {
  test(`original JPG retains GPS through ${origin} tasting photo compression`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockApi(page);
    await page.goto("/");
    await openRecordTasting(page);
    const dialog = page.getByRole("dialog", { name: "Registra bevuta" });
    await dialog.getByRole("button", { name: origin === "cellar" ? /Dalla mia cantina/ : /Un altro vino/ }).click();
    if (origin === "cellar") await dialog.getByRole("button", { name: /Nebbiolo di Test/ }).click();
    else await dialog.getByLabel("Nome del vino", { exact: true }).fill("Ricordo GPS");
    const memory = dialog.getByRole("region", { name: "Foto ricordo", exact: true });
    const gallery = memory.getByLabel("Scegli foto ricordo", { exact: true });
    await gallery.setInputFiles({ name: "senza-gps.png", mimeType: "image/png", buffer: Buffer.from(await picture(page), "base64") });
    await expect(memory.getByRole("status")).toContainText("GPS non rilevato nel file ricevuto");
    // The general chooser must not inherit the image-only filter/capture mode.
    const original = memory.getByLabel("Carica file originale della foto ricordo", { exact: true });
    expect(await original.getAttribute("accept")).toBeNull();
    expect(await original.getAttribute("capture")).toBeNull();
    const chooser = page.waitForEvent("filechooser");
    await memory.getByRole("button", { name: "Carica da file", exact: true }).click();
    await (await chooser).setFiles({ name: "originale.jpg", mimeType: "image/jpeg", buffer: gpsPhoto });
    await expect(memory.getByText("Posizione della foto inclusa nel ricordo. Potrai mostrarla sulla mappa.")).toBeVisible();
    await expect(memory.getByText(/GPS non rilevato/)).toHaveCount(0);
    const preview = memory.getByRole("img", { name: "Foto ricordo della bevuta" });
    const compressed = (await preview.getAttribute("src"))!;
    const location = await page.evaluate(async value => {
      const path = "/src/domain/photoLocation.ts";
      const { photoLocation } = await import(path);
      return photoLocation(new File([await (await fetch(value)).blob()], "compressed.jpg"));
    }, compressed);
    expect(location.latitude).toBeCloseTo(43.77, 6);
    expect(location.longitude).toBeCloseTo(11.25, 6);
    expect(Buffer.from(compressed.split(",")[1], "base64").length).toBeLessThanOrEqual(200_000);
    await original.setInputFiles({ name: "fake.jpg", mimeType: "image/jpeg", buffer: Buffer.from("not a photo") });
    await expect(memory.getByRole("alert")).toBeVisible();
    await expect(preview).toHaveAttribute("src", compressed);
    await expect(memory.getByText(/Posizione della foto inclusa/)).toBeVisible();
    for (const width of [360, 390, 430, 1440]) {
      await page.setViewportSize({ width, height: width === 1440 ? 1000 : 844 });
      const container = (await memory.boundingBox())!;
      for (const button of await memory.getByRole("button").all()) {
        const bounds = (await button.boundingBox())!;
        expect(bounds.x).toBeGreaterThanOrEqual(container.x);
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(container.x + container.width);
        expect(bounds.height).toBeGreaterThanOrEqual(44);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await memory.screenshot({ path: testInfo.outputPath("original-photo-gps-390.png") });
    await page.evaluate(({ origin, fixture }) => {
      const original = window.fetch;
      window.fetch = async (input, init) => {
        if (init?.method === "POST" && String(input).endsWith(origin === "cellar" ? "/consume" : "/wishlist/tastings")) {
          (window as any).memoryTastingPayload = JSON.parse(String(init.body));
          return new Response(JSON.stringify(origin === "cellar" ? fixture : { id: "gps-memory" }), { headers: { "Content-Type": "application/json" } });
        }
        return original(input, init);
      };
    }, { origin, fixture: wine });
    await dialog.getByRole("button", { name: "Salva bevuta" }).click();
    await expect(dialog.getByText("Bevuta salvata nel Diario", { exact: true })).toBeVisible();
    expect(await page.evaluate(() => (window as any).memoryTastingPayload.memory_photo)).toBe(compressed);
  });
}

for (const origin of ["cellar", "external"] as const) {
  test(`record ${origin} tasting with a compact memory photo`, { tag: "@visual" }, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockApi(page);
    await page.goto("/");
    const bytes = Buffer.from(await picture(page), "base64");
    await openRecordTasting(page);
    const dialog = page.getByRole("dialog", { name: "Registra bevuta" });
    await dialog.getByRole("button", { name: origin === "cellar" ? /Dalla mia cantina/ : /Un altro vino/ }).click();
    if (origin === "cellar") await dialog.getByRole("button", { name: /Nebbiolo di Test/ }).click();
    else await dialog.getByLabel("Nome del vino", { exact: true }).fill("Una serata insieme");
    const memory = dialog.getByRole("region", { name: "Foto ricordo", exact: true });
    await memory.getByLabel("Scegli foto ricordo", { exact: true }).setInputFiles({ name: "ricordo.png", mimeType: "image/png", buffer: bytes });
    const preview = memory.getByRole("img", { name: "Foto ricordo della bevuta" });
    await expect(preview).toBeVisible();
    const processed = await preview.evaluate((image: HTMLImageElement) => ({
      width: image.naturalWidth, height: image.naturalHeight, src: image.src,
    }));
    expect(processed.width).toBe(1280);
    expect(processed.height).toBeLessThan(1280);
    expect(Buffer.from(processed.src.split(",")[1], "base64").length).toBeLessThanOrEqual(200_000);
    await memory.getByLabel("Scegli foto ricordo", { exact: true }).setInputFiles({ name: "bad.png", mimeType: "image/png", buffer: Buffer.from("bad") });
    await expect(memory.getByRole("alert")).toBeVisible();
    await expect(preview).toHaveAttribute("src", processed.src);
    await memory.getByRole("button", { name: "Rimuovi foto" }).click();
    await expect(preview).toHaveCount(0);
    await memory.getByLabel("Scatta foto ricordo", { exact: true }).setInputFiles({ name: "ricordo.png", mimeType: "image/png", buffer: bytes });
    await expect(preview).toBeVisible();
    for (const width of [360, 390, 430, 1440]) {
      await page.setViewportSize({ width, height: width === 1440 ? 1000 : 844 });
      await memory.scrollIntoViewIfNeeded();
      const box = (await memory.boundingBox())!;
      for (const element of [preview, ...await memory.getByRole("button").all()]) {
        const bounds = (await element.boundingBox())!;
        expect(bounds.x).toBeGreaterThanOrEqual(box.x);
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(box.x + box.width);
        // Dialog positioning can introduce floating-point fractions below one hundredth of a pixel.
        if (element !== preview) expect(Math.round(bounds.height * 100) / 100).toBeGreaterThanOrEqual(44);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await memory.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("memory-photo-viewport.png") });
    await memory.screenshot({ path: testInfo.outputPath("memory-photo-review.png") });
    if (origin === "external") await expect(memory).toHaveScreenshot("memory-photo-compact.png");
    await page.evaluate(({ origin, fixture }) => {
      const original = window.fetch;
      window.fetch = async (input, init) => {
        if (init?.method === "POST" && String(input).endsWith(origin === "cellar" ? "/consume" : "/wishlist/tastings")) {
          (window as any).memoryTastingPayload = JSON.parse(String(init.body));
          return new Response(JSON.stringify(origin === "cellar" ? { ...fixture, quantity: 3 } : { id: "memory-tasting" }), { headers: { "Content-Type": "application/json" } });
        }
        return original(input, init);
      };
    }, { origin, fixture: wine });
    await dialog.getByRole("button", { name: "Salva bevuta" }).click();
    await expect(dialog.getByText("Bevuta salvata nel Diario", { exact: true })).toBeVisible();
    const payload = await page.evaluate(() => (window as any).memoryTastingPayload);
    expect(String(payload.memory_photo)).toMatch(/^data:image\/jpeg;base64,/);
    expect(payload).not.toHaveProperty("memory_photo_processing");
  });
}

test("history displays a memory and lets the user remove it", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockApi(page);
  await page.goto("/");
  const bytes = Buffer.from(await picture(page), "base64");
  await page.route("**/api/v1/wines/tasting-photos/**", route => route.fulfill({ contentType: "image/png", body: bytes }));
  await page.evaluate(({ archive, fixture }) => {
    const original = window.fetch;
    let photoUrl = "/api/v1/wines/tasting-photos/cellar/memory";
    window.fetch = async (input, init) => {
      if (String(input).includes("/tasting-archive?")) return new Response(JSON.stringify({ ...archive, items: archive.items.map(item => ({ ...item, memory_photo_url: photoUrl })) }), { headers: { "Content-Type": "application/json" } });
      if (init?.method === "PATCH" && String(input).includes("/tastings/")) {
        (window as any).memoryTastingPayload = JSON.parse(String(init.body));
        photoUrl = "";
        return new Response(JSON.stringify({ ...fixture, tasting_history: fixture.tasting_history.map(item => ({ ...item, memory_photo_url: "" })) }), { headers: { "Content-Type": "application/json" } });
      }
      return original(input, init);
    };
  }, { archive: tastingArchive, fixture: wine });
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await page.getByRole("button", { name: "Diario", exact: true }).click();
  const entry = page.locator(".tasting-archive-entry").first();
  await entry.locator("summary").first().click();
  await expect(entry.getByRole("img", { name: "Foto ricordo della bevuta" })).toBeVisible();
  await entry.screenshot({ path: testInfo.outputPath("history-photo-review.png") });
  await expect(entry.getByText("Degustazione di test.", { exact: true })).toHaveCount(1);
  const openPhoto = entry.getByRole("button", { name: "Apri foto ricordo" });
  await openPhoto.click();
  const viewer = page.getByRole("dialog", { name: "Foto ricordo", exact: true });
  await expect(viewer.getByRole("heading", { name: "Nebbiolo di Test" })).toBeVisible();
  await expect(viewer.getByRole("img")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await expect(openPhoto).toBeFocused();
  await entry.getByRole("button", { name: "Modifica", exact: true }).click();
  await expect(entry.getByRole("img", { name: "Foto ricordo della bevuta" })).toBeVisible();
  await entry.getByRole("button", { name: "Rimuovi foto" }).click();
  await entry.getByRole("button", { name: "Salva modifiche", exact: true }).click();
  await expect(entry.getByRole("img", { name: "Foto ricordo della bevuta" })).toHaveCount(0);
  const payload = await page.evaluate(() => (window as any).memoryTastingPayload);
  expect(payload.memory_photo).toBe("");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("history-memory-review.png") });
});

for (const theme of ["light", "private-cellar"] as const) {
  test(`memory presentation preserves portraits and landscapes in ${theme}`, { tag: "@visual" }, async ({ page }, testInfo) => {
    await page.route("**/memory-presentation", route => route.fulfill({
      contentType: "text/html",
      body: `<html data-theme="${theme}"><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><main style="max-width:720px;margin:0 auto;padding:20px"><div id="root"></div></main><script type="module">
        import RefreshRuntime from '/@react-refresh';
        RefreshRuntime.injectIntoGlobalHook(window);
        window.$RefreshReg$ = () => {};
        window.$RefreshSig$ = () => (type) => type;
        window.__vite_plugin_react_preamble_installed__ = true;
        const {default: React} = await import('/node_modules/.vite/deps/react.js');
        const {default: ReactDOM} = await import('/node_modules/.vite/deps/react-dom_client.js');
        const {TastingMemoryPhoto} = await import('/src/components/TastingMemoryPhoto.tsx');
        await import('/src/styles.css');
        const portrait = document.createElement('canvas'); portrait.width=600; portrait.height=900;
        const context = portrait.getContext('2d'); context.fillStyle='#567565'; context.fillRect(0,0,600,900);
        context.fillStyle='#ead9aa'; context.fillRect(60,90,480,720);
        ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(React.Fragment, null,
          React.createElement(TastingMemoryPhoto, {locale:'it', wineName:'Una serata in terrazza', consumedAt:'2026-10-02', note:'Il primo brindisi, la luce sulle colline. Un momento da ritrovare.', url:'/images/home-white-wine-terrace-v1.jpg'}),
          React.createElement(TastingMemoryPhoto, {locale:'it', wineName:'Un ricordo in verticale', consumedAt:'2026-10-02', url:portrait.toDataURL()})
        ));
      </script></body></html>`,
    }));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/memory-presentation");
    const stories = page.locator(".tasting-memory-story");
    await expect(stories).toHaveCount(2);
    for (const width of [360, 390, 430, 1440]) {
      await page.setViewportSize({ width, height: width === 1440 ? 1000 : 844 });
      for (const story of await stories.all()) {
        const image = story.getByRole("img");
        await expect(image).toBeVisible();
        const intrinsic = await image.evaluate((image: HTMLImageElement) => ({ width: image.naturalWidth, height: image.naturalHeight }));
        const box = (await image.boundingBox())!;
        expect(box.width / box.height).toBeCloseTo(intrinsic.width / intrinsic.height, 2);
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(width);
        const caption = (await story.locator("figcaption").boundingBox())!;
        expect(caption.y).toBeGreaterThan(box.y + box.height);
      }
      const opener = stories.last().getByRole("button", { name: "Apri foto ricordo" });
      await opener.click();
      const viewer = page.getByRole("dialog", { name: "Foto ricordo", exact: true });
      const close = viewer.getByRole("button", { name: "Chiudi" });
      const img = (await viewer.getByRole("img").boundingBox())!;
      const closeBox = (await close.boundingBox())!;
      expect(closeBox.y + closeBox.height).toBeLessThanOrEqual(img.y);
      expect(img.x).toBeGreaterThanOrEqual(0);
      expect(img.x + img.width).toBeLessThanOrEqual(width);
      await close.click();
      await expect(opener).toBeFocused();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    }
    await stories.first().screenshot({ path: testInfo.outputPath(`memory-presentation-${theme}-desktop.png`) });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: testInfo.outputPath(`memory-presentation-${theme}-390.png`), fullPage: true });
    await expect(stories.first()).toHaveScreenshot(`memory-story-${theme}-compact.png`);
    await stories.first().getByRole("button", { name: "Apri foto ricordo" }).click();
    await page.screenshot({ path: testInfo.outputPath(`memory-viewer-${theme}-390.png`) });
  });
}

test("wine detail integrates the memory and restores its modal after viewing", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const memoryWine = { ...wine, tasting_history: [{ ...tastingArchive.items[0], id: "tasting-e2e-1", enjoyment: "positive" as const, memory_photo_url: "/images/home-white-wine-terrace-v1.jpg" }] };
  await mockApi(page, [], false, memberships, [memoryWine], session);
  await page.goto("/");
  await page.getByRole("button", { name: /^Cantina/ }).first().click();
  await page.locator('[data-wine-row-id="wine-e2e-1"] article').click();
  const detail = page.locator(".wine-detail:visible").first();
  await detail.locator("summary").filter({ hasText: "Note e storia" }).click();
  const story = detail.locator(".tasting-memory-story").first();
  await expect(story).toBeVisible();
  await story.scrollIntoViewIfNeeded();
  await story.screenshot({ path: testInfo.outputPath("wine-detail-memory-390.png") });
  const previousOverflow = await page.evaluate(() => document.body.style.overflow);
  const opener = story.getByRole("button", { name: "Apri foto ricordo" });
  await opener.click();
  const viewer = page.getByRole("dialog", { name: "Foto ricordo", exact: true });
  await expect(viewer).toBeVisible();
  await expect(viewer.getByRole("heading", { name: "Nebbiolo di Test", exact: true })).toBeVisible();
  await viewer.getByRole("button", { name: "Chiudi", exact: true }).click();
  await expect(opener).toBeFocused();
  await expect(detail).toBeVisible();
  expect(await page.evaluate(() => document.body.style.overflow)).toBe(previousOverflow);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});
