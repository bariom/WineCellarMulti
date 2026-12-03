import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.PLAYWRIGHT_PORT || 5173);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PLAYWRIGHT_PORT must be an integer between 1 and 65535.");
}
const external = process.env.PLAYWRIGHT_BASE_URL;
const baseURL = external || `http://127.0.0.1:${port}`;
// The app suites run on a production build: nothing is compiled on demand, so pages load
// in a stable time and more browsers can run side by side.
const previewPort = Number(process.env.PLAYWRIGHT_PREVIEW_PORT || port + 1);
const previewURL = external || `http://127.0.0.1:${previewPort}`;
// Measured on the development laptop: 4 browsers cut a heavy spec by a third on the
// production build; 6 overloaded it into timeouts. CI shards run on small machines.
const workers = Number(process.env.PLAYWRIGHT_WORKERS || (process.env.CI ? 2 : 4));

// Specs that mount single components by importing the sources (/src/…, Vite's own
// modules): they need the development server.
const componentSpecs = [
  "ai-generation", "buying-advice", "cookie-consent", "moments", "personal-dashboard", "sensory-agent",
  "sensory-profiles", "sensory-references", "sensory-workflow", "taste-origins",
  "taste-profile-layout", "taste-profile", "tasting-memory-photo", "valuation-market",
  "voice-pronunciation", "wine-shelf-progress", "wine-shelf-scanner", "wishlist-live-taste-scanner",
  "wishlist-strategy",
].map((name) => new RegExp(String.raw`[\\/]${name}\.spec\.ts$`));

export default defineConfig({
  testDir: "./e2e",
  globalSetup: "./e2e/global-setup.ts",
  timeout: 60_000,
  // The first load of a page compiles the app on demand: under two workers it can
  // take more than the default 5 s, which made checks on it fail at random.
  expect: { timeout: 10_000 },
  fullyParallel: true,
  // Bound browser concurrency on local machines as well as CI; override with --workers
  // or PLAYWRIGHT_WORKERS.
  workers,
  forbidOnly: Boolean(process.env.CI),
  // Locally one retry too: four browsers side by side make a few waits flaky at random.
  // A test that passes on retry is reported as flaky, so the instability stays visible.
  retries: process.env.CI ? 2 : 1,
  // Locally also a progress file to follow a run: e2e-progress.log.
  reporter: process.env.CI ? "github" : [["list"], ["./e2e/progress-reporter.ts"]],
  outputDir: "./test-results",
  // Baselines keep the name they had with a single "chromium" project.
  snapshotPathTemplate: "{testDir}/{testFilePath}-snapshots/{arg}-chromium{-snapshotSuffix}{ext}",
  use: {
    browserName: "chromium",
    trace: "retain-on-failure",
    video: "off",
    screenshot: "only-on-failure",
    colorScheme: "light",
    reducedMotion: "reduce",
    // Playwright 1.62 does not apply the top-level reducedMotion to new pages
    // (matchMedia still reports no preference); contextOptions does.
    contextOptions: { reducedMotion: "reduce" },
  },
  webServer: external ? undefined : [
    {
      command: `npm run dev -- --host 127.0.0.1 --port ${port} --strictPort`,
      cwd: ".",
      url: baseURL,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
    {
      // Always a fresh build: a preview left running would test yesterday's code.
      command: `npx vite build && npx vite preview --host 127.0.0.1 --port ${previewPort} --strictPort`,
      cwd: ".",
      url: previewURL,
      reuseExistingServer: false,
      timeout: 300_000,
    },
  ],
  projects: [
    {
      name: "app",
      testIgnore: componentSpecs,
      // The production build registers the offline service worker; it would answer
      // requests the tests mock.
      use: { ...devices["Desktop Chrome"], baseURL: previewURL, serviceWorkers: "block" },
    },
    {
      name: "components",
      testMatch: componentSpecs,
      // A component page loads its modules from the development server on first use:
      // beside other tests, that first load can outlast the usual wait.
      expect: { timeout: 20_000 },
      use: { ...devices["Desktop Chrome"], baseURL },
    },
  ],
});
