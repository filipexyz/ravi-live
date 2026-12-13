#!/usr/bin/env node
/**
 * Renders the app's marks from their SVG sources in design/icons.
 *
 *   node tools/icons.mjs               the five menu-bar glyphs (1x and 2x), the app icon, and a preview sheet
 *   node tools/icons.mjs --check       fails when a picture on disk is not one of the drawn set (see "Checking")
 *   node tools/icons.mjs --check <dir> the same, for pictures laid out the same way under another folder
 *   node tools/icons.mjs --ideas       the sheet that compares the three ideas the mark was chosen from
 *
 * Rendering drives the Chromium that Playwright installed; `--check` needs no browser. The pictures
 * are committed, so building the app needs neither. The sheets land in shots/icons/ and are not committed.
 *
 * Rendering also writes design/icons/rendered.json, which is committed with the pictures: the
 * SHA-256 of every drawing and of every picture made from it. A check with no browser cannot draw
 * a picture again to compare. With the record it still knows a drawing that was changed and not
 * rendered, and a picture that is no longer, byte for byte, the one that was.
 *
 * The menu-bar glyphs are template images: black shapes on transparency, which macOS tints for a
 * light or a dark menu bar. It reads only their alpha, so a colour or a grey would silently come out
 * as black. That is why the check refuses anything but black.
 *
 * A glyph is drawn once, in points, for a 2x screen: `<glyph>.svg`. Its brackets are 1.5 points
 * thick: 3 whole pixels there, but a pixel and a half on a 1x screen, which is a blur. So each glyph
 * has a second drawing for 1x, `<glyph>@1x.svg`, the same but for brackets 1 pixel thick. Not 2: they
 * would weigh as much as the bars between them, and their arms would be stubs.
 *
 * The app icon is drawn on a canvas of 1024: `app.svg`. It is written twice: build/icon.png, that
 * one picture, and build/icon.icns, the file macOS reads the icon from, which holds it at six
 * sizes, from 32 to 1024 px. Each size is drawn from the SVG at that many pixels, never made
 * smaller from another picture. At 32 px the edge and the shadow of the big drawing's tile are less
 * than a pixel wide, so that size has a drawing of its own on whole pixels: `app@32.svg`. The .icns
 * is written here, not at packaging: electron-builder copies an icon.icns as it is, and would
 * otherwise convert the PNG on each Mac that builds the app.
 *
 * The .icns holds no picture of 16 or 32 px for a 1x screen (ic04 and ic05), though it once did.
 * With the two in the file, macOS 27.2 drew the icon at 16 and 32 px on a 1x screen shrunk inside
 * a light grey plate: at 32 px the three bars were one blur, at 16 only the brackets could be read.
 * Stored as PNG instead, under icp4 and icp5, they left the plate there with red and green noise
 * in it. With neither size in the file it draws the tile as it is, making the 2x pictures smaller
 * itself: at 32 px the bars stand apart, at 16 px the middle one comes out grey and soft. That is
 * what macOS 27.2 did; no other version was tried. The check refuses a file that holds either
 * picture, under any of the four types.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import { ICNS_SET, readIcns, typeName, writeIcns } from "./icns.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const sources = join(root, "design", "icons");
const sheets = join(root, "shots", "icons");
/** The record of the last rendering, kept beside the drawings it is of. */
const recordFile = join(sources, "rendered.json");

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

/** The file macOS reads the app icon from, as laid out under `base`. */
const icnsFile = (base = root) => join(base, "build", "icon.icns");

/** How the app icon is drawn at one size in pixels: by its own drawing for that size, when it has one. */
function appDrawing(size) {
  const own = join(sources, `app@${size}.svg`);
  if (existsSync(own)) return { source: own, width: size, height: size, scale: 1, own: true };
  return { source: join(sources, "app.svg"), width: APP_SIZE, height: APP_SIZE, scale: size / APP_SIZE, own: false };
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

/** Every drawing a picture is made from. */
function drawings() {
  const all = targets().map(({ source }) => source);
  for (const { size } of ICNS_SET) all.push(appDrawing(size).source);
  return [...new Set(all)].sort();
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

// ---------------------------------------------------------------------------------------------
// Checking: a PNG reader small enough to own, so the check runs anywhere Node does.
//
// What `--check` holds every PNG to. Any of them: that it is a sound PNG, and its size. A menu-bar
// glyph: nothing but black, enough ink to be seen, a clear margin of a point, no straight edge off
// the pixel grid, the same drawing at 1x and at 2x, and a drawing no other glyph has. The app icon:
// a clear border, its tile on the macOS grid, and the mark whole, every stroke of it.
//
// The .icns: the file whole, every picture of the set and no other, in order, and least of all a
// picture of 16 or 32 px for a 1x screen. Each picture: the size its type promises, and everything
// asked of the app icon. Then what no picture shows on its own: the 1024 one is icon.png pixel for
// pixel, two of one size are one picture, and each smaller one is the 1024 one made smaller.
//
// All of that is what a picture must be whoever drew it, and a wrong picture can still pass it: a
// tile of another ink, the mark a pixel lower. So the last thing asked is the record of the
// rendering: no drawing has changed since, every picture is the one that was made from it, and
// the record holds no picture but these.

/**
 * The checksum that closes every chunk of a PNG. node:zlib has one, but only from Node 22.2, and
 * this runs on any 22.
 */
const CRC = Uint32Array.from({ length: 256 }, (_, byte) => {
  let value = byte;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

function checksum(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) value = CRC[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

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

/** The name of a chunk as it can be printed: its four letters, or its bytes when they are not letters. */
function chunkName(bytes) {
  const letters = bytes.toString("latin1");
  return /^[A-Za-z]{4}$/.test(letters) ? letters : `0x${bytes.toString("hex")}`;
}

/**
 * The size of a PNG and, when it is 8-bit RGBA (what Chromium writes), its pixels.
 *
 * It throws on what a strict reader refuses, and on what this tool does not write. The pixels of a
 * damaged file can often still be had, and one program shows what the next will not open. So every
 * chunk lies whole inside the file and matches its checksum; the header comes first and the end
 * last, with nothing after it; and between them there is the picture and nothing else, least of
 * all a chunk that tells a reader to show other colours (a gamma, a colour profile). Nor is the
 * picture interlaced: its rows would come in passes, which this does not put together.
 */
function readPng(buffer) {
  if (buffer.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") throw new Error("not a PNG");
  const chunks = [];
  let at = 8;
  while (at < buffer.length && chunks.at(-1)?.type !== "IEND") {
    if (at + 12 > buffer.length) throw new Error("it ends inside the head of a chunk");
    const type = chunkName(buffer.subarray(at + 4, at + 8));
    const end = at + 12 + buffer.readUInt32BE(at);
    if (end > buffer.length) throw new Error(`its ${type} chunk runs past its end`);
    if (buffer.readUInt32BE(end - 4) !== checksum(buffer.subarray(at + 4, end - 4))) {
      throw new Error(`its ${type} chunk does not match its checksum`);
    }
    chunks.push({ type, body: buffer.subarray(at + 8, end - 4) });
    at = end;
  }
  const [first, ...data] = chunks;
  const last = data.pop();
  if (first?.type !== "IHDR" || first.body.length !== 13) throw new Error("it does not begin with its header");
  if (last?.type !== "IEND" || last.body.length) throw new Error("it has no end: no IEND chunk closes it");
  if (at < buffer.length) throw new Error("it goes on after its end");
  const [depth, colour, packing, filtering, interlace] = first.body.subarray(8);
  if (packing || filtering) throw new Error("its header names a way of packing that PNG does not have");
  const width = first.body.readUInt32BE(0);
  const height = first.body.readUInt32BE(4);
  if (depth !== 8 || colour !== 6) return { width, height, pixels: null };
  if (interlace) throw new Error("its header says it is interlaced, which no picture drawn here is");
  const other = data.find(({ type }) => type !== "IDAT");
  if (other) {
    throw new Error(`it holds a ${other.type} chunk, where a picture drawn here is its header, its pixels and its end`);
  }

  const stride = width * 4;
  const raw = inflateSync(Buffer.concat(data.map(({ body }) => body)));
  if (raw.length !== (stride + 1) * height) {
    throw new Error(
      `it unpacks to ${raw.length} bytes, where ${width} x ${height} pixels are ${(stride + 1) * height}`,
    );
  }
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    if (filter > 4) throw new Error(`its row ${y} is packed in a way that PNG does not have`);
    const line = y * (stride + 1) + 1;
    const row = y * stride;
    for (let x = 0; x < stride; x++) {
      const left = x >= 4 ? pixels[row + x - 4] : 0;
      const up = y > 0 ? pixels[row - stride + x] : 0;
      const corner = x >= 4 && y > 0 ? pixels[row - stride + x - 4] : 0;
      pixels[row + x] = (raw[line + x] + predicted(filter, left, up, corner)) & 0xff;
    }
  }
  return { width, height, pixels };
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

/** How light a pixel is: the mean of its three colours. Paper is 242; the ink of the tile, 28 to 54. */
const tone = (pixels, at) => (pixels[at] + pixels[at + 1] + pixels[at + 2]) / 3;
/** The lightest a pixel of ink may be, clear of the lit edge of the tile, and the darkest one of paper. */
const INK = 110;
const PAPER = 200;
/** The strokes of the mark: a bracket, three bars, a bracket. */
const STROKES = 5;
/**
 * How far a smaller picture may be from the 1024 one made smaller, in any channel of any pixel.
 *
 * The big drawing lays its mark on a grid of 32 to a side, and no picture is smaller than 32 px.
 * So every stroke is whole pixels at every size, and a picture is the 1024 one made smaller
 * whichever drawing it came from.
 *
 * Where the outline of the tile runs they differ by up to 58: the renderer does not draw a curve
 * quite the same at each size, and the 32 px drawing has an edge of its own and no shadow. The
 * round corners, the lit edge and the shadow all lie within 0.08 of the canvas from the sides of
 * the tile. That near a side 96 is allowed; a stroke one pixel out of place differs by 200.
 * Everywhere else the two were measured 2 apart at the most, and 8 is a colour drawn again.
 */
const SAME_DRAWING = 8;
const SAME_OUTLINE = 96;
const OUTLINE = 0.08;

/** The patches of paper, left to right: the box around each, and how many pixels of it are paper. */
function patches(paper, width, tile) {
  const found = [];
  const taken = new Uint8Array(paper.length);
  for (let y = tile.top; y < tile.bottom; y++) {
    for (let x = tile.left; x < tile.right; x++) {
      const first = y * width + x;
      if (!paper[first] || taken[first]) continue;
      const patch = { left: x, top: y, right: x + 1, bottom: y + 1, filled: 0 };
      const todo = [first];
      taken[first] = 1;
      while (todo.length) {
        const at = todo.pop();
        const across = at % width;
        const down = (at - across) / width;
        patch.filled++;
        patch.left = Math.min(patch.left, across);
        patch.top = Math.min(patch.top, down);
        patch.right = Math.max(patch.right, across + 1);
        patch.bottom = Math.max(patch.bottom, down + 1);
        // The pixel on each side. Paper is on the tile only, which the border of the canvas is clear of.
        for (const next of [at - 1, at + 1, at - width, at + width]) {
          if (!paper[next] || taken[next]) continue;
          taken[next] = 1;
          todo.push(next);
        }
      }
      found.push(patch);
    }
  }
  return found.sort((one, two) => one.left - two.left);
}

/**
 * Whether a patch is a square bracket: a stem down the outer side of its box and an arm along the
 * top and the bottom, with nothing else in the box. The one that closes has its stem on the right.
 */
function isBracket(paper, width, { left, top, right, bottom }, closing) {
  const from = (across) => (closing ? right - 1 - across : left + across);
  let stem = 0;
  while (stem < right - left && paper[((top + bottom) >> 1) * width + from(stem)]) stem++;
  let arm = 0;
  while (arm < bottom - top && paper[(top + arm) * width + from(right - left - 1)]) arm++;
  // All stem is a post, and arms that meet are a block.
  if (stem === right - left || arm * 2 >= bottom - top) return false;
  for (let y = top; y < bottom; y++) {
    for (let across = 0; across < right - left; across++) {
      const drawn = across < stem || y < top + arm || y >= bottom - arm;
      if (Boolean(paper[y * width + from(across)]) !== drawn) return false;
    }
  }
  return true;
}

/** A box and a colour, in the words of the faults below. */
const corners = ({ left, top, right, bottom }) => `from ${left}, ${top} to ${right}, ${bottom}`;
const rgb = (pixels, at) => `rgb(${[...pixels.subarray(at, at + 3)].join(", ")})`;
const sameColour = (pixels, one, two) => [0, 1, 2].every((channel) => pixels[one + channel] === pixels[two + channel]);

/**
 * Why a picture does not show the mark, in words; null when it does.
 *
 * The mark is five strokes of paper on the ink, each clear of the others: a square bracket, three
 * bars and a bracket. The brackets mirror each other and open towards the bars. The bars are whole,
 * stand about the mid-line of the brackets and stay inside them; the first is the shortest and
 * the second the tallest. It is all of one paper, on whole pixels: a stroke that lies off them
 * shows as a grey along its side.
 */
function markFault({ pixels, width, alpha }, tile) {
  // Along its outline the tile is lit, as light as 100 at the top. Clear of that, a tone between
  // ink and paper is a pixel half covered by a stroke.
  const lit = OUTLINE * width;
  const clear = (at, from, to) => at + 0.5 - from > lit && to - at - 0.5 > lit;
  const paper = new Uint8Array(width * width);
  let sheet = -1;
  for (let y = tile.top; y < tile.bottom; y++) {
    for (let x = tile.left; x < tile.right; x++) {
      if (alpha(x, y) !== 255) continue;
      const at = (y * width + x) * 4;
      const light = tone(pixels, at);
      if (light > INK && light < PAPER && clear(x, tile.left, tile.right) && clear(y, tile.top, tile.bottom)) {
        return `has a pixel that is neither paper nor ink at ${x}, ${y}: a stroke of its mark is off the pixel grid`;
      }
      if (light < PAPER) continue;
      paper[y * width + x] = 1;
      if (sheet < 0) sheet = at;
      if (!sameColour(pixels, at, sheet)) {
        return `has paper of two colours: ${rgb(pixels, sheet)}, and ${rgb(pixels, at)} at ${x}, ${y}`;
      }
    }
  }
  const strokes = patches(paper, width, tile);
  if (strokes.length !== STROKES) {
    return `shows ${strokes.length} strokes, where a bracket, three bars and a bracket are ${STROKES}`;
  }
  const [open, ...bars] = strokes;
  const close = bars.pop();
  if (!isBracket(paper, width, open, false)) {
    return `begins with a stroke that is not a square bracket open towards the bars, ${corners(open)}`;
  }
  if (!isBracket(paper, width, close, true)) {
    return `ends with a stroke that is not a square bracket open towards the bars, ${corners(close)}`;
  }
  const mirrored = (one, two) =>
    one.top === two.top &&
    one.bottom === two.bottom &&
    one.right - one.left === two.right - two.left &&
    one.filled === two.filled;
  if (!mirrored(open, close))
    return `has brackets that do not mirror each other, ${corners(open)} and ${corners(close)}`;
  for (const [index, bar] of bars.entries()) {
    const which = ["first", "second", "third"][index];
    if (bar.filled !== (bar.right - bar.left) * (bar.bottom - bar.top)) {
      return `has a ${which} bar that is not whole, ${corners(bar)}`;
    }
    if (bar.top + bar.bottom !== open.top + open.bottom) {
      return `has its ${which} bar off the mid-line of its brackets: it runs from row ${bar.top} to ${bar.bottom}, and they from ${open.top} to ${open.bottom}`;
    }
  }
  const [first, second, third] = bars.map((bar) => bar.bottom - bar.top);
  const tall = open.bottom - open.top;
  if (first < third && third < second && second < tall) return null;
  return `has bars ${first}, ${second} and ${third} px tall between brackets of ${tall}: the first is the shortest, the second the tallest, and the brackets are taller still`;
}

/** What is wrong with a picture of the app icon, at any size, in words; null when nothing is. */
function appFault({ pixels, width, alpha }) {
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
  // Below 1024 the grid falls between pixels, and a tile on whole pixels can be most of one from it.
  const from = (TILE.from * width) / APP_SIZE;
  const to = (TILE.to * width) / APP_SIZE;
  const off = Math.max(
    Math.abs(tile.left - from),
    Math.abs(tile.top - from),
    Math.abs(tile.right - to),
    Math.abs(tile.bottom - to),
  );
  if (off > (width === APP_SIZE ? 2 : 1)) {
    return `has its tile from ${tile.left}, ${tile.top} to ${tile.right}, ${tile.bottom}: the macOS grid puts it from ${from}, ${from} to ${to}, ${to}`;
  }
  return markFault({ pixels, width, alpha }, tile);
}

/** The pixels of a PNG that has to be width x height, or in `wrong` why they cannot be had. */
function sized(bytes, width, height) {
  let png;
  try {
    png = readPng(bytes);
  } catch (error) {
    return { wrong: `cannot be read (${error.message})` };
  }
  if (png.width !== width || png.height !== height) {
    return { wrong: `is ${png.width} x ${png.height}, must be ${width} x ${height}` };
  }
  if (!png.pixels) return { wrong: "is not an 8-bit RGBA PNG, so it has no transparency to rely on" };
  return { pixels: png.pixels };
}

/** Pixels as the faults above ask for them. */
const picture = (pixels, width, height) => ({
  pixels,
  width,
  height,
  alpha: (x, y) => pixels[(y * width + x) * 4 + 3],
});

/** One PNG on disk, read: its pixels, and in `wrong` what is the matter with it on its own, if anything. */
function inspect(target) {
  const width = target.width * target.scale;
  const height = target.height * target.scale;
  let bytes;
  try {
    bytes = readFileSync(target.file);
  } catch (error) {
    return { wrong: `cannot be read (${error.message})` };
  }
  const { pixels, wrong } = sized(bytes, width, height);
  if (wrong) return { wrong };
  const read = picture(pixels, width, height);
  return { ...read, bytes, wrong: target.template ? glyphFault(read, target.scale) : appFault(read) };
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

/** One picture of the .icns, read: its pixels, or in `wrong` what is the matter with it on its own. */
function readPicture(size, body) {
  const read = sized(body, size, size);
  if (read.wrong) return read;
  const wrong = appFault(picture(read.pixels, size, size));
  return wrong ? { wrong } : read;
}

/** What a picture puts on the screen: each colour weighed by how opaque it is, so a clear pixel has none. */
function seen(pixels) {
  const out = new Float32Array(pixels.length);
  for (let at = 0; at < pixels.length; at += 4) {
    const opaque = pixels[at + 3];
    for (let channel = 0; channel < 3; channel++) out[at + channel] = (pixels[at + channel] * opaque) / 255;
    out[at + 3] = opaque;
  }
  return out;
}

/** What a picture that was read puts on the screen, worked out once however often it is asked for. */
function shown(read) {
  read.seen ??= seen(read.pixels);
  return read.seen;
}

/** A picture of `size` pixels a side, made half as large: each pixel the mean of the four it stands for. */
function halved(whole, size) {
  const side = size / 2;
  const row = size * 4;
  const out = new Float32Array(side * side * 4);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      for (let channel = 0; channel < 4; channel++) {
        const from = (y * size + x) * 8 + channel;
        const four = whole[from] + whole[from + 4] + whole[from + row] + whole[from + row + 4];
        out[(y * side + x) * 4 + channel] = four / 4;
      }
    }
  }
  return out;
}

/**
 * The 1024 picture made smaller, at every size down to `least`: a half at a time, each size from
 * the one twice as large. The mean of means is the same mean, and there is far less to add up
 * than in making each size from the 1024 one.
 */
function madeSmaller(whole, least) {
  const made = new Map([[APP_SIZE, whole]]);
  for (let size = APP_SIZE / 2; size >= least; size /= 2) made.set(size, halved(made.get(size * 2), size * 2));
  return made;
}

/**
 * Where two pictures of one size are further apart in a channel than `slack` allows at that pixel;
 * null when they nowhere are, as a picture is from itself.
 */
function apart(one, two, size, slack = () => 0) {
  if (one === two) return null;
  for (let at = 0; at < one.length; at++) {
    const x = (at >> 2) % size;
    const y = Math.floor((at >> 2) / size);
    if (Math.abs(one[at] - two[at]) > slack(x, y)) return `${x}, ${y}`;
  }
  return null;
}

/**
 * How far a picture of `size` may be from the 1024 one made smaller, at each pixel: further where
 * the outline of the tile runs.
 */
function drawingSlack(size) {
  const sides = [TILE.from, TILE.to].map((side) => (side * size) / APP_SIZE);
  const near = Array.from({ length: size }, (_, at) =>
    sides.some((side) => Math.abs(at + 0.5 - side) <= OUTLINE * size),
  );
  return (x, y) => (near[x] || near[y] ? SAME_OUTLINE : SAME_DRAWING);
}

/**
 * What macOS 27.2 did at 16 and 32 px on a 1x screen with pictures of those sizes in the file, as
 * the check says it: the first with ic04 and ic05, packed as ARGB, the second with icp4 and icp5,
 * as PNG.
 */
const SHRUNK = "drew the icon shrunk on a grey plate there";
const NOISE = "drew a grey plate there with red and green noise in it";

/**
 * The types under which an .icns holds a picture of 16 or 32 px for a 1x screen: the size of each,
 * and what was seen with it and its pair in the file. The check says that of each, where of any
 * other entry outside the set it says only that it is not one of the set.
 */
const PLATED = new Map([
  ["ic04", { size: 16, drew: SHRUNK }],
  ["ic05", { size: 32, drew: SHRUNK }],
  ["icp4", { size: 16, drew: NOISE }],
  ["icp5", { size: 32, drew: NOISE }],
]);

/**
 * What is wrong with the .icns, a line for each thing; nothing when it is the drawn set. `icon` is
 * icon.png, read, and the file it was read from. `unrecorded` says of one picture's bytes that
 * they are not the rendered ones, or null.
 */
function icnsFaults(file, icon, unrecorded) {
  let bytes;
  try {
    bytes = readFileSync(file);
  } catch (error) {
    return [`cannot be read (${error.message})`];
  }
  let entries;
  try {
    entries = readIcns(bytes);
  } catch (error) {
    return [error.message];
  }
  const faults = [];
  const wanted = ICNS_SET.map(({ type }) => type);
  const found = entries.map(({ type }) => type);
  for (const type of wanted) if (!found.includes(type)) faults.push(`has no ${type}`);
  for (const [index, type] of found.entries()) {
    const plated = PLATED.get(type);
    if (plated) {
      faults.push(
        `holds ${type}, a ${plated.size} px picture for a 1x screen: with such pictures in the file, macOS 27.2 ${plated.drew}`,
      );
    } else if (!wanted.includes(type)) faults.push(`holds ${typeName(type)}, which is not one of the set`);
    else if (found.indexOf(type) !== index) faults.push(`holds ${type} twice`);
  }
  // macOS finds an entry by its type wherever it is. But another order is not the file this tool writes.
  const moved = faults.length ? -1 : wanted.findIndex((type, index) => found[index] !== type);
  if (moved >= 0) faults.push(`holds ${found[moved]} where ${wanted[moved]} goes`);

  // The same bytes are the same picture, and are read once. The files hold some more than once:
  // the 1024 picture is icon.png itself, and two sizes are in the .icns twice.
  const known = icon.bytes ? [{ size: APP_SIZE, bytes: icon.bytes, read: icon }] : [];
  const sound = new Map();
  for (const one of ICNS_SET) {
    const entry = entries.find(({ type }) => type === one.type);
    if (!entry) continue;
    let same = known.find(({ size, bytes }) => size === one.size && bytes.equals(entry.body));
    if (!same) {
      same = { size: one.size, bytes: entry.body, read: readPicture(one.size, entry.body) };
      known.push(same);
    }
    const wrong = same.read.wrong ?? unrecorded(one, entry.body);
    if (wrong) faults.push(`${one.type} ${wrong}`);
    if (!same.read.wrong) sound.set(one.type, shown(same.read));
  }

  // What no picture shows on its own.
  const full = ICNS_SET.find(({ size }) => size === APP_SIZE).type;
  const whole = sound.get(full);
  if (whole && icon.pixels) {
    const at = apart(whole, shown(icon), APP_SIZE);
    if (at) faults.push(`${full} is not the picture of ${basename(icon.file)}: they part at ${at}`);
  }
  const made = whole && madeSmaller(whole, Math.min(...ICNS_SET.map(({ size }) => size)));
  for (const { type, size } of ICNS_SET) {
    if (!sound.has(type) || type === full) continue;
    const first = ICNS_SET.find((other) => other.size === size && sound.has(other.type)).type;
    if (first !== type) {
      const at = apart(sound.get(type), sound.get(first), size);
      if (at) faults.push(`${type} is not the picture of ${first}: they part at ${at}`);
    } else if (made) {
      const at = apart(sound.get(type), made.get(size), size, drawingSlack(size));
      if (at) faults.push(`${type} is not the drawing of ${full} made smaller: they part at ${at}`);
    }
  }
  return faults;
}

/** What rendering wrote down, or in `wrong` why it cannot be had. */
function readRecord() {
  try {
    const record = JSON.parse(readFileSync(recordFile, "utf8"));
    return { drawings: record?.drawings ?? {}, pictures: record?.pictures ?? {} };
  } catch (error) {
    return { wrong: `cannot be read (${error.message})` };
  }
}

/**
 * The check of the pictures laid out under `base`. `ok` is whether they are the drawn set, and
 * `said` what the command prints of them: each thing that is wrong on a line of its own, or the
 * one line that nothing is. Nothing is printed here: the tests import this and run it in their
 * own process, which is far quicker than starting the command for every broken copy.
 */
export function report(base = root) {
  const all = targets(base);
  const name = (target) => relative(base, target.file);
  const icns = relative(base, icnsFile(base));
  const problems = [];
  // The record first: a drawing that has changed since is the thing to know, whatever its pictures show.
  const record = readRecord();
  if (record.wrong) problems.push(`${short(recordFile)} ${record.wrong}`);
  // The drawings there are now and the ones there were then: a drawing for one size, added or
  // taken away, changes what a picture is rendered from and no other file with it.
  const drawn = record.wrong ? [] : new Set([...drawings().map(short), ...Object.keys(record.drawings)]);
  for (const source of [...drawn].sort()) {
    const then = record.drawings[source];
    if (!existsSync(join(root, source))) problems.push(`${source} is gone, and pictures were rendered from it`);
    else if (!then) problems.push(`${source} is new: nothing has been rendered from it`);
    else if (then !== sha256(readFileSync(join(root, source)))) {
      problems.push(`${source} has changed since its pictures were rendered`);
    }
  }
  // The pictures there were then, too. A record that holds one more than is rendered now was not
  // written by rendering this set: a picture was cut out of the .icns by hand, say.
  const rendered = new Set([...all.map(name), ...ICNS_SET.map(({ type }) => `${icns} ${type}`)]);
  for (const key of record.wrong ? [] : Object.keys(record.pictures)) {
    if (!rendered.has(key)) problems.push(`${short(recordFile)} records ${key}, and no such picture is rendered`);
  }
  // Said of a picture only when nothing else is: whatever else is wrong with it says more.
  const unrecorded = (key, bytes, source) =>
    record.wrong || record.pictures[key] === sha256(bytes)
      ? null
      : `is not, byte for byte, the picture rendered from ${short(source)}`;
  for (const target of all) {
    target.read = inspect(target);
    const wrong = target.read.wrong ?? unrecorded(name(target), target.read.bytes, target.source);
    if (wrong) problems.push(`${name(target)} ${wrong}`);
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
  const icon = all.find((target) => !target.template);
  const entry = ({ type, size }, body) => unrecorded(`${icns} ${type}`, body, appDrawing(size).source);
  for (const fault of icnsFaults(icnsFile(base), { ...icon.read, file: icon.file }, entry)) {
    problems.push(`${icns} ${fault}`);
  }
  if (problems.length) {
    const count = `${problems.length} icon(s) to fix. The sources are in design/icons: node tools/icons.mjs`;
    return { ok: false, said: [...problems, "", count].join("\n") };
  }
  const count = `${all.length} icons checked, and the ${ICNS_SET.length} pictures of ${basename(icnsFile(base))}`;
  return { ok: true, said: count };
}

/** The check as the command runs it: what it found, on the stream that fits, and the status to end with. */
function check(base) {
  const { ok, said } = report(base);
  if (ok) console.log(said);
  else {
    console.error(said);
    process.exitCode = 1;
  }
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

/**
 * build/icon.icns. Each size is drawn once and the entries of that size share the picture; the
 * 1024 one is icon.png itself, as it was just written. The bytes of each PNG go in as they are.
 */
async function renderIcns(browser) {
  const drawn = new Map([[APP_SIZE, readFileSync(join(root, "build", "icon.png"))]]);
  const entries = [];
  for (const { type, size } of ICNS_SET) {
    if (!drawn.has(size)) {
      const drawing = appDrawing(size);
      drawn.set(size, await rasterize(browser, drawing.source, drawing));
    }
    entries.push({ type, body: drawn.get(size) });
  }
  writeFileSync(icnsFile(), writeIcns(entries));
  const sizes = [...drawn.keys()].sort((one, two) => one - two);
  console.log(`${short(icnsFile())}  ${entries.length} pictures, at ${sizes.join(", ")}`);
}

/** design/icons/rendered.json: every drawing and every picture just made from it, each by its SHA-256. */
function writeRecord() {
  const pictures = {};
  for (const { file } of targets()) pictures[short(file)] = sha256(readFileSync(file));
  for (const { type, body } of readIcns(readFileSync(icnsFile()))) {
    pictures[`${short(icnsFile())} ${type}`] = sha256(body);
  }
  const drawn = Object.fromEntries(drawings().map((source) => [short(source), sha256(readFileSync(source))]));
  writeFileSync(recordFile, `${JSON.stringify({ drawings: drawn, pictures }, null, 2)}\n`);
  console.log(short(recordFile));
}

async function render(browser) {
  for (const target of targets()) {
    mkdirSync(dirname(target.file), { recursive: true });
    writeFileSync(target.file, await rasterize(browser, target.source, target));
    console.log(`${short(target.file)}  ${target.width * target.scale} x ${target.height * target.scale}`);
  }
  await renderIcns(browser);
  writeRecord();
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

/** The sheet of what ships: read back from the files on disk, not from the sources. */
async function sheet(browser) {
  const images = {};
  for (const glyph of GLYPHS) {
    const file = (suffix) => readFileSync(join(root, "resources", "tray", `${glyph}Template${suffix}.png`));
    images[glyph] = { 1: dataUrl("image/png", file("")), 2: dataUrl("image/png", file("@2x")) };
  }
  const icon = dataUrl("image/png", readFileSync(join(root, "build", "icon.png")));
  // The small sizes are the pictures of the .icns themselves, read the way the check reads them.
  const small = [256, 128, 64, 32];
  const entries = readIcns(readFileSync(icnsFile()));
  const pictures = {};
  for (const size of small) {
    const { type } = ICNS_SET.find((one) => one.size === size);
    const { body } = entries.find((entry) => entry.type === type);
    pictures[size] = readPng(body).pixels.toString("base64");
  }
  const ground = (theme) => `
    <div class="ground ${theme}">
      <img src="${icon}" width="${APP_SIZE}" height="${APP_SIZE}" alt="">
      <div class="sizes">
        ${small.map((size) => `<figure><canvas data-size="${size}"></canvas><figcaption>${size}</figcaption></figure>`).join("")}
        <figure><canvas data-size="32" data-times="4"></canvas><figcaption>32, 4 times</figcaption></figure>
      </div>
    </div>`;
  // Painted pixel for pixel, and enlarged by whole pixels: nothing here is left to how a browser
  // chooses to scale an image.
  const script = `
    const pictures = ${JSON.stringify(pictures)};
    for (const target of document.querySelectorAll("canvas[data-size]")) {
      const size = Number(target.dataset.size);
      const times = Number(target.dataset.times || 1);
      const pixels = Uint8ClampedArray.from(atob(pictures[size]), (byte) => byte.charCodeAt(0));
      const plain = Object.assign(document.createElement("canvas"), { width: size, height: size });
      plain.getContext("2d").putImageData(new ImageData(pixels, size, size), 0, 0);
      target.width = size * times;
      target.height = size * times;
      const pen = target.getContext("2d");
      pen.imageSmoothingEnabled = false;
      pen.drawImage(plain, 0, 0, target.width, target.height);
    }
    window.sheetReady = Promise.resolve();`;
  const html = `
    <h1>Ravi Live: the marks</h1>
    <p>Everything here is read from the files that ship, pixel for pixel: the PNGs, and for the small sizes
    of the app icon the pictures inside the .icns. The menu bars are stand-ins: a real one is translucent,
    sets the title in the system's own face and decides the gap beside the glyph.</p>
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
// The command.

/**
 * Whether Node was started with this file, and not with a program that imports it, as the tests
 * do for the check. Both paths are followed to the file itself: a temporary folder on a Mac is
 * reached through a link. Started with no file at all, Node is not running this one.
 */
function startedHere() {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (startedHere()) {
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
}
