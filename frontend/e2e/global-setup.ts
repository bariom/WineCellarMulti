import { readdirSync } from "node:fs";
import { join, sep } from "node:path";
import { chromium, type FullConfig } from "@playwright/test";

/**
 * The component specs load React from Vite's pre-bundled dependencies
 * (/node_modules/.vite/deps/…), which the development server only prepares once the app
 * is opened. The app specs run on the production build, so nobody opens the app there:
 * open it once, then wait until the dependency hash stops changing, or the component
 * pages load before their dependencies exist (a blank page).
 */
export default async function globalSetup(config: FullConfig) {
  const components = config.projects.find((project) => project.name === "components");
  const baseURL = components?.use.baseURL;
  if (!baseURL) return;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(baseURL, { waitUntil: "load", timeout: 120_000 });
    await page.waitForLoadState("networkidle", { timeout: 120_000 }).catch(() => undefined);
    const hash = async () => {
      const response = await page.request.get(new URL("/node_modules/.vite/deps/_metadata.json", baseURL).href);
      return response.ok() ? ((await response.json()) as { browserHash?: string }).browserHash || "" : "";
    };
    let previous = "";
    let settled = false;
    for (let attempt = 0; attempt < 60 && !settled; attempt += 1) {
      const current = await hash();
      settled = Boolean(current) && current === previous;
      previous = current;
      if (!settled) await page.waitForTimeout(1_000);
    }
    if (!settled) throw new Error("Vite never settled its pre-bundled dependencies for the component specs.");
    // Vite transforms each source on its first request. A component page imports large
    // modules (styles.css, the app's views) straight from /src: with several of them
    // starting at once on a cold server, the first ones outlast their waits. Transform
    // every source once now, a few at a time.
    const sources = readdirSync(join(config.rootDir, "..", "src"), { recursive: true, encoding: "utf8" })
      .filter((file) => /\.(tsx?|css)$/.test(file) && !/\.d\.ts$/.test(file))
      .map((file) => new URL(`/src/${file.split(sep).join("/")}`, baseURL).href);
    for (let start = 0; start < sources.length; start += 8) {
      await Promise.all(sources.slice(start, start + 8).map((url) => page.request.get(url).catch(() => undefined)));
    }
  } finally {
    await browser.close();
  }
}
