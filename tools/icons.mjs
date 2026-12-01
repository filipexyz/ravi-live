#!/usr/bin/env node
/**
 * Renders the app's marks from their SVG sources in design/icons.
 *
 *   node tools/icons.mjs               the five menu-bar glyphs (1x and 2x), the app icon, and a preview sheet
 *   node tools/icons.mjs --check       fails when a PNG on disk is not one of the drawn set (see "Checking")
 *   node tools/icons.mjs --check <dir> the same, for PNGs laid out the same way under another folder
 *   node tools/icons.mjs --ideas       the sheet that compares the three ideas the mark was chosen from
 *
 * Rendering drives the Chromium that Playwright installed; `--check` needs no browser. The PNGs are
 * committed, so building the app needs neither. The sheets land in shots/icons/ and are not committed.
 *
 * The menu-bar glyphs are template images: black shapes on transparency, which macOS tints for a
 * light or a dark menu bar. It reads only their alpha, so a colour or a grey would silently come out
 * as black. That is why the check refuses anything but black.
 *
 * A glyph is drawn once, in points, for a 2x screen: `<glyph>.svg`. Its brackets are 1.5 points
 * thick: 3 whole pixels there, but a pixel and a half on a 1x screen, which is a blur. So each glyph
 * has a second drawing for 1x, `<glyph>@1x.svg`, the same but for brackets 1 pixel thick. Not 2: they
 * would weigh as much as the bars between them, and their arms would be stubs.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const sources = join(root, "design", "icons");
const sheets = join(root, "shots", "icons");

/** The menu-bar canvas, in points: macOS draws it 22 x 18 whatever the screen. */
const TRAY = { width: 22, height: 18 };
const GLYPHS = ["idle", "call", "muted", "attention", "link"];
const APP_SIZE = 1024;
/** Where the tile of the app icon begins and ends on that canvas, both ways: the macOS grid. */
const TILE = { from: 100, to: 924 };

/** The ideas the mark was chosen from, and the four states they were compared in. The first idea ships. */
const IDEA_STATES = ["idle", "call", "muted", "attention"];
const IDEA_BAR = [
  { glyph: "idle", title: "" },
  { glyph: "call", title: "12:04" },
  { glyph: "muted", title: "mudo 3:10" },
  { glyph: "attention", title: "aprovar 4:31" },
  { glyph: "call", title: "reconectando" },
];
const IDEAS = [
  {
    name: "Colchetes",
    note: "The panel says every state as one word between square brackets. Here the word is a drawing.",
    dir: join(sources, "tray"),
  },
  {
    name: "Pistas",
    note: "The panel's three lanes over time, ending at the line of now.",
    dir: join(sources, "ideas", "pistas"),
  },
  {
    name: "Cursor",
    note: "The block cursor of the session's lane: hollow when nothing is live, solid in a call.",
    dir: join(sources, "ideas", "cursor"),
  },
];

/** What the menu bar says beside each glyph (see `trayTitle` and `trayGlyph` in src/main/badge.ts). */
const MENU_BAR = [
  { glyph: "idle", title: "" },
  { glyph: "call", title: "12:04" },
  { glyph: "muted", title: "mudo 3:10" },
  { glyph: "attention", title: "aprovar 4:31" },
  { glyph: "link", title: "reconectando" },
];

const dataUrl = (type, buffer) => `data:${type};base64,${buffer.toString("base64")}`;
const short = (file) => relative(root, file);

/** The drawing of one glyph for one scale: its own `@1x` drawing on a 1x screen, when it has one. */
function glyphSource(dir, glyph, scale) {
  const hinted = join(dir, `${glyph}@1x.svg`);
  return scale === 1 && existsSync(hinted) ? hinted : join(dir, `${glyph}.svg`);
}

/** Every PNG this tool writes, as laid out under `base`. */
function targets(base = root) {
  const list = [];
  for (const glyph of GLYPHS) {
    for (const scale of [1, 2]) {
      list.push({
        source: glyphSource(join(sources, "tray"), glyph, scale),
        file: join(base, "resources", "tray", `${glyph}Template${scale === 2 ? "@2x" : ""}.png`),
        ...TRAY,
        scale,
        glyph,
        template: true,
      });
    }
  }
  list.push({
    source: join(sources, "app.svg"),
    file: join(base, "build", "icon.png"),
    width: APP_SIZE,
    height: APP_SIZE,
    scale: 1,
    template: false,
  });
  return list;
}

// ---------------------------------------------------------------------------------------------
// Checking: a PNG reader small enough to own, so the check runs anywhere Node does.
//
// What `--check` holds every PNG to. Any of them: its size. A menu-bar glyph: nothing but black, enough
// ink to be seen, a clear margin of a point, no straight edge off the pixel grid, the same drawing at
// 1x and at 2x, and a drawing no other glyph has. The app icon: a clear border, and its tile on the
// macOS grid.

/** What a PNG row filter predicted a byte from, which is what has to be added back. */
function predicted(filter, left, up, corner) {
  if (filter === 1) return left;
  if (filter === 2) return up;
  if (filter === 3) return (left + up) >> 1;
  if (filter !== 4) return 0;
  const guess = left + up - corner;
  const byLeft = Math.abs(guess - left);
  const byUp = Math.abs(guess - up);
  const byCorner = Math.abs(guess - corner);
  if (byLeft <= byUp && byLeft <= byCorner) return left;
  return byUp <= byCorner ? up : corner;
}

/** The size of a PNG and, when it is 8-bit RGBA (what Chromium writes), its pixels. */
function readPng(buffer) {
  if (buffer.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") throw new Error("not a PNG");
  let header = null;
  const data = [];
  for (let at = 8; at + 12 <= buffer.length; ) {
    const length = buffer.readUInt32BE(at);
    const type = buffer.toString("latin1", at + 4, at + 8);
    const body = buffer.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      header = {
        width: body.readUInt32BE(0),
        height: body.readUInt32BE(4),
        rgba: body[8] === 8 && body[9] === 6 && body[12] === 0,
      };
    }
    if (type === "IDAT") data.push(body);
    at += 12 + length;
  }
  if (!header) throw new Error("no header");
  if (!header.rgba) return { ...header, pixels: null };

  const { width, height } = header;
  const stride = width * 4;
  const raw = inflateSync(Buffer.concat(data));
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = y * (stride + 1) + 1;
    const row = y * stride;
    for (let x = 0; x < stride; x++) {
      const left = x >= 4 ? pixels[row + x - 4] : 0;
      const up = y > 0 ? pixels[row - stride + x] : 0;
      const corner = x >= 4 && y > 0 ? pixels[row - stride + x - 4] : 0;
      pixels[row + x] = (raw[line + x] + predicted(filter, left, up, corner)) & 0xff;
    }
  }
  return { width, height, rgba: true, pixels };
}

/**
 * The least ink a glyph may hold, in square points. The brackets alone hold 40; a file that was
 * faded to nothing by mistake holds almost none, and macOS would draw it just as faintly.
 */
const LEAST_INK = 30;
/**
 * The half-covered pixels one row or one column of a glyph may hold. The slanted stroke leaves 2 in
 * each. A straight edge that misses the pixel grid leaves a whole line of them, and is seen as a blur.
 */
const MOST_HALF_TONES = 4;
/**
 * How far the 1x file of a glyph may be from its 2x file, in alpha, per pixel of the 1x one. Its
 * brackets are a whole pixel thick where the 2x ones are a pixel and a half: that is half a pixel
 * of ink along a stroke and three quarters in the corner of one. A whole pixel is another drawing.
 */
const HINTING = 200;

/** What is wrong with one menu-bar glyph, in words; null when nothing is. */
function glyphFault({ pixels, width, height, alpha }, scale) {
  let ink = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      if (pixels[at + 3] === 0) continue;
      ink += pixels[at + 3];
      if (pixels[at] || pixels[at + 1] || pixels[at + 2]) {
        const colour = [...pixels.subarray(at, at + 4)].join(", ");
        return `holds a pixel that is not pure black at ${x}, ${y}: rgba(${colour})`;
      }
    }
  }
  if (!ink) return "is empty";
  const points = ink / 255 / scale ** 2;
  if (points < LEAST_INK) {
    return `is too faint to be seen: ${points.toFixed(1)} square points of ink, and the brackets alone hold 40`;
  }
  // Every glyph is drawn inside a margin of a point. Ink there is another picture, or a cropped one.
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const margin = x < scale || y < scale || x >= width - scale || y >= height - scale;
      if (margin && alpha(x, y)) return `has ink at ${x}, ${y}, in the margin of 1 point that every glyph keeps clear`;
    }
  }
  const halfTone = (x, y) => alpha(x, y) > 0 && alpha(x, y) < 255;
  for (let x = 0; x < width; x++) {
    let count = 0;
    for (let y = 0; y < height; y++) if (halfTone(x, y)) count++;
    if (count > MOST_HALF_TONES) return `has a blurred edge: column ${x} holds ${count} half-covered pixels`;
  }
  for (let y = 0; y < height; y++) {
    let count = 0;
    for (let x = 0; x < width; x++) if (halfTone(x, y)) count++;
    if (count > MOST_HALF_TONES) return `has a blurred edge: row ${y} holds ${count} half-covered pixels`;
  }
  return null;
}

/** What is wrong with the app icon, in words; null when nothing is. */
function appFault({ width, alpha }) {
  // macOS gives the app icon no mask of its own: whatever is at the edge of the canvas is on screen.
  const last = width - 1;
  if (alpha(0, 0) || alpha(last, 0) || alpha(0, last) || alpha(last, last)) return "is not transparent at its corners";
  for (let at = 0; at < width; at++) {
    if (alpha(at, 0) || alpha(at, last) || alpha(0, at) || alpha(last, at))
      return "is not transparent along its border";
  }
  // The tile is the one opaque thing on the canvas: its shadow is not, and nothing else is there.
  const tile = { left: width, top: width, right: 0, bottom: 0 };
  for (let y = 0; y < width; y++) {
    for (let x = 0; x < width; x++) {
      if (alpha(x, y) !== 255) continue;
      tile.left = Math.min(tile.left, x);
      tile.top = Math.min(tile.top, y);
      tile.right = Math.max(tile.right, x + 1);
      tile.bottom = Math.max(tile.bottom, y + 1);
    }
  }
  if (!tile.right) return "has no opaque tile";
  const off = Math.max(
    Math.abs(tile.left - TILE.from),
    Math.abs(tile.top - TILE.from),
    Math.abs(tile.right - TILE.to),
    Math.abs(tile.bottom - TILE.to),
  );
  if (off <= 2) return null;
  return `has its tile from ${tile.left}, ${tile.top} to ${tile.right}, ${tile.bottom}: the macOS grid puts it from ${TILE.from}, ${TILE.from} to ${TILE.to}, ${TILE.to}`;
}

/** One PNG on disk, read: its pixels, and in `wrong` what is the matter with it on its own, if anything. */
function inspect(target) {
  let png;
  try {
    png = readPng(readFileSync(target.file));
  } catch (error) {
    return { wrong: `cannot be read (${error.message})` };
  }
  const width = target.width * target.scale;
  const height = target.height * target.scale;
  if (png.width !== width || png.height !== height) {
    return { wrong: `is ${png.width} x ${png.height}, must be ${width} x ${height}` };
  }
  if (!png.pixels) return { wrong: "is not an 8-bit RGBA PNG, so it has no transparency to rely on" };

  const picture = { pixels: png.pixels, width, height, alpha: (x, y) => png.pixels[(y * width + x) * 4 + 3] };
  return { ...picture, wrong: target.template ? glyphFault(picture, target.scale) : appFault(picture) };
}

/** Where the two files of one glyph stop being one drawing, in points; null when they are one. */
function parting(one, two) {
  for (let y = 0; y < one.height; y++) {
    for (let x = 0; x < one.width; x++) {
      const four =
        two.alpha(x * 2, y * 2) +
        two.alpha(x * 2 + 1, y * 2) +
        two.alpha(x * 2, y * 2 + 1) +
        two.alpha(x * 2 + 1, y * 2 + 1);
      if (Math.abs(four / 4 - one.alpha(x, y)) > HINTING) return `${x}, ${y}`;
    }
  }
  return null;
}

function check(base = root) {
  const all = targets(base);
  const name = (target) => relative(base, target.file);
  const problems = [];
  for (const target of all) {
    target.read = inspect(target);
    if (target.read.wrong) problems.push(`${name(target)} ${target.read.wrong}`);
  }
  // What no file shows on its own: a glyph's two files must be one drawing, and no two glyphs the same one.
  const sound = all.filter((target) => target.template && !target.read.wrong);
  for (const two of sound.filter((target) => target.scale === 2)) {
    const one = sound.find((target) => target.glyph === two.glyph && target.scale === 1);
    const at = one ? parting(one.read, two.read) : null;
    if (at) problems.push(`${name(two)} is not the drawing of ${basename(one.file)}: they part at ${at}, in points`);
  }
  for (const [index, target] of sound.entries()) {
    const twin = sound
      .slice(0, index)
      .find((other) => other.scale === target.scale && other.read.pixels.equals(target.read.pixels));
    if (twin) problems.push(`${name(target)} is the same picture as ${basename(twin.file)}`);
  }
  if (problems.length) {
    for (const problem of problems) console.error(problem);
    console.error(`\n${problems.length} icon(s) to fix. The sources are in design/icons: node tools/icons.mjs`);
    process.exitCode = 1;
    return;
  }
  console.log(`${all.length} icons checked`);
}

// ---------------------------------------------------------------------------------------------
// Rendering.

/** One SVG source as a PNG of exactly width x height points, at `scale` pixels per point. */
async function rasterize(browser, source, { width, height, scale }) {
  const svg = readFileSync(source, "utf8");
  // A source drawn on another canvas would be stretched to fit without a word.
  if (!svg.includes(`viewBox="0 0 ${width} ${height}"`)) {
    throw new Error(`${short(source)} must be drawn on viewBox="0 0 ${width} ${height}"`);
  }
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: scale });
  try {
    // As an image, the way any other program would open the file: no page styles reach it.
    await page.setContent(
      `<!doctype html><body style="margin:0;background:transparent"><img style="display:block" width="${width}" height="${height}" src="${dataUrl("image/svg+xml", Buffer.from(svg))}"></body>`,
    );
    return await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width, height } });
  } finally {
    await page.close();
  }
}

async function render(browser) {
  for (const target of targets()) {
    mkdirSync(dirname(target.file), { recursive: true });
    writeFileSync(target.file, await rasterize(browser, target.source, target));
    console.log(`${short(target.file)}  ${target.width * target.scale} x ${target.height * target.scale}`);
  }
}

// ---------------------------------------------------------------------------------------------
// Sheets: pages for looking at the marks. Screenshots are taken at one device pixel per CSS pixel,
// so every glyph on a sheet is shown pixel for pixel; the 2x menu bars are simply twice as large.

const SHEET_STYLE = `
  * { box-sizing: border-box; }
  body { margin: 0; padding: 28px; width: max-content; background: #d9d6d0; color: #16150f;
    font: 12px/1.4 system-ui, -apple-system, "Helvetica Neue", sans-serif; }
  h1 { margin: 0 0 4px; font-size: 17px; font-weight: 600; }
  h2 { margin: 30px 0 10px; font-size: 12px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; }
  p { margin: 0 0 10px; max-width: 760px; color: rgba(22, 21, 15, 0.8); }
  .row { display: flex; align-items: flex-start; gap: 14px; margin-bottom: 10px; }
  .label { width: 64px; flex: none; padding-top: 4px; font-size: 11px; color: rgba(22, 21, 15, 0.7); }
  /* A menu bar: 24 points tall, the title in the system font at 13 points with tabular digits. */
  .bar { display: flex; align-items: center; gap: 20px; height: 24px; padding: 0 14px;
    font: 13px/1 system-ui, -apple-system, "Helvetica Neue", sans-serif; font-variant-numeric: tabular-nums;
    white-space: nowrap; }
  .bar.x2 { zoom: 2; }
  .item { display: flex; align-items: center; gap: 4px; }
  .item img { display: block; width: 22px; height: 18px; }
  .light { background: #eceae6; color: rgba(0, 0, 0, 0.85); }
  .light .item img { opacity: 0.85; }
  .dark { background: #232427; color: #fff; }
  .dark .item img { filter: invert(1); }
  .pixels { image-rendering: pixelated; display: block; }
  .zooms { display: flex; gap: 12px; }
  .zooms figure { margin: 0; padding: 0; background: #f7f6f2; }
  .zooms figcaption { padding: 3px 6px; font-size: 11px; background: #d9d6d0; }
  .grounds { display: flex; gap: 0; }
  .ground { padding: 28px; }
  .ground.pale { background: #f1f0ee; color: #16150f; }
  .ground.deep { background: #1d1e20; color: #f6f3ec; }
  .sizes { display: flex; align-items: flex-end; gap: 28px; margin-top: 24px; }
  .sizes figure { margin: 0; }
  .sizes figcaption { margin-top: 8px; font-size: 11px; opacity: 0.75; }
  canvas, .ground img { display: block; }
`;

function menuBar(images, bar, theme, scale) {
  const items = bar.map(
    ({ glyph, title }) =>
      `<span class="item"><img src="${images[glyph][scale]}" alt="">${title ? `<span>${title}</span>` : ""}</span>`,
  );
  return `<div class="bar ${theme}${scale === 2 ? " x2" : ""}">${items.join("")}</div>`;
}

/** The glyphs alone, close together: the test of telling them apart at a glance. */
function lineUp(images, glyphs, theme, scale) {
  const items = glyphs.map((glyph) => `<span class="item"><img src="${images[glyph][scale]}" alt=""></span>`);
  return `<div class="bar ${theme}${scale === 2 ? " x2" : ""}" style="gap:10px">${items.join("")}</div>`;
}

function enlarged(images, glyphs, scale, times) {
  const figures = glyphs.map(
    (glyph) =>
      `<figure><img class="pixels" src="${images[glyph][scale]}" width="${TRAY.width * scale * times}" height="${TRAY.height * scale * times}" alt=""><figcaption>${glyph}</figcaption></figure>`,
  );
  return `<div class="zooms">${figures.join("")}</div>`;
}

function glyphRows(images, glyphs, bar) {
  return `
    <div class="row"><span class="label">1x</span>${menuBar(images, bar, "light", 1)}${menuBar(images, bar, "dark", 1)}</div>
    <div class="row"><span class="label">2x</span>${menuBar(images, bar, "light", 2)}</div>
    <div class="row"><span class="label"></span>${menuBar(images, bar, "dark", 2)}</div>
    <div class="row"><span class="label">alone, 1x</span>${lineUp(images, glyphs, "light", 1)}${lineUp(images, glyphs, "dark", 1)}</div>
    <div class="row"><span class="label">alone, 2x</span>${lineUp(images, glyphs, "light", 2)}${lineUp(images, glyphs, "dark", 2)}</div>
    <div class="row"><span class="label">1x, 8 times</span>${enlarged(images, glyphs, 1, 8)}</div>
    <div class="row"><span class="label">2x, 4 times</span>${enlarged(images, glyphs, 2, 4)}</div>`;
}

async function shoot(browser, html, file) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  try {
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>${SHEET_STYLE}</style>${html}`);
    await page.evaluate(() => window.sheetReady);
    mkdirSync(dirname(file), { recursive: true });
    await page.screenshot({ path: file, fullPage: true });
    console.log(short(file));
  } finally {
    await page.close();
  }
}

/** The sheet of what ships: read back from the PNGs on disk, not from the sources. */
async function sheet(browser) {
  const images = {};
  for (const glyph of GLYPHS) {
    const file = (suffix) => readFileSync(join(root, "resources", "tray", `${glyph}Template${suffix}.png`));
    images[glyph] = { 1: dataUrl("image/png", file("")), 2: dataUrl("image/png", file("@2x")) };
  }
  const icon = dataUrl("image/png", readFileSync(join(root, "build", "icon.png")));
  const small = [256, 128, 64, 32, 16];
  const ground = (theme) => `
    <div class="ground ${theme}">
      <img src="${icon}" width="${APP_SIZE}" height="${APP_SIZE}" alt="">
      <div class="sizes">
        ${small.map((size) => `<figure><canvas data-size="${size}"></canvas><figcaption>${size}</figcaption></figure>`).join("")}
        <figure><canvas data-size="32" data-times="4"></canvas><figcaption>32, 4 times</figcaption></figure>
        <figure><canvas data-size="16" data-times="8"></canvas><figcaption>16, 8 times</figcaption></figure>
      </div>
    </div>`;
  // The small sizes are made here, by halving: each pixel is the plain average of the four above it,
  // so nothing on the sheet depends on how a browser chooses to scale an image down.
  const script = `
    window.sheetReady = (async () => {
      const full = new Image();
      full.src = ${JSON.stringify(icon)};
      await full.decode();
      const first = Object.assign(document.createElement("canvas"), { width: full.width, height: full.height });
      first.getContext("2d").drawImage(full, 0, 0);
      let image = first.getContext("2d").getImageData(0, 0, full.width, full.height);
      const halves = new Map();
      while (image.width > 16) {
        const half = new ImageData(image.width / 2, image.height / 2);
        for (let y = 0; y < half.height; y++) {
          for (let x = 0; x < half.width; x++) {
            const sum = [0, 0, 0, 0];
            for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
              const at = ((y * 2 + dy) * image.width + x * 2 + dx) * 4;
              const alpha = image.data[at + 3];
              for (let c = 0; c < 3; c++) sum[c] += image.data[at + c] * alpha;
              sum[3] += alpha;
            }
            const at = (y * half.width + x) * 4;
            for (let c = 0; c < 3; c++) half.data[at + c] = sum[3] ? sum[c] / sum[3] : 0;
            half.data[at + 3] = sum[3] / 4;
          }
        }
        halves.set(half.width, half);
        image = half;
      }
      for (const target of document.querySelectorAll("canvas[data-size]")) {
        const from = halves.get(Number(target.dataset.size));
        const times = Number(target.dataset.times || 1);
        const plain = Object.assign(document.createElement("canvas"), { width: from.width, height: from.height });
        plain.getContext("2d").putImageData(from, 0, 0);
        target.width = from.width * times;
        target.height = from.height * times;
        const pen = target.getContext("2d");
        pen.imageSmoothingEnabled = false;
        pen.drawImage(plain, 0, 0, target.width, target.height);
      }
    })();`;
  const html = `
    <h1>Ravi Live: the marks</h1>
    <p>Everything here is read from the PNGs that ship, pixel for pixel. The menu bars are stand-ins: a real
    one is translucent, sets the title in the system's own face and decides the gap beside the glyph.</p>
    <h2>Menu bar</h2>
    ${glyphRows(images, GLYPHS, MENU_BAR)}
    <h2>App icon</h2>
    <div class="grounds">${ground("pale")}${ground("deep")}</div>
    <script>${script}</script>`;
  await shoot(browser, html, join(sheets, "sheet.png"));
}

/** The three ideas side by side, rendered from their sources the same way the real glyphs are. */
async function ideas(browser) {
  const parts = [];
  for (const idea of IDEAS) {
    const images = {};
    for (const glyph of IDEA_STATES) {
      images[glyph] = {};
      for (const scale of [1, 2]) {
        const png = await rasterize(browser, glyphSource(idea.dir, glyph, scale), { ...TRAY, scale });
        images[glyph][scale] = dataUrl("image/png", png);
      }
    }
    parts.push(`<h2>${idea.name}</h2><p>${idea.note}</p>${glyphRows(images, IDEA_STATES, IDEA_BAR)}`);
  }
  const html = `<h1>Ravi Live: three ideas for the mark</h1>
    <p>Each idea in its four states (no call, a call, muted, a request waiting; the last item shows the call
    glyph beside the longest title), on a light and on a dark menu bar.</p>${parts.join("")}
    <script>window.sheetReady = Promise.resolve();</script>`;
  await shoot(browser, html, join(sheets, "ideas.png"));
}

// ---------------------------------------------------------------------------------------------

const args = process.argv.slice(2);
if (args.includes("--check")) {
  const elsewhere = args[args.indexOf("--check") + 1];
  check(elsewhere ? resolve(elsewhere) : root);
} else {
  // Loaded here so that the check never needs Playwright.
  const { chromium } = await import("@playwright/test");
  const browser = await chromium.launch();
  try {
    if (args.includes("--ideas")) {
      await ideas(browser);
    } else {
      await render(browser);
      await sheet(browser);
      check();
    }
  } finally {
    await browser.close();
  }
}
