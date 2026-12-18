import { test, expect } from "@playwright/test";
import { answerAppDialog } from "./fixtures/app";

function completedBatch(processed: number, resolved: number, skipped = 0, ai_generated = 0) {
  return { id: "sensory-batch-test", scope: "cellar", status: "completed", issue: "", total: processed, processed, resolved, skipped, ai_generated, failed: 0 };
}

test("Background generation reconnects after a gateway timeout and page refresh without restarting AI", async ({ page }, testInfo) => {
  await page.route("**/sensory-background-test", route => route.fulfill({ contentType: "text/html", body: `
    <html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module">
    import RefreshRuntime from '/@react-refresh'; RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => (type) => type;
    window.__vite_plugin_react_preamble_installed__ = true;
    const {default: React} = await import('/node_modules/.vite/deps/react.js');
    const {default: ReactDOM} = await import('/node_modules/.vite/deps/react-dom_client.js');
    const {default: Panel} = await import('/src/components/AdminSensoryProfilesPanel.tsx');
    await import('/src/styles.css');
    ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(Panel, {locale:'it'}));
    </script></body></html>` }));
  let starts = 0;
  let gatewayFailure = false;
  let finished = false;
  const running = { ...completedBatch(1, 1), scope: "catalog", total: 3, status: "running" };
  await page.route("**/api/v1/taste-profile/admin/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/summary")) return route.fulfill({ json: { wines_with_profile: 1, wines_without_profile: 2 } });
    if (path.endsWith("/batch-preview")) return route.fulfill({ json: { missing: 2, deterministic: 1, requires_ai: 1, wines: [{ name: "Barolo", producer: "Conterno", vintage: "2016", deterministic: true }, { name: "Etna Rosso", producer: "", vintage: "", deterministic: false }] } });
    if (path.endsWith("/batches")) { starts++; return route.fulfill({ status: 202, json: { ...running, id: `run-${starts}`, status: "queued", processed: 0 } }); }
    if (path.includes("/batches/")) {
      if (gatewayFailure) { gatewayFailure = false; return route.fulfill({ status: 504, json: { detail: "Gateway Time-out" } }); }
      if (starts > 1) return route.fulfill({ json: { ...running, id: `run-${starts}`, status: "failed", issue: "interrupted" } });
      return route.fulfill({ json: finished ? { ...completedBatch(3, 1), scope: "catalog", id: "run-1", failed: 1 } : { ...running, id: "run-1" } });
    }
    return route.fulfill({ json: [] });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/sensory-background-test");
  await page.getByLabel("Su quali vini vuoi lavorare?").selectOption("catalog");
  const preview = page.getByRole("button", { name: "Mostra anteprima", exact: true });
  const generate = page.getByRole("button", { name: "Genera mancanti con AI", exact: true });
  await preview.click();
  const previewResult = page.getByRole("status").filter({ hasText: "Esito dell’anteprima" });
  await expect(previewResult.getByRole("group").filter({ hasText: "Generabili ora (1)" })).toContainText("Barolo · Conterno · 2016");
  await expect(previewResult).toContainText("Richiedono AI (1)");
  await generate.click();
  const progress = page.getByRole("status").filter({ hasText: "Generazione in corso" });
  await expect(progress).toContainText("1 / 3 vini esaminati");
  gatewayFailure = true;
  await page.reload();
  await expect(progress).toContainText("Connessione interrotta");
  await expect(page.getByRole("button", { name: "Generazione in corso…", exact: true })).toBeDisabled();
  await expect(progress).toContainText("1 / 3 vini esaminati", { timeout: 10000 });
  await expect(page.getByLabel("Su quali vini vuoi lavorare?")).toHaveValue("catalog");
  expect(starts).toBe(1);
  for (const width of [360, 390, 430, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await progress.scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    const box = (await progress.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    if (width === 390 || width === 1440) await page.screenshot({ path: testInfo.outputPath(`sensory-background-${width}.png`), fullPage: true });
  }
  finished = true;
  const completed = page.getByRole("status").filter({ hasText: "Generazione completata" });
  await expect(completed).toContainText("1 con errore");
  await expect(completed).toContainText("1 senza dati sufficienti");
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("sensory-batch-id"))).toBeNull();
  await preview.click();
  await generate.click();
  await expect(page.getByRole("alert")).toContainText("I profili già creati sono salvati");
  await expect(page.getByRole("status").filter({ hasText: "Generazione interrotta" })).toBeVisible();
  await expect(preview).toBeEnabled();
  expect(starts).toBe(2);
});

for (const locale of ["it", "en"] as const) {
  test(`Empty AI sensory results leave missing profiles actionable without blocking the batch (${locale})`, async ({ page }, testInfo) => {
    const it = locale === "it";
    await page.route("**/sensory-empty-test", route => route.fulfill({ contentType: "text/html", body: `
      <html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module">
      import RefreshRuntime from '/@react-refresh'; RefreshRuntime.injectIntoGlobalHook(window);
      window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => (type) => type;
      window.__vite_plugin_react_preamble_installed__ = true;
      const {default: React} = await import('/node_modules/.vite/deps/react.js');
      const {default: ReactDOM} = await import('/node_modules/.vite/deps/react-dom_client.js');
      const {default: Panel} = await import('/src/components/AdminSensoryProfilesPanel.tsx');
      await import('/src/styles.css');
      ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(Panel, {locale:'${locale}'}));
      </script></body></html>` }));
    let batches = 0;
    let batch = completedBatch(0, 0);
    await page.route("**/api/v1/taste-profile/admin/**", route => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith("/summary")) return route.fulfill({ json: { wines_with_profile: 1, wines_without_profile: 1 } });
      if (path.endsWith("/batch-preview")) return route.fulfill({ json: { missing: 2, deterministic: 0, requires_ai: 2 } });
      if (path.endsWith("/batches")) { batch = completedBatch(2, ++batches === 1 ? 1 : 0, 0, batches === 1 ? 1 : 0); return route.fulfill({ status: 202, json: batch }); }
      if (path.includes("/batches/")) return route.fulfill({ json: batch });
      if (path.endsWith("/regenerate")) return route.fulfill({ status: 422, json: { detail: "No sensory profile can be inferred" } });
      if (path.endsWith("/profiles")) return route.fulfill({ json: [{ identity_id: "unknown", name: "La Luna dei Tempi", producer: "Massucco", vintage: "2019", source: "missing", confidence: 0, validated: false, dimensions: {}, generation_status: "pending" }] });
      return route.fulfill({ json: [] });
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/sensory-empty-test");
    const preview = page.getByRole("button", { name: it ? "Mostra anteprima" : "Show preview", exact: true });
    const generate = page.getByRole("button", { name: it ? "Genera mancanti con AI" : "Generate missing with AI", exact: true });
    await preview.click();
    await generate.click();
    const feedback = page.getByRole("status").filter({ hasText: it ? "Generazione completata" : "Generation completed" });
    await expect(feedback).toContainText(it ? "1 senza dati sufficienti" : "1 with insufficient data");
    await expect(feedback).toContainText(it ? "I profili generati sono stati salvati." : "Generated profiles have been saved.");
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(preview).toBeEnabled();
    for (const width of [360, 390, 430, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      await feedback.scrollIntoViewIfNeeded();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
      if (width === 390 || width === 1440) await page.screenshot({ path: testInfo.outputPath(`sensory-empty-${locale}-${width}.png`), fullPage: true });
    }
    await preview.click();
    await generate.click();
    await expect(feedback).toContainText(it ? "2 senza dati sufficienti" : "2 with insufficient data");
    await expect(page.getByRole("alert")).toHaveCount(0);
    await page.getByLabel(it ? "Mostra strumenti avanzati" : "Show advanced tools", { exact: true }).check();
    await page.getByText(it ? "Profili vino (1)" : "Wine profiles (1)", { exact: true }).click();
    await page.getByRole("button", { name: it ? "Genera profilo con AI" : "Generate profile with AI", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: it ? "Dati insufficienti per stimare questo profilo." : "Insufficient data to estimate this profile." })).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(preview).toBeEnabled();
  });
}

test("Simple workflow previews the shared catalog before batch generation", async ({ page }, testInfo) => {
  await page.route("**/sensory-simple-test", route => route.fulfill({ contentType: "text/html", body: `
    <html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module">
    import RefreshRuntime from '/@react-refresh';
    RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$ = () => {};
    window.$RefreshSig$ = () => (type) => type;
    window.__vite_plugin_react_preamble_installed__ = true;
    const {default: React} = await import('/node_modules/.vite/deps/react.js');
    const {default: ReactDOM} = await import('/node_modules/.vite/deps/react-dom_client.js');
    const {default: Panel} = await import('/src/components/AdminSensoryProfilesPanel.tsx');
    await import('/src/styles.css');
    ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(Panel, {locale:'it'}));
    </script></body></html>` }));
  let generated = false;
  let previewCalls = 0;
  let generationCalls = 0;
  await page.route("**/api/v1/taste-profile/admin/**", route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const scope = url.searchParams.get("scope");
    if (path.endsWith("/summary") || path.endsWith("/profiles") || path.endsWith("/batch-preview")) {
      expect(["cellar", "references", "catalog"]).toContain(scope);
    }
    if (path.endsWith("/batch-preview")) {
      previewCalls++;
      if (previewCalls === 1) return route.fulfill({ status: 503, json: { detail: "Anteprima non disponibile" } });
      return route.fulfill({ json: { missing: generated && scope === "cellar" ? 0 : 8, deterministic: generated && scope === "cellar" ? 0 : 8, requires_ai: 0 } });
    }
    if (path.endsWith("/batches")) {
      expect(route.request().postDataJSON()).toEqual({ limit: 50, allow_ai: true, scope: "cellar" });
      generationCalls++;
      generated = true;
      return route.fulfill({ status: 202, json: completedBatch(8, 8, 1) });
    }
    if (path.includes("/batches/")) return route.fulfill({ json: completedBatch(8, 8, 1) });
    expect(route.request().method()).toBe("GET");
    expect(path).not.toContain("references");
    return route.fulfill({ json: path.endsWith("/summary") ? { wines_with_profile: generated ? 9 : 1, wines_without_profile: generated ? 0 : 8 } : path.endsWith("/profiles") ? [{ identity_id: "test", name: "Testamatta", producer: "Bibi Graetz", vintage: "2018", source: "hybrid", confidence: .72, validated: true, dimensions: { body: .64 } }] : [] });
  });
  await page.goto("/sensory-simple-test");
  const scopeSelect = page.getByLabel("Su quali vini vuoi lavorare?");
  await expect(scopeSelect).toHaveValue("cellar");
  const generate = page.getByRole("button", { name: "Genera mancanti con AI", exact: true });
  await expect(generate).toBeDisabled();
  await expect(page.getByText(/I riferimenti non presenti in questa cantina sono esclusi/)).toBeVisible();
  await expect(page.getByText(/consumare crediti/)).toBeVisible();
  await expect(page.getByText("Baseline sensoriali", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Esamina riscontri", exact: true })).toHaveCount(0);
  for (const width of [360, 390, 430, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    const batch = page.getByRole("region", { name: "1. Controlla i mancanti" });
    const heading = (await batch.getByRole("heading").boundingBox())!;
    const preview = (await batch.getByRole("button", { name: "Mostra anteprima" }).boundingBox())!;
    const action = (await generate.boundingBox())!;
    const overlaps = (a: typeof action, b: typeof action) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
    expect(overlaps(heading, preview)).toBe(false);
    expect(overlaps(preview, action)).toBe(false);
    expect(action.height).toBeGreaterThanOrEqual(44);
    if (width === 390 || width === 1280) await page.screenshot({ path: testInfo.outputPath(`simple-${width}.png`), fullPage: true });
  }
  await page.getByRole("button", { name: "Mostra anteprima" }).click();
  await expect(page.getByRole("alert")).toHaveText("Anteprima non disponibile");
  await expect(generate).toBeDisabled();
  await page.getByRole("button", { name: "Mostra anteprima" }).click();
  await expect(generate).toBeEnabled();
  expect(generationCalls).toBe(0);
  await generate.click();
  await expect(page.getByText("Generazione completata", { exact: true })).toBeVisible();
  await expect(generate).toBeDisabled();
  expect(generationCalls).toBe(1);
  await page.getByRole("button", { name: "Mostra anteprima" }).click();
  await expect(page.getByText("Non ci sono profili mancanti da generare.", { exact: true })).toBeVisible();
  await expect(generate).toBeDisabled();
  await scopeSelect.selectOption("references");
  await expect(page.getByText(/solo le identità con un dossier importato/)).toBeVisible();
  await expect(page.getByText("Generazione completata", { exact: true })).not.toBeVisible();
  await expect(generate).toBeDisabled();
  await page.getByRole("button", { name: "Mostra anteprima" }).click();
  await expect(generate).toBeEnabled();
  await scopeSelect.selectOption("catalog");
  await expect(page.getByText(/inclusi i riferimenti importati e i vini di altre cantine/)).toBeVisible();
  await expect(generate).toBeDisabled();
  expect(generationCalls).toBe(1);
});

test("Optional Astra refinement opens evidence and protects validated profiles", async ({ page }, testInfo) => {
  await page.route("**/sensory-refinement-test", route => route.fulfill({ contentType: "text/html", body: `
    <html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module">
    import RefreshRuntime from '/@react-refresh';
    RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$ = () => {};
    window.$RefreshSig$ = () => (type) => type;
    window.__vite_plugin_react_preamble_installed__ = true;
    const {default: React} = await import('/node_modules/.vite/deps/react.js');
    const {default: ReactDOM} = await import('/node_modules/.vite/deps/react-dom_client.js');
    const {default: Panel} = await import('/src/components/AdminSensoryProfilesPanel.tsx');
    await import('/src/styles.css');
    ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(Panel, {locale:'it'}));
    </script></body></html>` }));
  let researched = false;
  let starts = 0;
  let polls = 0;
  let saved = false;
  const original = { identity_id: "test", name: "Testamatta", producer: "Bibi Graetz", vintage: "2018", source: "hybrid", confidence: .72, validated: true, dimensions: { body: .64, fruit: .67 }, generation_status: "available" };
  const refined = { ...original, validated: false, is_proposal: true, baseline_revision: "a".repeat(64), baseline_dimensions: original.dimensions, dimensions: { body: .68, fruit: .67 }, model: "gpt-6-astra", estimated_cost_usd: ".12", provenance: { body: { value: .68, lower: .55, upper: .8, calculation_method: "contextual_research_v1", rationale: "Stima contestuale del peso al palato, con incertezza esplicita.", evidence: [{ excerpt: "Full-bodied with bright acidity", source_url: "https://producer.example/testamatta-2018", publisher: "Produttore" }] } } };
  await page.route("**/api/v1/taste-profile/admin/**", route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    expect(path).not.toContain("research-runs");
    if (path.endsWith("/refinements")) {
      researched = true;
      starts++;
      return route.fulfill({ status: 202, json: { id: `job-${starts}`, ...original, status: "queued", issue: "", proposal: null } });
    }
    if (path.includes("/admin/refinements/")) {
      polls++;
      if (polls === 2) return route.fulfill({ status: 504, body: "Gateway Time-out" });
      return route.fulfill({ json: { id: `job-${starts}`, ...original, status: polls === 1 ? "running" : "completed", issue: "", proposal: polls === 1 ? null : refined } });
    }
    if (route.request().method() === "PUT") {
      saved = route.request().postDataJSON().validated === true;
      expect(route.request().postDataJSON().expected_baseline_revision).toBe(refined.baseline_revision);
      return route.fulfill({ json: refined });
    }
    const matching = [saved ? refined : original, { ...original, source: "manual", identity_id: "protected", name: "Profilo validato", validated: true }];
    const profiles = url.searchParams.get("search") === "Testamatta" ? matching
      : url.searchParams.get("offset") === "30" ? [{ ...original, identity_id: "last", name: "Vino oltre i primi trenta" }]
      : [...matching, ...Array.from({ length: 29 }, (_, i) => ({ ...original, identity_id: `wine-${i}`, name: `Vino ${i}` }))];
    return route.fulfill({ json: path.endsWith("/summary") ? { wines_with_profile: 31, research_enabled: true } : path.endsWith("/profiles") ? profiles : [] });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/sensory-refinement-test");
  await page.getByLabel("Mostra strumenti avanzati").check();
  await page.getByText("Profili vino (30)", { exact: true }).click();
  await page.getByRole("button", { name: "Successivi", exact: true }).click();
  await expect(page.getByText(/Vino oltre i primi trenta/)).toBeVisible();
  await expect(page.getByText("Pagina 2", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Successivi", exact: true })).toBeDisabled();
  await page.getByLabel("Cerca vino, produttore o annata").fill("Testamatta");
  await page.getByLabel("Cerca vino, produttore o annata").press("Enter");
  await expect(page.getByText("Pagina 1", { exact: true })).toBeVisible();
  await expect(page.getByText("Profili vino (2)", { exact: true })).toBeVisible();
  const buttons = page.getByRole("button", { name: "Approfondisci con Astra", exact: true });
  await expect(buttons.nth(1)).toBeEnabled();
  await expect(page.getByRole("button", { name: "Genera profilo con AI", exact: true }).first()).toBeDisabled();
  await buttons.first().click();
  await expect(page.getByRole("status").filter({ hasText: "Analisi Astra in corso" })).toBeVisible();
  await page.getByRole("status").filter({ hasText: "Analisi Astra in corso" }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("astra-running-mobile.png") });
  await page.reload();
  await page.getByLabel("Mostra strumenti avanzati").check();
  await expect(page.getByRole("status").filter({ hasText: "Connessione interrotta" })).toBeVisible();
  await expect(page.getByText(/Proposta di analisi: il profilo attuale resta invariato/)).toBeVisible({ timeout: 15000 });
  expect(starts).toBe(1);
  await page.getByText("Profili vino (30)", { exact: true }).click();
  await page.getByLabel("Cerca vino, produttore o annata").fill("Testamatta");
  await page.getByLabel("Cerca vino, produttore o annata").press("Enter");
  await expect(page.getByRole("status").filter({ hasText: "gpt-6-astra" })).toBeVisible();
  await expect(page.getByText(/Proposta di analisi: il profilo attuale resta invariato/)).toBeVisible();
  await page.getByRole("button", { name: "Scarta proposta", exact: true }).click();
  expect(saved).toBeFalsy();
  await buttons.first().click();
  await page.getByText(/Corpo · Stima da ricerca/).click();
  await expect(page.getByText("Intervallo interpretativo, non una misura di accuratezza.")).toBeVisible();
  await expect(page.getByRole("link", { name: /Produttore/ })).toHaveAttribute("href", "https://producer.example/testamatta-2018");
  for (const width of [360, 390, 430, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBeTruthy();
    for (const button of await buttons.all()) {
      const box = (await button.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
    }
    if (width === 390) {
      await page.getByText("Intervallo interpretativo, non una misura di accuratezza.").scrollIntoViewIfNeeded();
      await page.screenshot({ path: testInfo.outputPath("astra-editor-mobile.png") });
      await page.screenshot({ path: testInfo.outputPath("astra-profile-mobile.png"), fullPage: true });
    }
  }
  await page.getByLabel("Validato", { exact: true }).check();
  await page.getByRole("button", { name: "Applica proposta", exact: true }).click();
  expect(saved).toBeTruthy();
});

test("AI actions send opt-in and show single-wine errors", async ({ page }, testInfo) => {
  await page.route("**/sensory-test", route => route.fulfill({
    contentType: "text/html",
    body: `<html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module">
      import RefreshRuntime from '/@react-refresh';
      RefreshRuntime.injectIntoGlobalHook(window);
      window.$RefreshReg$ = () => {};
      window.$RefreshSig$ = () => (type) => type;
      window.__vite_plugin_react_preamble_installed__ = true;
      const {default: React} = await import('/node_modules/.vite/deps/react.js');
      const {default: ReactDOM} = await import('/node_modules/.vite/deps/react-dom_client.js');
      const {default: Panel} = await import('/src/components/AdminSensoryProfilesPanel.tsx');
      await import('/src/styles.css');
      ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(Panel, {locale:'it'}));
    </script></body></html>`,
  }));
  let single = false;
  let batch = false;
  let approved = false;
  await page.route("**/api/v1/taste-profile/admin/**", async route => {
    const url = new URL(route.request().url());
    let body: unknown = [];
    if (url.pathname.endsWith("/summary")) body = { wines_with_profile: 0, wines_without_profile: 1 };
    else if (url.pathname.endsWith("/batch-preview")) body = { missing: 1, deterministic: 0, requires_ai: 1 };
    else if (url.pathname.endsWith("/regenerate")) {
      single = url.searchParams.get("allow_ai") === "true";
      await route.fulfill({ status: 503, json: { detail: "AI temporaneamente non disponibile" } });
      return;
    } else if (url.pathname.endsWith("/approve-pending")) {
      approved = true;
      body = { approved: 1 };
    } else if (url.pathname.endsWith("/batches")) {
      batch = route.request().postDataJSON().allow_ai === true;
      body = completedBatch(1, 1, 0, 1);
    } else if (url.pathname.includes("/batches/")) {
      body = completedBatch(1, 1, 0, 1);
    } else if (url.pathname.endsWith("/profiles")) body = [{ identity_id: "test", name: "Amarone Classico", producer: "Villa Verona", vintage: "2019", source: "missing", confidence: 0, validated: false, dimensions: {}, generation_status: "pending" }];
    await route.fulfill({ json: body });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/sensory-test");
  await expect(page.getByRole("button", { name: "Approva tutti da validare" })).toHaveCount(0);
  await page.getByLabel("Mostra strumenti avanzati").check();
  await page.getByText("Approvazione dell’intero catalogo", { exact: true }).click();
  await expect(page.getByRole("button", { name: "Approfondisci con Astra" })).toHaveCount(0);
  await expect(page.getByText(/Le nuove ricerche sensoriali a pagamento sono sospese/)).toBeVisible();
  await page.getByRole("button", { name: "Approva tutti da validare" }).click();
  await answerAppDialog(page);
  await expect(page.getByText("Approvazione completata", { exact: true })).toBeVisible();
  expect(approved).toBe(true);
  await page.getByText("Profili vino (1)", { exact: true }).click();
  await page.getByRole("button", { name: "Genera profilo con AI", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("AI temporaneamente non disponibile");
  expect(single).toBe(true);
  await expect(page.getByRole("button", { name: "Genera mancanti con AI" })).toBeDisabled();
  await page.getByRole("button", { name: "Mostra anteprima" }).click();
  await page.getByRole("button", { name: "Genera mancanti con AI" }).click();
  await expect(page.getByText("Generazione completata", { exact: true })).toBeVisible();
  expect(batch).toBe(true);
  for (const width of [360, 390, 430, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    if (width === 390) { await page.evaluate(() => window.scrollTo(0, 0)); await page.screenshot({ path: testInfo.outputPath("sensory-suspended-mobile.png") }); }
  }
});
