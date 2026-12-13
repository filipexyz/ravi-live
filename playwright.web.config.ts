import { defineConfig } from "@playwright/test";

/**
 * The windows as a browser lays them out: the web demo's scenes in a real Chromium, for what
 * only a layout engine can answer (does it fit, did it move, where is the keyboard). No app, no
 * server, no display needed: `bun run test:web`.
 */
export default defineConfig({
  testDir: "tests/web",
  testMatch: "**/*.spec.ts",
  timeout: 30_000,
  expect: { timeout: 5_000 },
  workers: 1,
  fullyParallel: false,
  reporter: [["list"]],
  use: { trace: "off", viewport: { width: 900, height: 820 } },
});
