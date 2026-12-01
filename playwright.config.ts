import { defineConfig } from "@playwright/test";

/**
 * End-to-end: the built app, a stand-in gateway and a real browser peer as the "voice".
 * Needs `npm run build` first. On Linux run it under a display: `xvfb-run -a npm run test:e2e`.
 */
export default defineConfig({
  testDir: "tests/e2e",
  testMatch: "**/*.spec.ts",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  workers: 1,
  fullyParallel: false,
  reporter: [["list"]],
  use: { trace: "off" },
});
