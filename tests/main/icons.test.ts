import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { crc32, deflateSync, inflateSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { TRAY_GLYPHS } from "../../src/main/badge.js";
import {
  fromArgb,
  ICNS_SET,
  type IcnsEntry,
  packRuns,
  readIcns,
  toArgb,
  unpackRuns,
  writeIcns,
} from "../../tools/icns.mjs";
import { readPng, smallPng } from "../../tools/small-png.js";

/**
 * The menu-bar glyphs and the app icon are committed pictures, and macOS takes them as they are: a
 * glyph of the wrong size is drawn squashed, a grey in a template image comes out as black, and an
 * .icns it cannot read leaves the app with no icon at all. `tools/icons.mjs --check` is the guard.
 * This runs it on what ships, and proves that it bites: each failure below is a copy of what ships
 * with one thing broken. Most say what is wrong with the picture. The rest are pictures that pass
 * for the icon and are still not the ones rendered from the drawings: those the check knows by
 * the record of the rendering, design/icons/rendered.json. The last three groups are the reader
 * and the writer of the .icns alone.
 */

type Pixel = [number, number, number, number];
type Chunk = { type: string; body: Buffer };

const BLACK: Pixel = [0, 0, 0, 255];
const CLEAR: Pixel = [0, 0, 0, 0];
const PAPER: Pixel = [246, 243, 236, 255];
const SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");

/** A PNG of these chunks, each behind its length and closed by its checksum. */
function pngOf(chunks: Chunk[]): Buffer {
  const written = chunks.map(({ type, body }) => {
    const named = Buffer.concat([Buffer.from(type, "latin1"), body]);
    const size = Buffer.alloc(4);
    size.writeUInt32BE(body.length);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc32(named));
    return Buffer.concat([size, named, sum]);
  });
  return Buffer.concat([SIGNATURE, ...written]);
}

/** The chunks of a sound PNG: to put together again with one thing wrong and every checksum right. */
function chunksOf(file: Buffer): Chunk[] {
  const chunks: Chunk[] = [];
  for (let at = 8; at < file.length; ) {
    const length = file.readUInt32BE(at);
    chunks.push({ type: file.toString("latin1", at + 4, at + 8), body: file.subarray(at + 8, at + 8 + length) });
    at += 12 + length;
  }
  return chunks;
}

/** A sound PNG taken apart: its header, the rows of its picture unpacked, and its end. */
function parts(file: Buffer) {
  const chunks = chunksOf(file);
  const rows = inflateSync(Buffer.concat(chunks.slice(1, -1).map((chunk) => chunk.body)));
  return { header: chunks[0]!, rows, end: chunks.at(-1)! };
}

/** Rows packed again, as the one chunk of pixels of a PNG. */
const packed = (rows: Buffer): Chunk => ({ type: "IDAT", body: deflateSync(rows) });

/** A PNG the way a browser writes one: 8-bit RGBA, one unfiltered row after another. */
function png(width: number, height: number, pixel: (x: number, y: number) => Pixel): Buffer {
  const row = width * 4 + 1;
  const raw = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) raw.set(pixel(x, y), y * row + 1 + x * 4);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  return pngOf([
    { type: "IHDR", body: header },
    { type: "IDAT", body: deflateSync(raw) },
    { type: "IEND", body: Buffer.alloc(0) },
  ]);
}

/** Bytes with the lowest bit of one of them turned: the byte `back` places before the end. */
function bitTurned(bytes: Buffer, back: number): Buffer {
  const turned = Buffer.from(bytes);
  const at = turned.length - back;
  turned.writeUInt8(turned.readUInt8(at) ^ 1, at);
  return turned;
}

/** The pixels of a PNG that ships, which is always of the plain kind. */
function drawn(file: Buffer) {
  const picture = readPng(file);
  if (!picture) throw new Error("not a PNG of the kind the icons are saved as");
  return picture;
}

function check(dir?: string, tool = resolve("tools/icons.mjs")) {
  return spawnSync(process.execPath, [tool, "--check", ...(dir ? [dir] : [])], { encoding: "utf8" });
}

/** What the check says of pictures that are no longer, to the byte, the rendered ones. */
const notRendered = (picture: string, drawing: string) =>
  `${picture} is not, byte for byte, the picture rendered from design/icons/${drawing}`;

describe("the icons that ship", () => {
  /** The copy a test is working on, and every copy it has made. */
  let dir = "";
  const copies: string[] = [];

  /** A copy of the shipped pictures, to break one of. */
  function copy(): string {
    dir = mkdtempSync(join(tmpdir(), "ravi-live-icons-"));
    copies.push(dir);
    cpSync(resolve("resources/tray"), join(dir, "resources", "tray"), { recursive: true });
    cpSync(resolve("build/icon.png"), join(dir, "build", "icon.png"));
    cpSync(resolve("build/icon.icns"), join(dir, "build", "icon.icns"));
    return dir;
  }

  /** A copy in which the entries of the .icns are what `change` makes of the shipped ones. */
  function withEntries(change: (entries: IcnsEntry[]) => IcnsEntry[]): string {
    const file = join(copy(), "build", "icon.icns");
    writeFileSync(file, writeIcns(change(readIcns(readFileSync(file)))));
    return dir;
  }

  /** The shipped entries with the bytes of some of them replaced, by type. */
  const swapIn = (bodies: Record<string, Buffer>) => (entries: IcnsEntry[]) =>
    entries.map(({ type, body }) => ({ type, body: bodies[type] ?? body }));

  const shipped = () => readIcns(readFileSync(resolve("build/icon.icns")));
  const body = (type: string) => shipped().find((entry) => entry.type === type)?.body ?? Buffer.alloc(0);

  /**
   * The pixels of one shipped picture of the .icns, each as `change` leaves it: four bytes a pixel.
   * `was` is the picture before any change, for a change that moves pixels about.
   */
  function redrawn(
    type: string,
    change: (pixel: Pixel, x: number, y: number, was: (x: number, y: number) => Pixel) => Pixel,
  ): Buffer {
    const { size = 0, argb } = ICNS_SET.find((one) => one.type === type) ?? {};
    const before = Buffer.from(argb ? fromArgb(body(type), size) : drawn(body(type)).pixels);
    const inside = (at: number) => at >= 0 && at < size;
    const was = (x: number, y: number): Pixel =>
      inside(x) && inside(y) ? ([...before.subarray((y * size + x) * 4, (y * size + x + 1) * 4)] as Pixel) : CLEAR;
    const pixels = Buffer.alloc(before.length);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) pixels.set(change(was(x, y), x, y, was), (y * size + x) * 4);
    }
    return pixels;
  }

  /** Those pixels as a PNG entry: the picture a PNG of the .icns would hold if it had been drawn so. */
  const asPng = (pixels: Buffer) => {
    const size = Math.sqrt(pixels.length / 4);
    return png(size, size, (x, y) => [...pixels.subarray((y * size + x) * 4, (y * size + x + 1) * 4)] as Pixel);
  };

  /** Whether x, y is in one of these blocks, each given as left, top, width, height. */
  const within = (x: number, y: number, blocks: number[][]) =>
    blocks.some(
      ([left = 0, top = 0, wide = 0, tall = 0]) => x >= left && x < left + wide && y >= top && y < top + tall,
    );

  /** One shipped PNG with blocks of paper painted on it: the same icon, redrawn a little. */
  function repainted(from: Buffer, blocks: number[][]): Buffer {
    const { width, height, pixels } = drawn(from);
    return png(width, height, (x, y) => {
      const at = (y * width + x) * 4;
      return within(x, y, blocks)
        ? PAPER
        : [pixels[at] ?? 0, pixels[at + 1] ?? 0, pixels[at + 2] ?? 0, pixels[at + 3] ?? 0];
    });
  }

  /**
   * The tool, its drawings and their record, and the pictures, all copied out: the one place where
   * a drawing can be changed, since the tool reads the drawings that lie beside it.
   */
  function wholeCopy(): { tool: string; drawings: string } {
    copy();
    cpSync(resolve("tools/icons.mjs"), join(dir, "tools", "icons.mjs"));
    cpSync(resolve("tools/icns.mjs"), join(dir, "tools", "icns.mjs"));
    cpSync(resolve("design/icons"), join(dir, "design", "icons"), { recursive: true });
    return { tool: join(dir, "tools", "icons.mjs"), drawings: join(dir, "design", "icons") };
  }

  afterEach(() => {
    for (const made of copies.splice(0)) rmSync(made, { recursive: true, force: true });
    dir = "";
  });

  it("pass the check", () => {
    const run = check();
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
  });

  it("pass it as a copy too, so the failures below are about what was broken", () => {
    expect(check(copy()).status).toBe(0);
  });

  it("hold both sizes of every glyph the menu bar asks for", () => {
    const missing = TRAY_GLYPHS.flatMap((glyph) => [`${glyph}Template.png`, `${glyph}Template@2x.png`]).filter(
      (file) => !existsSync(resolve("resources/tray", file)),
    );
    expect(missing).toEqual([]);
  });

  it("fail when a glyph has the wrong size", () => {
    const tray = join(copy(), "resources", "tray");
    cpSync(join(tray, "idleTemplate@2x.png"), join(tray, "idleTemplate.png"));
    const run = check(dir);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("idleTemplate.png is 44 x 36, must be 22 x 18");
  });

  it("fail when a glyph holds a pixel that is not pure black", () => {
    const grey: Pixel = [40, 40, 40, 255];
    const file = join(copy(), "resources", "tray", "callTemplate.png");
    writeFileSync(
      file,
      png(22, 18, (x, y) => (x === 3 && y === 2 ? grey : x > 4 && x < 9 ? BLACK : CLEAR)),
    );
    const run = check(dir);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(
      "callTemplate.png holds a pixel that is not pure black at 3, 2: rgba(40, 40, 40, 255)",
    );
  });

  it("fail when a glyph is blank, or the app icon fills its corners", () => {
    writeFileSync(
      join(copy(), "resources", "tray", "mutedTemplate@2x.png"),
      png(44, 36, () => CLEAR),
    );
    writeFileSync(
      join(dir, "build", "icon.png"),
      png(1024, 1024, () => BLACK),
    );
    const run = check(dir);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("mutedTemplate@2x.png is empty");
    expect(run.stderr).toContain("icon.png is not transparent at its corners");
  });

  it("fail when a straight stroke of a glyph is off the pixel grid", () => {
    // The brackets the way a stroke of 1.5 points lands on a 1x screen: a whole pixel, then half a one.
    const soft = (x: number, y: number): Pixel => {
      if (y < 2 || y > 15) return CLEAR;
      if (x === 2 || x === 19) return BLACK;
      return x === 3 || x === 18 ? [0, 0, 0, 128] : CLEAR;
    };
    writeFileSync(join(copy(), "resources", "tray", "idleTemplate.png"), png(22, 18, soft));
    const run = check(dir);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("idleTemplate.png has a blurred edge: column 3 holds 14 half-covered pixels");
  });

  it("fail when the two files of a glyph are not one drawing", () => {
    const tray = join(copy(), "resources", "tray");
    cpSync(join(tray, "attentionTemplate@2x.png"), join(tray, "idleTemplate@2x.png"));
    const run = check(dir);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("idleTemplate@2x.png is not the drawing of idleTemplate.png: they part at 7, 2");
  });

  it("fail when two glyphs are the same picture", () => {
    const tray = join(copy(), "resources", "tray");
    cpSync(join(tray, "callTemplate.png"), join(tray, "mutedTemplate.png"));
    cpSync(join(tray, "callTemplate@2x.png"), join(tray, "mutedTemplate@2x.png"));
    const run = check(dir);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("mutedTemplate.png is the same picture as callTemplate.png");
    expect(run.stderr).toContain("mutedTemplate@2x.png is the same picture as callTemplate@2x.png");
  });

  it("fail when a glyph is too faint to be seen, or runs into its margin", () => {
    const tray = join(copy(), "resources", "tray");
    writeFileSync(
      join(tray, "callTemplate.png"),
      png(22, 18, (x, y) => (x > 1 && x < 20 && y > 1 && y < 16 ? [0, 0, 0, 1] : CLEAR)),
    );
    writeFileSync(
      join(tray, "linkTemplate@2x.png"),
      png(44, 36, () => BLACK),
    );
    const run = check(dir);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("callTemplate.png is too faint to be seen: 1.0 square points of ink");
    expect(run.stderr).toContain("linkTemplate@2x.png has ink at 0, 0, in the margin of 1 point");
  });

  it("fail when the app icon reaches its border, or its tile is off the macOS grid", () => {
    const grey: Pixel = [40, 40, 40, 255];
    const file = join(copy(), "build", "icon.png");
    // Clear at the four corners and nowhere else: what the corners alone would let through.
    const corner = (x: number, y: number) => (x === 0 || x === 1023) && (y === 0 || y === 1023);
    writeFileSync(
      file,
      png(1024, 1024, (x, y) => (corner(x, y) ? CLEAR : grey)),
    );
    const bled = check(dir);
    expect(bled.status).toBe(1);
    expect(bled.stderr).toContain("icon.png is not transparent along its border");

    const inside = (at: number) => at >= 64 && at < 960;
    writeFileSync(
      file,
      png(1024, 1024, (x, y) => (inside(x) && inside(y) ? grey : CLEAR)),
    );
    const large = check(dir);
    expect(large.status).toBe(1);
    expect(large.stderr).toContain("icon.png has its tile from 64, 64 to 960, 960");
  });

  it("fail when the .icns is missing, or cut short", () => {
    const file = join(copy(), "build", "icon.icns");
    const whole = readFileSync(file);
    writeFileSync(file, whole.subarray(0, 5000));
    const cut = check(dir);
    expect(cut.status).toBe(1);
    expect(cut.stderr).toContain(`build/icon.icns is cut short: it holds 5000 of its ${whole.length} bytes`);

    rmSync(file);
    const gone = check(dir);
    expect(gone.status).toBe(1);
    expect(gone.stderr).toContain("build/icon.icns cannot be read (ENOENT");
  });

  it("fail when a picture of the .icns is not the size its type promises", () => {
    const run = check(withEntries(swapIn({ ic07: body("ic08") })));
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("build/icon.icns ic07 is 256 x 256, must be 128 x 128");
  });

  it("fail when two entries of the .icns have changed places, or each holds the other's bytes", () => {
    const moved = check(
      withEntries((entries) => {
        const types = entries.map(({ type }) => type);
        const [one, two] = [types.indexOf("ic07"), types.indexOf("ic08")];
        return entries.map((entry, index) => (index === one ? entries[two] : index === two ? entries[one] : entry)!);
      }),
    );
    expect(moved.status).toBe(1);
    expect(moved.stderr).toContain("build/icon.icns holds ic08 where ic07 goes");

    // Both are 32 px, but one is packed ARGB and the other a PNG.
    const crossed = check(withEntries(swapIn({ ic05: body("ic11"), ic11: body("ic05") })));
    expect(crossed.status).toBe(1);
    expect(crossed.stderr).toContain(
      'build/icon.icns ic05 is not a 32 x 32 ARGB picture: it does not begin with "ARGB"',
    );
    expect(crossed.stderr).toContain("build/icon.icns ic11 cannot be read (not a PNG)");
  });

  it("fail when the .icns lacks an entry, or holds one too many", () => {
    const less = check(withEntries((entries) => entries.filter(({ type }) => type !== "ic12")));
    expect(less.status).toBe(1);
    expect(less.stderr).toContain("build/icon.icns has no ic12");

    const more = check(withEntries((entries) => [...entries, { type: "icp4", body: body("ic11") }, entries[0]!]));
    expect(more.status).toBe(1);
    expect(more.stderr).toContain("build/icon.icns holds icp4, which is not one of the set");
    expect(more.stderr).toContain("build/icon.icns holds ic04 twice");
  });

  it("fail when an ARGB picture of the .icns does not unpack to its size", () => {
    const short = check(withEntries(swapIn({ ic04: body("ic04").subarray(0, -4) })));
    expect(short.status).toBe(1);
    expect(short.stderr).toContain("build/icon.icns ic04 is not a 16 x 16 ARGB picture: its blue channel ends");

    const large = check(withEntries(swapIn({ ic04: body("ic05") })));
    expect(large.status).toBe(1);
    expect(large.stderr).toContain(
      "build/icon.icns ic04 is not a 16 x 16 ARGB picture: its alpha channel holds a block of",
    );
  });

  it("fail when the .icns holds a stale picture", () => {
    // icon.png drawn again, with its first bar a little taller at both ends, and the .icns left as it was.
    const taller = [
      [384, 432, 64, 16],
      [384, 576, 64, 16],
    ];
    writeFileSync(join(copy(), "build", "icon.png"), repainted(readFileSync(resolve("build/icon.png")), taller));
    const older = check(dir);
    expect(older.status).toBe(1);
    expect(older.stderr).toBe(
      `${notRendered("build/icon.png", "app.svg")}\n` +
        "build/icon.icns ic10 is not the picture of icon.png: they part at 384, 432\n" +
        "\n2 icon(s) to fix. The sources are in design/icons: node tools/icons.mjs\n",
    );

    // The same bar, in one of the smaller pictures only: no longer the big drawing, nor its twin.
    const one = repainted(body("ic07"), [
      [48, 54, 8, 2],
      [48, 72, 8, 2],
    ]);
    const two = repainted(body("ic13"), [
      [96, 108, 16, 4],
      [96, 144, 16, 4],
    ]);
    const again = check(withEntries(swapIn({ ic07: one, ic13: two })));
    expect(again.status).toBe(1);
    expect(again.stderr).toContain("build/icon.icns ic07 is not the drawing of ic10 made smaller: they part at 48, 54");
    expect(again.stderr).toContain("build/icon.icns ic13 is not the picture of ic08: they part at 96, 108");
  });

  it("fail when a smaller picture is the big one in another colour", () => {
    // Redder by 40, which is all it took to pass when a smaller picture could be 96 from the big one anywhere.
    const redder = ([red, green, blue, opaque]: Pixel): Pixel => [
      opaque ? Math.min(255, red + 40) : red,
      green,
      blue,
      opaque,
    ];
    const small = redrawn("ic05", redder);
    const run = check(
      withEntries(swapIn({ ic05: toArgb(small), ic11: asPng(small), ic12: asPng(redrawn("ic12", redder)) })),
    );
    expect(run.status).toBe(1);
    // Both 32 px pictures alike: they are each other's picture still, and not the big drawing's.
    expect(run.stderr).toContain("build/icon.icns ic05 is not the drawing of ic10 made smaller: they part at 6, 6");
    expect(run.stderr).not.toContain("ic11 is not the picture of ic05");
    expect(run.stderr).toContain("build/icon.icns ic12 is not the drawing of ic10 made smaller: they part at 11, 11");
  });

  it("fail when the 16 px picture is the big drawing made smaller, its three bars run into one", () => {
    const fused = drawn(smallPng(readFileSync(resolve("build/icon.png")), 16));
    const run = check(withEntries(swapIn({ ic04: toArgb(fused.pixels) })));
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(
      "build/icon.icns ic04 has a pixel that is neither paper nor ink at 7, 6: a stroke of its mark is off the pixel grid",
    );
  });

  it("fail when a bar is missing from a picture of the .icns", () => {
    const { pixels } = drawn(body("ic11"));
    // The middle bar of the 32 px drawing, painted over with the ink beside it.
    for (let y = 11; y < 21; y++) {
      for (let x = 15; x < 17; x++) pixels.copyWithin((y * 32 + x) * 4, (y * 32 + 14) * 4, (y * 32 + 15) * 4);
    }
    const run = check(withEntries(swapIn({ ic05: toArgb(pixels) })));
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(
      "build/icon.icns ic05 shows 4 strokes, where a bracket, three bars and a bracket are 5",
    );
  });

  it("fail when the 16 px picture shows another mark than the big one", () => {
    // Left and right exchanged inside the tile: the bars stand middling, tallest, shortest.
    const mirrored = redrawn("ic04", (pixel, x, y, was) => (x >= 1 && x < 14 ? was(14 - x, y) : pixel));
    const turned = check(withEntries(swapIn({ ic04: toArgb(mirrored) })));
    expect(turned.status).toBe(1);
    expect(turned.stderr).toContain(
      "build/icon.icns ic04 has bars 5, 7 and 3 px tall between brackets of 9: the first is the shortest, the second the tallest",
    );

    // Five posts of one height where the brackets and the bars were: a row through them still crosses five strokes.
    const mark = (at: number) => at >= 3 && at < 12;
    const posts = redrawn("ic04", (pixel, x, y, was) => (mark(x) && mark(y) ? (x % 2 ? PAPER : was(2, y)) : pixel));
    const plain = check(withEntries(swapIn({ ic04: toArgb(posts) })));
    expect(plain.status).toBe(1);
    expect(plain.stderr).toContain(
      "build/icon.icns ic04 begins with a stroke that is not a square bracket open towards the bars, from 3, 3 to 4, 12",
    );

    // One pixel off the top of the middle bar.
    const short = redrawn("ic04", (pixel, x, y, was) => (x === 7 && y === 4 ? was(6, 4) : pixel));
    const uneven = check(withEntries(swapIn({ ic04: toArgb(short) })));
    expect(uneven.status).toBe(1);
    expect(uneven.stderr).toContain(
      "build/icon.icns ic04 has its second bar off the mid-line of its brackets: it runs from row 5 to 11, and they from 3 to 12",
    );
  });

  it("fail when a picture passes for the icon and is not the one that was rendered", () => {
    // The whole 16 px picture a pixel lower and to the right: as near the macOS grid as where it was drawn.
    const moved = redrawn("ic04", (_, x, y, was) => was(x - 1, y - 1));
    const lower = check(withEntries(swapIn({ ic04: toArgb(moved) })));
    expect(lower.status).toBe(1);
    expect(lower.stderr).toBe(
      `${notRendered("build/icon.icns ic04", "app@16.svg")}\n` +
        "\n1 icon(s) to fix. The sources are in design/icons: node tools/icons.mjs\n",
    );

    // Its tile in green. And its red and blue exchanged, which takes the paper along.
    const green = redrawn("ic04", (pixel) => (pixel[3] === 255 && pixel[0] < 110 ? [0, 200, 0, 255] : pixel));
    const painted = check(withEntries(swapIn({ ic04: toArgb(green) })));
    expect(painted.status).toBe(1);
    expect(painted.stderr).toContain(notRendered("build/icon.icns ic04", "app@16.svg"));
    const exchanged = redrawn("ic04", ([red, grn, blue, opaque]) => [blue, grn, red, opaque]);
    const cold = check(withEntries(swapIn({ ic04: toArgb(exchanged) })));
    expect(cold.status).toBe(1);
    expect(cold.stderr).toContain(notRendered("build/icon.icns ic04", "app@16.svg"));
    expect(cold.stderr).toContain(
      "build/icon.icns ic04 has paper of rgb(236, 243, 246), where ic10 has rgb(246, 243, 236)",
    );
  });

  it("fail when a picture is the same pixels in other bytes, or a byte of a clear pixel has changed", () => {
    // icon.png and the 1024 picture of the .icns: the same rows of pixels, packed again by another hand.
    const icon = readFileSync(resolve("build/icon.png"));
    const { header, rows, end } = parts(icon);
    const again = pngOf([header, packed(rows), end]);
    expect(again.equals(icon)).toBe(false);
    writeFileSync(join(withEntries(swapIn({ ic10: again })), "build", "icon.png"), again);
    const other = check(dir);
    expect(other.status).toBe(1);
    expect(other.stderr).toBe(
      `${notRendered("build/icon.png", "app.svg")}\n` +
        `${notRendered("build/icon.icns ic10", "app.svg")}\n` +
        "\n2 icon(s) to fix. The sources are in design/icons: node tools/icons.mjs\n",
    );

    // The last byte of ic05 is the blue of a clear pixel: nothing on the screen changes with it.
    const unseen = check(withEntries(swapIn({ ic05: bitTurned(body("ic05"), 1) })));
    expect(unseen.status).toBe(1);
    expect(unseen.stderr).toContain(notRendered("build/icon.icns ic05", "app@32.svg"));
  });

  it("fail when a drawing has changed since it was rendered, or the record of the rendering is gone", () => {
    const { tool, drawings } = wholeCopy();
    expect(check(undefined, tool).status).toBe(0);

    // The first bar of the 16 px drawing made as tall as the middle one, and nothing rendered again.
    const drawing = join(drawings, "app@16.svg");
    const before = readFileSync(drawing, "utf8");
    expect(before).toContain("M5 6h1v3H5z");
    writeFileSync(drawing, before.replace("M5 6h1v3H5z", "M5 4h1v7H5z"));
    const changed = check(undefined, tool);
    expect(changed.status).toBe(1);
    expect(changed.stderr).toBe(
      "design/icons/app@16.svg has changed since its pictures were rendered\n" +
        "\n1 icon(s) to fix. The sources are in design/icons: node tools/icons.mjs\n",
    );

    rmSync(join(drawings, "rendered.json"));
    const lost = check(undefined, tool);
    expect(lost.status).toBe(1);
    expect(lost.stderr).toContain("design/icons/rendered.json cannot be read (ENOENT");
  });

  it("fail when a drawing for one size is taken away, or one is added, and nothing is rendered again", () => {
    // Either way a picture would now be rendered from another drawing, and every file that is left is as it was.
    const { tool, drawings } = wholeCopy();
    rmSync(join(drawings, "tray", "idle@1x.svg"));
    cpSync(join(drawings, "app@32.svg"), join(drawings, "app@64.svg"));
    const run = check(undefined, tool);
    expect(run.status).toBe(1);
    expect(run.stderr).toBe(
      "design/icons/app@64.svg is new: nothing has been rendered from it\n" +
        "design/icons/tray/idle@1x.svg is gone, and pictures were rendered from it\n" +
        "\n2 icon(s) to fix. The sources are in design/icons: node tools/icons.mjs\n",
    );
  });

  it("fail when a PNG is damaged, though its pixels can still be had", () => {
    // One bit of the checksum that closes the last chunk of pixels: the 12 bytes after it are the end.
    const flipped = bitTurned(body("ic07"), 13);
    // The end and the last checksum before it cut off, inside an entry that is whole.
    const cut = body("ic12").subarray(0, -16);
    const run = check(
      withEntries(
        swapIn({
          ic07: flipped,
          ic12: cut,
          ic08: pngOf(chunksOf(body("ic08")).slice(0, -1)),
          ic09: Buffer.concat([body("ic09"), Buffer.alloc(40)]),
        }),
      ),
    );
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("build/icon.icns ic07 cannot be read (its IDAT chunk does not match its checksum)");
    expect(run.stderr).toContain("build/icon.icns ic12 cannot be read (its IDAT chunk runs past its end)");
    expect(run.stderr).toContain("build/icon.icns ic08 cannot be read (it has no end: no IEND chunk closes it)");
    expect(run.stderr).toContain("build/icon.icns ic09 cannot be read (it goes on after its end)");
  });

  it("fail when a PNG is whole, with every checksum right, and not one this tool writes", () => {
    // A gamma of 1.0 declared: the same pixels, and a reader that honours it shows them far lighter.
    const small = parts(body("ic11"));
    const gamma = Buffer.alloc(4);
    gamma.writeUInt32BE(100000);
    const lighter = pngOf([small.header, { type: "gAMA", body: gamma }, packed(small.rows), small.end]);
    // A header that names a way of compressing PNG does not have.
    const large = parts(body("ic07"));
    const method = Buffer.from(large.header.body);
    method[10] = 1;
    const unknown = pngOf([{ type: "IHDR", body: method }, packed(large.rows), large.end]);
    const tray = join(withEntries(swapIn({ ic11: lighter, ic07: unknown })), "resources", "tray");
    // A glyph of 22 x 18 with its last row gone, and one whose first row names a filter no reader knows.
    const idle = parts(readFileSync(join(tray, "idleTemplate.png")));
    writeFileSync(join(tray, "idleTemplate.png"), pngOf([idle.header, packed(idle.rows.subarray(0, -89)), idle.end]));
    const call = parts(readFileSync(join(tray, "callTemplate.png")));
    call.rows[0] = 9;
    writeFileSync(join(tray, "callTemplate.png"), pngOf([call.header, packed(call.rows), call.end]));

    const run = check(dir);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(
      "build/icon.icns ic11 cannot be read (it holds a gAMA chunk, where a picture drawn here is its header, its pixels and its end)",
    );
    expect(run.stderr).toContain(
      "build/icon.icns ic07 cannot be read (its header names a way of packing that PNG does not have)",
    );
    expect(run.stderr).toContain(
      "resources/tray/idleTemplate.png cannot be read (it unpacks to 1513 bytes, where 22 x 18 pixels are 1602)",
    );
    expect(run.stderr).toContain(
      "resources/tray/callTemplate.png cannot be read (its row 0 is packed in a way that PNG does not have)",
    );
  });
});

describe("an .icns file", () => {
  const entries: IcnsEntry[] = [
    { type: "ic07", body: Buffer.from("one") },
    { type: "ic12", body: Buffer.alloc(0) },
    { type: "ic04", body: Buffer.from([0, 255, 128]) },
  ];

  it("is its name, its length, and each entry behind its type and its own length", () => {
    const file = writeIcns([{ type: "ic04", body: Buffer.from([1, 2, 3]) }]);
    expect(file.toString("hex")).toBe("69636e73" + "00000013" + "69633034" + "0000000b" + "010203");
  });

  it("comes back as it was written", () => {
    expect(readIcns(writeIcns(entries))).toEqual(entries);
    expect(readIcns(writeIcns([]))).toEqual([]);
  });

  it("ships as the ten pictures of the set, in order, and is written back byte for byte", () => {
    const file = readFileSync(resolve("build/icon.icns"));
    const read = readIcns(file);
    expect(read.map(({ type }) => type)).toEqual(ICNS_SET.map(({ type }) => type));
    expect(read.map(({ type }) => type).join(" ")).toBe("ic04 ic05 ic07 ic08 ic09 ic10 ic11 ic12 ic13 ic14");
    expect(writeIcns(read).equals(file)).toBe(true);
    for (const [index, { size, argb }] of ICNS_SET.entries()) {
      const { body } = read[index]!;
      if (argb) expect(fromArgb(body, size)).toHaveLength(size * size * 4);
      else expect([body.readUInt32BE(16), body.readUInt32BE(20)]).toEqual([size, size]);
    }
  });

  it("is refused when it is not whole", () => {
    const whole = writeIcns(entries);
    expect(() => readIcns(Buffer.from("not an icon"))).toThrow("is not an .icns file");
    expect(() => readIcns(whole.subarray(0, 6))).toThrow("is not an .icns file");
    expect(() => readIcns(whole.subarray(0, 20))).toThrow(`is cut short: it holds 20 of its ${whole.length} bytes`);
    expect(() => readIcns(Buffer.concat([whole, Buffer.alloc(5)]))).toThrow("has 5 bytes after its end");
  });

  it("is refused when an entry does not fit in it", () => {
    const file = (length: number, ...parts: Buffer[]) => {
      const head = Buffer.alloc(8);
      head.write("icns", "latin1");
      head.writeUInt32BE(length, 4);
      return Buffer.concat([head, ...parts]);
    };
    const entry = (type: string, length: number, bytes: number) => {
      const head = Buffer.alloc(8 + bytes);
      head.write(type, "latin1");
      head.writeUInt32BE(length, 4);
      return head;
    };
    expect(() => readIcns(file(26, entry("ic07", 100, 10)))).toThrow(
      "holds an entry ic07 of 100 bytes at byte 8, 82 past its end",
    );
    // An entry that says it is shorter than its own head: a reader that believed it would never get past it.
    expect(() => readIcns(file(16, entry("ic07", 0, 0)))).toThrow(
      "holds an entry ic07 of 0 bytes, less than its own head",
    );
    expect(() => readIcns(file(21, entry("ic07", 8, 0), Buffer.from("ic08!")))).toThrow(
      "ends inside the head of an entry, at byte 16",
    );
  });
});

describe("a channel packed in runs", () => {
  const bytes = (hex: string) => Buffer.from(hex.replaceAll(" ", ""), "hex");
  const unpacked = (packed: Buffer, count: number) => unpackRuns(packed, 0, count);

  it("is the example the format is described with, both ways", () => {
    const plain = bytes("01 02 02 03 03 03 04 04 04 04 05 05 05 05 05");
    const packed = bytes("02 01 02 02 80 03 81 04 82 05");
    expect(packRuns(plain)).toEqual(packed);
    expect(unpacked(packed, 15)).toEqual({ bytes: plain, next: 10 });
  });

  it("is nothing when there is nothing", () => {
    expect(packRuns(Buffer.alloc(0))).toEqual(Buffer.alloc(0));
    expect(unpacked(Buffer.alloc(0), 0)).toEqual({ bytes: Buffer.alloc(0), next: 0 });
  });

  it("keeps bytes that never repeat as they are, 128 to a block", () => {
    const plain = Buffer.from(Array.from({ length: 300 }, (_, index) => index % 256));
    const packed = packRuns(plain);
    expect(packed).toHaveLength(300 + 3);
    expect([packed[0], packed[129], packed[258]]).toEqual([127, 127, 43]);
    expect(packed.subarray(1, 129)).toEqual(plain.subarray(0, 128));
    expect(packed.subarray(259)).toEqual(plain.subarray(256));
    expect(unpacked(packed, 300)).toEqual({ bytes: plain, next: 303 });
  });

  it("cuts a long run into runs of 130", () => {
    const packed = packRuns(Buffer.alloc(1000, 7));
    expect(packed).toEqual(bytes(`${"ff 07 ".repeat(7)} d7 07`));
    expect(unpacked(packed, 1000).bytes).toEqual(Buffer.alloc(1000, 7));
  });

  it("writes what is left of a long run plain when it is under three", () => {
    expect(packRuns(Buffer.alloc(130, 9))).toEqual(bytes("ff 09"));
    expect(packRuns(Buffer.alloc(131, 9))).toEqual(bytes("ff 09 00 09"));
    expect(packRuns(Buffer.alloc(132, 9))).toEqual(bytes("ff 09 01 09 09"));
    expect(packRuns(Buffer.alloc(133, 9))).toEqual(bytes("ff 09 80 09"));
  });

  it("does not take two alike for a run, and finds a run between plain bytes", () => {
    expect(packRuns(bytes("01 01 02 02 03 03"))).toEqual(bytes("05 01 01 02 02 03 03"));
    expect(packRuns(bytes("01 02 09 09 09 03"))).toEqual(bytes("01 01 02 80 09 00 03"));
    expect(packRuns(bytes("05"))).toEqual(bytes("00 05"));
  });

  it("comes back as it was, whatever the mix of runs and plain bytes", () => {
    // Runs of 1 to 300 bytes of values that sometimes repeat from one run to the next.
    let seed = 20261201;
    const next = (below: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * below);
    };
    const parts: Buffer[] = [];
    for (let run = 0; run < 400; run++) parts.push(Buffer.alloc(next(4) ? 1 + next(4) : 1 + next(300), next(5)));
    const plain = Buffer.concat(parts);
    const packed = packRuns(plain);
    expect(unpacked(packed, plain.length)).toEqual({ bytes: plain, next: packed.length });
  });

  it("is read from where it begins, up to where the next one does", () => {
    const two = Buffer.concat([packRuns(bytes("01 02 03")), packRuns(bytes("07 07 07 07"))]);
    const first = unpackRuns(two, 0, 3);
    expect(first).toEqual({ bytes: bytes("01 02 03"), next: 4 });
    expect(unpackRuns(two, first.next, 4)).toEqual({ bytes: bytes("07 07 07 07"), next: 6 });
  });

  it("is refused when it ends early, or a block runs past its end", () => {
    expect(() => unpacked(bytes("80 07"), 8)).toThrow("ends after 3 of its 8 bytes");
    expect(() => unpacked(bytes("02 01 02"), 3)).toThrow("ends inside a block, at byte 0 of its 3");
    expect(() => unpacked(bytes("00 01 80"), 4)).toThrow("ends inside a block, at byte 1 of its 4");
    expect(() => unpacked(bytes("81 07"), 3)).toThrow("holds a block of 4 bytes at byte 0 of its 3");
    expect(() => unpacked(bytes("00 01 01 02 03"), 2)).toThrow("holds a block of 2 bytes at byte 1 of its 2");
  });
});

describe("an ARGB picture", () => {
  // Two pixels a side, every byte its own value: red, green, blue, and how opaque.
  const pixels = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);

  it("is the letters ARGB, then all the alpha, the red, the green and the blue", () => {
    const body = toArgb(pixels);
    expect(body.subarray(0, 4).toString("latin1")).toBe("ARGB");
    expect([...body.subarray(4)]).toEqual([
      ...[3, 4, 8, 12, 16],
      ...[3, 1, 5, 9, 13],
      ...[3, 2, 6, 10, 14],
      ...[3, 3, 7, 11, 15],
    ]);
  });

  it("comes back as it was written", () => {
    expect(fromArgb(toArgb(pixels), 2)).toEqual(pixels);
    // A clear picture is nothing but runs: at 32 px, eight of them to a channel of 1024 bytes.
    const clear = Buffer.alloc(32 * 32 * 4);
    expect(toArgb(clear)).toHaveLength(4 + 4 * 2 * 8);
    expect(fromArgb(toArgb(clear), 32)).toEqual(clear);
  });

  it("is refused when it is not the size asked for", () => {
    const body = toArgb(pixels);
    expect(() => fromArgb(body.subarray(4), 2)).toThrow('it does not begin with "ARGB"');
    expect(() => fromArgb(body.subarray(0, -2), 2)).toThrow("its blue channel ends inside a block, at byte 0 of its 4");
    expect(() => fromArgb(body.subarray(0, 9), 2)).toThrow("its red channel ends after 0 of its 4 bytes");
    expect(() => fromArgb(Buffer.concat([body, Buffer.alloc(1)]), 2)).toThrow("it has 1 byte after its blue channel");
    expect(() => fromArgb(body, 1)).toThrow("its alpha channel holds a block of 4 bytes at byte 0 of its 1");
    // Read as a larger picture, the alpha runs on into the red and the green.
    expect(() => fromArgb(body, 3)).toThrow("its alpha channel holds a block of 4 bytes at byte 8 of its 9");
  });
});
