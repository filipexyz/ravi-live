import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { TRAY_GLYPHS } from "../../src/main/badge.js";

/**
 * The menu-bar glyphs and the app icon are committed PNGs, and macOS takes them as they are: a
 * glyph of the wrong size is drawn squashed, and a grey in a template image comes out as black.
 * `tools/icons.mjs --check` is the guard. This runs it on what ships, and proves that it bites:
 * each failure below is a copy of what ships with one thing broken.
 */

type Pixel = [number, number, number, number];

const BLACK: Pixel = [0, 0, 0, 255];
const CLEAR: Pixel = [0, 0, 0, 0];

/** A PNG the way a browser writes one: 8-bit RGBA, one unfiltered row after another. */
function png(width: number, height: number, pixel: (x: number, y: number) => Pixel): Buffer {
  const row = width * 4 + 1;
  const raw = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) raw.set(pixel(x, y), y * row + 1 + x * 4);
  }
  const chunk = (type: string, body: Buffer) => {
    const named = Buffer.concat([Buffer.from(type, "latin1"), body]);
    const size = Buffer.alloc(4);
    size.writeUInt32BE(body.length);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc32(named));
    return Buffer.concat([size, named, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function check(dir?: string) {
  const args = [resolve("tools/icons.mjs"), "--check", ...(dir ? [dir] : [])];
  return spawnSync(process.execPath, args, { encoding: "utf8" });
}

describe("the icons that ship", () => {
  let dir = "";

  /** A copy of the shipped PNGs, to break one of. */
  function copy(): string {
    dir = mkdtempSync(join(tmpdir(), "ravi-live-icons-"));
    cpSync(resolve("resources/tray"), join(dir, "resources", "tray"), { recursive: true });
    cpSync(resolve("build/icon.png"), join(dir, "build", "icon.png"));
    return dir;
  }

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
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
});
