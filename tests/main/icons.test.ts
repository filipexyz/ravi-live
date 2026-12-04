import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { crc32, deflateSync, inflateSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { TRAY_GLYPHS } from "../../src/main/badge.js";
import { ICNS_SET, type IcnsEntry, readIcns, writeIcns } from "../../tools/icns.mjs";
import { report } from "../../tools/icons.mjs";
import { readPng, smallPng } from "../../tools/small-png.js";

/**
 * The menu-bar glyphs and the app icon are committed pictures, and macOS takes them as they are: a
 * glyph of the wrong size is drawn squashed, a grey in a template image comes out as black, and an
 * .icns it cannot read leaves the app with no icon at all. `tools/icons.mjs --check` is the guard.
 * This runs it on what ships, and proves that it bites: each failure below is a copy of what ships
 * with one thing broken. Most say what is wrong with the picture. The rest are pictures that pass
 * for the icon and are still not the ones rendered from the drawings: those the check knows by
 * the record of the rendering, design/icons/rendered.json. The last group is the reader and the
 * writer of the .icns alone.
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

/** The check as `bun run icons:check` starts it, a process of its own: its status and what it printed. */
function command(dir?: string, tool = resolve("tools/icons.mjs")) {
  return spawnSync(process.execPath, [tool, "--check", ...(dir ? [dir] : [])], { encoding: "utf8" });
}

/**
 * The check of the pictures under `dir`, run in this process: the status the command would end
 * with and what it would print. Starting the command for every broken copy took most of the time
 * these tests took. A case below holds the two to each other.
 */
function check(dir: string) {
  const { ok, said } = report(dir);
  return { status: ok ? 0 : 1, stdout: ok ? `${said}\n` : "", stderr: ok ? "" : `${said}\n` };
}

/** The line that ends what the check says when so many things are wrong. */
const toFix = (count: number) => `\n${count} icon(s) to fix. The sources are in design/icons: node tools/icons.mjs\n`;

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
   * One shipped picture of the .icns with each pixel as `change` leaves it: the PNG the entry
   * would hold if it had been drawn so. `was` is the picture before any change, for a change that
   * moves pixels about.
   */
  function redrawn(
    type: string,
    change: (pixel: Pixel, x: number, y: number, was: (x: number, y: number) => Pixel) => Pixel,
  ): Buffer {
    const { width: size, pixels: before } = drawn(body(type));
    const inside = (at: number) => at >= 0 && at < size;
    const was = (x: number, y: number): Pixel =>
      inside(x) && inside(y) ? ([...before.subarray((y * size + x) * 4, (y * size + x + 1) * 4)] as Pixel) : CLEAR;
    return png(size, size, (x, y) => change(was(x, y), x, y, was));
  }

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
   * a drawing can be changed, since the tool reads the drawings that lie beside it. The copy is
   * started as a command.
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
    const run = command();
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout).toBe("11 icons checked, and the 8 pictures of icon.icns\n");
  });

  it("pass it as a copy too, so the failures below are about what was broken", () => {
    expect(check(copy())).toEqual({
      status: 0,
      stdout: "11 icons checked, and the 8 pictures of icon.icns\n",
      stderr: "",
    });
  });

  it("fail the command as they fail the check run in this process: the same status, the same words", () => {
    const tray = join(copy(), "resources", "tray");
    cpSync(join(tray, "idleTemplate@2x.png"), join(tray, "idleTemplate.png"));
    const run = command(dir);
    expect(run.status).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toBe(`resources/tray/idleTemplate.png is 44 x 36, must be 22 x 18\n${toFix(1)}`);
    expect(check(dir)).toEqual({ status: run.status, stdout: run.stdout, stderr: run.stderr });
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

  it("fail when a picture of the .icns is not a PNG, or not the size its type promises", () => {
    // A picture in another coding: the first bytes of a JPEG 2000, which the reader in Pillow takes
    // in an .icns as it takes a PNG.
    const other = check(withEntries(swapIn({ ic11: Buffer.from("0000000c6a5020200d0a870a", "hex") })));
    expect(other.status).toBe(1);
    expect(other.stderr).toBe(`build/icon.icns ic11 cannot be read (not a PNG)\n${toFix(1)}`);

    // The bytes of ic08 where ic07 goes. That is all there is to say: where they belong, in ic08
    // and in ic13, the same bytes are still a sound picture of 256 px.
    const run = check(withEntries(swapIn({ ic07: body("ic08") })));
    expect(run.status).toBe(1);
    expect(run.stderr).toBe(`build/icon.icns ic07 is 256 x 256, must be 128 x 128\n${toFix(1)}`);
  });

  it("fail when two entries of the .icns have changed places", () => {
    const moved = check(
      withEntries((entries) => {
        const types = entries.map(({ type }) => type);
        const [one, two] = [types.indexOf("ic07"), types.indexOf("ic08")];
        return entries.map((entry, index) => (index === one ? entries[two] : index === two ? entries[one] : entry)!);
      }),
    );
    expect(moved.status).toBe(1);
    expect(moved.stderr).toBe(`build/icon.icns holds ic08 where ic07 goes\n${toFix(1)}`);
  });

  it("fail when the .icns lacks an entry, or holds one too many", () => {
    const less = check(withEntries((entries) => entries.filter(({ type }) => type !== "ic12")));
    expect(less.status).toBe(1);
    expect(less.stderr).toContain("build/icon.icns has no ic12");

    const more = check(withEntries((entries) => [...entries, { type: "icp6", body: body("ic12") }, entries[0]!]));
    expect(more.status).toBe(1);
    expect(more.stderr).toBe(
      "build/icon.icns holds icp6, which is not one of the set\n" + "build/icon.icns holds ic07 twice\n" + toFix(2),
    );

    // A type is any four bytes. One with the end of a line in it is named by its bytes, on one line.
    const unnamed = check(withEntries((entries) => [...entries, { type: "ab\nc", body: body("ic12") }]));
    expect(unnamed.status).toBe(1);
    expect(unnamed.stderr).toBe(`build/icon.icns holds 0x61620a63, which is not one of the set\n${toFix(1)}`);
  });

  it("fail when the .icns holds a picture of 16 or 32 px for a 1x screen, which macOS 27.2 drew on a plate", () => {
    // The check knows such an entry by its type, whatever it holds: here, a PNG of the size. It
    // says of each pair of types what macOS 27.2 drew with that pair in the file.
    const said = (type: string, size: number, drew: string) =>
      `build/icon.icns holds ${type}, a ${size} px picture for a 1x screen: with such pictures in the file, macOS 27.2 ${drew}\n`;
    const plated = (type: string, size: number) => said(type, size, "drew the icon shrunk on a grey plate there");
    const noisy = (type: string, size: number) =>
      said(type, size, "drew a grey plate there with red and green noise in it");
    const small = smallPng(body("ic11"), 16);
    // The two the file once began with, where electron-builder's converter writes them.
    const sixteen = check(withEntries((entries) => [{ type: "ic04", body: small }, ...entries]));
    expect(sixteen.status).toBe(1);
    expect(sixteen.stderr).toBe(plated("ic04", 16) + toFix(1));

    const thirtyTwo = check(withEntries((entries) => [{ type: "ic05", body: body("ic11") }, ...entries]));
    expect(thirtyTwo.status).toBe(1);
    expect(thirtyTwo.stderr).toBe(plated("ic05", 32) + toFix(1));

    // The same two as PNG, under the types that say so, wherever they are in the file.
    const asPng = check(withEntries((entries) => [...entries, { type: "icp4", body: small }]));
    expect(asPng.status).toBe(1);
    expect(asPng.stderr).toBe(noisy("icp4", 16) + toFix(1));

    const all = check(
      withEntries((entries) => [
        { type: "ic04", body: small },
        { type: "ic05", body: body("ic11") },
        ...entries,
        { type: "icp4", body: small },
        { type: "icp5", body: body("ic11") },
      ]),
    );
    expect(all.status).toBe(1);
    expect(all.stderr).toBe(plated("ic04", 16) + plated("ic05", 32) + noisy("icp4", 16) + noisy("icp5", 32) + toFix(4));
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
        toFix(2),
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
    const large = redrawn("ic08", redder);
    const run = check(
      withEntries(swapIn({ ic11: redrawn("ic11", redder), ic12: redrawn("ic12", redder), ic08: large, ic13: large })),
    );
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("build/icon.icns ic11 is not the drawing of ic10 made smaller: they part at 6, 6");
    expect(run.stderr).toContain("build/icon.icns ic12 is not the drawing of ic10 made smaller: they part at 11, 11");
    // Both 256 px pictures alike: they are each other's picture still, and not the big drawing's.
    expect(run.stderr).toContain("build/icon.icns ic08 is not the drawing of ic10 made smaller: they part at 45, 45");
    expect(run.stderr).not.toContain("ic13 is not the picture of ic08");
  });

  it("fail when a stroke of the mark is off the pixel grid in a picture of the .icns", () => {
    // The middle bar of the 32 px picture half a pixel wider: the column beside it is half paper, half ink.
    const half = (one: Pixel, two: Pixel) => one.map((value, channel) => (value + two[channel]!) >> 1) as Pixel;
    const soft = redrawn("ic11", (pixel, x, y, was) =>
      x === 17 && y >= 11 && y < 21 ? half(was(16, y), pixel) : pixel,
    );
    const run = check(withEntries(swapIn({ ic11: soft })));
    expect(run.status).toBe(1);
    expect(run.stderr).toBe(
      "build/icon.icns ic11 has a pixel that is neither paper nor ink at 17, 11: a stroke of its mark is off the pixel grid\n" +
        toFix(1),
    );
  });

  it("fail when a bar is missing from a picture of the .icns", () => {
    // The middle bar of the 32 px drawing, painted over with the ink beside it.
    const gone = redrawn("ic11", (pixel, x, y, was) => (x >= 15 && x < 17 && y >= 11 && y < 21 ? was(14, y) : pixel));
    const run = check(withEntries(swapIn({ ic11: gone })));
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(
      "build/icon.icns ic11 shows 4 strokes, where a bracket, three bars and a bracket are 5",
    );
  });

  it("fail when a picture of the .icns shows another mark than the big one", () => {
    // Left and right exchanged inside the tile of the 32 px picture: the bars stand middling, tallest, shortest.
    const mirrored = redrawn("ic11", (pixel, x, y, was) => (x >= 3 && x < 29 ? was(31 - x, y) : pixel));
    const turned = check(withEntries(swapIn({ ic11: mirrored })));
    expect(turned.status).toBe(1);
    expect(turned.stderr).toContain(
      "build/icon.icns ic11 has bars 6, 10 and 4 px tall between brackets of 16: the first is the shortest, the second the tallest",
    );

    // Five posts of one height where the brackets and the bars were: a row through them still crosses five strokes.
    const mark = (at: number) => at >= 8 && at < 24;
    const post = (x: number) => [8, 12, 15, 18, 22].some((left) => x === left || x === left + 1);
    const posts = redrawn("ic11", (pixel, x, y, was) => (mark(x) && mark(y) ? (post(x) ? PAPER : was(5, y)) : pixel));
    const plain = check(withEntries(swapIn({ ic11: posts })));
    expect(plain.status).toBe(1);
    expect(plain.stderr).toContain(
      "build/icon.icns ic11 begins with a stroke that is not a square bracket open towards the bars, from 8, 8 to 10, 24",
    );

    // One row off the top of the middle bar.
    const short = redrawn("ic11", (pixel, x, y, was) => (x >= 15 && x < 17 && y === 11 ? was(14, 11) : pixel));
    const uneven = check(withEntries(swapIn({ ic11: short })));
    expect(uneven.status).toBe(1);
    expect(uneven.stderr).toContain(
      "build/icon.icns ic11 has its second bar off the mid-line of its brackets: it runs from row 12 to 21, and they from 8 to 24",
    );
  });

  it("fail when a picture passes for the icon and is not the one that was rendered", () => {
    // The 32 px picture made of the big one, not rendered from its own drawing: the same mark on the
    // same pixels, and around the tile the blur that drawing is there to avoid.
    const scaled = smallPng(readFileSync(resolve("build/icon.png")), 32);
    const blurred = check(withEntries(swapIn({ ic11: scaled })));
    expect(blurred.status).toBe(1);
    expect(blurred.stderr).toBe(`${notRendered("build/icon.icns ic11", "app@32.svg")}\n${toFix(1)}`);

    // The tile of the 64 px picture in an ink lighter by 5, where the check takes 8 for a colour drawn again.
    const lighter = redrawn("ic12", (pixel) => {
      const [red, green, blue, opaque] = pixel;
      return opaque === 255 && red < 110 ? [red + 5, green + 5, blue + 5, 255] : pixel;
    });
    const painted = check(withEntries(swapIn({ ic12: lighter })));
    expect(painted.status).toBe(1);
    expect(painted.stderr).toBe(`${notRendered("build/icon.icns ic12", "app.svg")}\n${toFix(1)}`);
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
        toFix(2),
    );

    // The first pixel of ic13 is clear, and here it is a clear red: nothing on the screen changes
    // with it, so it is the picture of ic08 still.
    const red = redrawn("ic13", (pixel, x, y) => (x === 0 && y === 0 ? [255, 0, 0, 0] : pixel));
    const unseen = check(withEntries(swapIn({ ic13: red })));
    expect(unseen.status).toBe(1);
    expect(unseen.stderr).toBe(`${notRendered("build/icon.icns ic13", "app.svg")}\n${toFix(1)}`);
  });

  it("fail when a drawing has changed since it was rendered, or the record of the rendering is gone", () => {
    const { tool, drawings } = wholeCopy();
    expect(command(undefined, tool).status).toBe(0);

    // The first bar of the 32 px drawing made as tall as the middle one, and nothing rendered again.
    const drawing = join(drawings, "app@32.svg");
    const before = readFileSync(drawing, "utf8");
    expect(before).toContain("M12 14h2v4h-2z");
    writeFileSync(drawing, before.replace("M12 14h2v4h-2z", "M12 11h2v10h-2z"));
    const changed = command(undefined, tool);
    expect(changed.status).toBe(1);
    expect(changed.stderr).toBe(`design/icons/app@32.svg has changed since its pictures were rendered\n${toFix(1)}`);

    rmSync(join(drawings, "rendered.json"));
    const lost = command(undefined, tool);
    expect(lost.status).toBe(1);
    expect(lost.stderr).toContain("design/icons/rendered.json cannot be read (ENOENT");
  });

  it("fail when a drawing for one size is taken away, or one is added, and nothing is rendered again", () => {
    // Either way a picture would now be rendered from another drawing, and every file that is left is as it was.
    const { tool, drawings } = wholeCopy();
    rmSync(join(drawings, "tray", "idle@1x.svg"));
    cpSync(join(drawings, "app@32.svg"), join(drawings, "app@64.svg"));
    const run = command(undefined, tool);
    expect(run.status).toBe(1);
    expect(run.stderr).toBe(
      "design/icons/app@64.svg is new: nothing has been rendered from it\n" +
        "design/icons/tray/idle@1x.svg is gone, and pictures were rendered from it\n" +
        toFix(2),
    );
  });

  it("fail when the record lists a picture that rendering does not make", () => {
    // The lines of the two pictures the .icns once began with, left in the record, and one of a
    // glyph there never was. Every picture on disk is still the one the record says it is.
    const { tool, drawings } = wholeCopy();
    const file = join(drawings, "rendered.json");
    const record = JSON.parse(readFileSync(file, "utf8"));
    for (const picture of ["build/icon.icns ic04", "build/icon.icns ic05", "resources/tray/busyTemplate.png"]) {
      record.pictures[picture] = "0".repeat(64);
    }
    writeFileSync(file, JSON.stringify(record));
    const run = command(undefined, tool);
    expect(run.status).toBe(1);
    expect(run.stderr).toBe(
      "design/icons/rendered.json records build/icon.icns ic04, and no such picture is rendered\n" +
        "design/icons/rendered.json records build/icon.icns ic05, and no such picture is rendered\n" +
        "design/icons/rendered.json records resources/tray/busyTemplate.png, and no such picture is rendered\n" +
        toFix(3),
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
    // A header that says the rows come interlaced, over the same rows.
    const middle = parts(body("ic12"));
    const passes = Buffer.from(middle.header.body);
    passes[12] = 1;
    const interlaced = pngOf([{ type: "IHDR", body: passes }, packed(middle.rows), middle.end]);
    const tray = join(withEntries(swapIn({ ic11: lighter, ic07: unknown, ic12: interlaced })), "resources", "tray");
    // A glyph of 22 x 18 with its last row gone, and one whose first row names a filter no reader knows.
    const idle = parts(readFileSync(join(tray, "idleTemplate.png")));
    writeFileSync(join(tray, "idleTemplate.png"), pngOf([idle.header, packed(idle.rows.subarray(0, -89)), idle.end]));
    const call = parts(readFileSync(join(tray, "callTemplate.png")));
    call.rows[0] = 9;
    writeFileSync(join(tray, "callTemplate.png"), pngOf([call.header, packed(call.rows), call.end]));
    // And one whose header says a pixel is three colours, with nothing for how opaque it is.
    const link = parts(readFileSync(join(tray, "linkTemplate.png")));
    const opaque = Buffer.from(link.header.body);
    opaque[9] = 2;
    writeFileSync(join(tray, "linkTemplate.png"), pngOf([{ type: "IHDR", body: opaque }, packed(link.rows), link.end]));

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
    expect(run.stderr).toContain(
      "build/icon.icns ic12 cannot be read (its header says it is interlaced, which no picture drawn here is)",
    );
    expect(run.stderr).toContain(
      "resources/tray/linkTemplate.png is not an 8-bit RGBA PNG, so it has no transparency to rely on",
    );
  });
});

describe("an .icns file", () => {
  const entries: IcnsEntry[] = [
    { type: "ic07", body: Buffer.from("one") },
    { type: "ic12", body: Buffer.alloc(0) },
    { type: "ic11", body: Buffer.from([0, 255, 128]) },
  ];

  it("is its name, its length, and each entry behind its type and its own length", () => {
    const file = writeIcns([{ type: "ic11", body: Buffer.from([1, 2, 3]) }]);
    expect(file.toString("hex")).toBe("69636e73" + "00000013" + "69633131" + "0000000b" + "010203");
  });

  it("comes back as it was written", () => {
    expect(readIcns(writeIcns(entries))).toEqual(entries);
    expect(readIcns(writeIcns([]))).toEqual([]);
  });

  it("ships as the eight pictures of the set, in order, and is written back byte for byte", () => {
    const file = readFileSync(resolve("build/icon.icns"));
    const read = readIcns(file);
    expect(read.map(({ type }) => type)).toEqual(ICNS_SET.map(({ type }) => type));
    expect(read.map(({ type }) => type).join(" ")).toBe("ic07 ic08 ic09 ic10 ic11 ic12 ic13 ic14");
    expect(writeIcns(read).equals(file)).toBe(true);
    for (const [index, { size }] of ICNS_SET.entries()) {
      const { body } = read[index]!;
      expect(body.subarray(0, 8).equals(SIGNATURE)).toBe(true);
      expect([body.readUInt32BE(16), body.readUInt32BE(20)]).toEqual([size, size]);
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
    // A type that is not four characters that print is named by its bytes.
    expect(() => readIcns(file(16, entry("\xfd\xd9/\xa8", 0, 0)))).toThrow(
      "holds an entry 0xfdd92fa8 of 0 bytes, less than its own head",
    );
    expect(() => readIcns(file(26, entry("\0\0\0\0", 100, 10)))).toThrow(
      "holds an entry 0x00000000 of 100 bytes at byte 8, 82 past its end",
    );
  });
});
