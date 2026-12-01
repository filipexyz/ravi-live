// Screenshots of the web demo, one per scene and theme, for looking at the design without a Mac.
//
//   node tools/shots.mjs                          every scene of the panel, dark and light
//   node tools/shots.mjs --page settings          every state of the settings window
//   node tools/shots.mjs --scenes working,approval --themes dark --lang en --anchor bottom
//   node tools/shots.mjs --full                   the whole page as well as the panel alone
//   node tools/shots.mjs --page showcase --full   the page that shows the app, top to bottom, scene by scene
//   node tools/shots.mjs --page showcase --full --width 390 --height 844     the same on a phone
//
// It serves src/demo with Vite and drives it with the Chromium that Playwright installed. Pictures
// land in shots/<page>/<theme>-<scene>.png. The demo page lists its own scenes in `window.__scenes`.
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";
import { createServer } from "vite";

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 && args[at + 1] && !args[at + 1].startsWith("--") ? args[at + 1] : fallback;
};
const has = (name) => args.includes(`--${name}`);

const page = flag("page", "index");
const themes = flag("themes", "dark,light").split(",");
const lang = flag("lang", "pt-BR");
const anchor = flag("anchor", "top");
const scale = Number(flag("scale", "2"));
const extra = flag("query", "");
const out = resolve(flag("out", `shots/${page}`));
const viewport = { width: Number(flag("width", "1440")), height: Number(flag("height", "900")) };
mkdirSync(out, { recursive: true });

const server = await createServer({
  configFile: resolve("vite.web.config.ts"),
  logLevel: "error",
  server: { port: 0 },
});
await server.listen();
const address = server.httpServer.address();
const origin = `http://localhost:${typeof address === "object" && address ? address.port : 5199}`;
const browser = await chromium.launch();
const problems = [];
try {
  const context = await browser.newContext({ viewport, deviceScaleFactor: scale, reducedMotion: "no-preference" });
  const tab = await context.newPage();
  tab.on("console", (message) => {
    if (message.type() === "error") problems.push(`console: ${message.text()}`);
  });
  tab.on("pageerror", (error) => problems.push(`page: ${error.message}`));
  const url = (theme, scene) =>
    `${origin}/${page}.html?theme=${theme}&lang=${lang}&anchor=${anchor}&freeze=1${extra ? `&${extra}` : ""}#scene=${scene}`;
  await tab.goto(url(themes[0], ""));
  await tab.waitForFunction(() => Array.isArray(window.__scenes), null, { timeout: 15_000 });
  const wanted = flag("scenes", "");
  const scenes = wanted ? wanted.split(",") : await tab.evaluate(() => window.__scenes);
  for (const theme of themes) {
    for (const scene of scenes) {
      await tab.goto("about:blank");
      await tab.goto(url(theme, scene));
      await tab.waitForSelector("[data-panel]", { timeout: 15_000 });
      await tab.evaluate(() => document.fonts.ready);
      // A scene says when it has settled; otherwise give its script a moment to run.
      await tab
        .waitForFunction(() => window.__sceneReady === true, null, { timeout: 8000 })
        .catch(() => problems.push(`${theme}/${scene}: never said it was ready`));
      await tab.waitForTimeout(150);
      const panel = tab.locator("[data-panel]").first();
      const box = await panel.boundingBox();
      if (!box) {
        problems.push(`${theme}/${scene}: no panel on screen`);
        continue;
      }
      const margin = 28;
      await tab.screenshot({
        path: resolve(out, `${theme}-${scene}.png`),
        clip: {
          x: Math.max(0, box.x - margin),
          y: Math.max(0, box.y - margin),
          width: Math.min(viewport.width, box.width + margin * 2),
          height: Math.min(viewport.height, box.height + margin * 2),
        },
      });
      // The bare pages are one screen; the page that shows the app is a document, taken to its end.
      if (has("full")) {
        await tab.screenshot({ path: resolve(out, `${theme}-${scene}-full.png`), fullPage: page === "showcase" });
      }
      const overflow = await tab.evaluate(() => {
        const wide = [];
        for (const element of document.querySelectorAll("[data-panel] *")) {
          if (element.scrollWidth > element.clientWidth + 1 && getComputedStyle(element).overflowX === "visible")
            wide.push(element.className || element.tagName);
        }
        return wide.slice(0, 5);
      });
      if (overflow.length) problems.push(`${theme}/${scene}: content wider than its box in ${overflow.join(", ")}`);
      console.log(`${theme}-${scene}.png  ${Math.round(box.width)}x${Math.round(box.height)}`);
    }
  }
} finally {
  await browser.close();
  await server.close();
}
if (problems.length) {
  console.log(`\n${problems.length} problem(s):`);
  for (const problem of problems) console.log(`  ${problem}`);
  process.exitCode = 1;
}
