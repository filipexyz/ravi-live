// Renders the menu-bar glyphs to PNG (1x and 2x). Run with `node tools/make-icons.mjs` after
// changing a glyph; the PNGs are committed, so building the app needs no browser.
//
// Template images: black shapes on transparency. macOS tints them for a light or dark menu bar.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const out = join(dirname(fileURLToPath(import.meta.url)), "..", "resources", "tray");

// A 22 x 18 canvas. Two lanes, the idea of the app: the voice above (a level), the work below (a track).
const bars = (heights) =>
  heights.map((h, i) => `<rect x="${4 + i * 4}" y="${7 - h / 2}" width="2.2" height="${h}" rx="1.1"/>`).join("");
const track = `<rect x="3.5" y="13" width="15" height="2" rx="1"/>`;
const GLYPHS = {
  // At rest: both lanes quiet.
  idle: `<g opacity="0.9">${bars([2.2, 2.2, 2.2, 2.2])}${track}</g>`,
  // In a call: the voice lane is alive.
  call: `${bars([4, 8, 5.5, 3])}${track}`,
  // Muted: the voice lane is struck through.
  muted: `<g opacity="0.55">${bars([4, 8, 5.5, 3])}</g>${track}<rect x="1.5" y="6.1" width="19" height="1.8" rx="0.9" transform="rotate(-28 11 7)"/>`,
  // Something waits for a tap: a mark on the work lane.
  attention: `${bars([4, 8, 5.5, 3])}<rect x="3.5" y="13" width="9" height="2" rx="1"/><circle cx="16.5" cy="14" r="3"/>`,
};

const browser = await chromium.launch();
mkdirSync(out, { recursive: true });
for (const [name, body] of Object.entries(GLYPHS)) {
  for (const scale of [1, 2]) {
    const page = await browser.newPage({ viewport: { width: 22, height: 18 }, deviceScaleFactor: scale });
    await page.setContent(
      `<body style="margin:0;background:transparent"><svg xmlns="http://www.w3.org/2000/svg" width="22" height="18" viewBox="0 0 22 18" fill="#000">${body}</svg></body>`,
    );
    const png = await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: 22, height: 18 } });
    writeFileSync(join(out, `${name}Template${scale === 2 ? "@2x" : ""}.png`), png);
    await page.close();
  }
}
await browser.close();
console.log(`wrote ${Object.keys(GLYPHS).length * 2} icons to ${out}`);
