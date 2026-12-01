import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { readPng, smallPng, writePng } from "../../tools/small-png.js";

/** A picture of one colour a pixel, row by row. */
function picture(width: number, rows: number[][][]) {
  return { width, height: rows.length, pixels: Uint8Array.from(rows.flat(2)) };
}

const RED = [255, 0, 0, 255];
const BLUE = [0, 0, 255, 255];
const CLEAR = [0, 255, 0, 0];

describe("a PNG made smaller", () => {
  it("comes back as it was written", () => {
    const drawn = picture(2, [
      [RED, BLUE],
      [CLEAR, [10, 20, 30, 40]],
    ]);
    expect(readPng(writePng(drawn))).toEqual(drawn);
  });

  it("is the mean of each block it stands for", () => {
    const small = readPng(
      smallPng(
        writePng(
          picture(4, [
            [RED, RED, BLUE, BLUE],
            [RED, RED, RED, BLUE],
          ]),
        ),
        2,
      ),
    );
    expect(small).toEqual(picture(2, [[RED, [64, 0, 191, 255]]]));
  });

  it("takes no colour from a clear pixel", () => {
    const small = readPng(smallPng(writePng(picture(2, [[RED, CLEAR]])), 1));
    expect(small).toEqual(picture(1, [[[255, 0, 0, 128]]]));
  });

  it("reads rows stored as differences, with or without a clear channel", () => {
    // Three opaque pixels in a row, each byte stored as its distance from the pixel on its left.
    const header = Buffer.alloc(13);
    header.writeUInt32BE(3, 0);
    header.writeUInt32BE(1, 4);
    header.set([8, 2, 0, 0, 0], 8);
    const part = (type: string, data: Buffer) => {
      const length = Buffer.alloc(4);
      length.writeUInt32BE(data.length, 0);
      // The check sum is not read.
      return Buffer.concat([length, Buffer.from(type, "latin1"), data, Buffer.alloc(4)]);
    };
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      part("IHDR", header),
      part("IDAT", deflateSync(Buffer.from([1, 10, 20, 30, 5, 5, 5, 250, 250, 250]))),
      part("IEND", Buffer.alloc(0)),
    ]);
    expect(readPng(png)).toEqual(
      picture(3, [
        [
          [10, 20, 30, 255],
          [15, 25, 35, 255],
          [9, 19, 29, 255],
        ],
      ]),
    );
  });

  it("leaves alone what is small enough, and what it cannot read", () => {
    const png = writePng(picture(2, [[RED, BLUE]]));
    expect(smallPng(png, 2)).toBe(png);
    expect(smallPng(png, 36)).toBe(png);
    const other = Buffer.from("not a picture");
    expect(smallPng(other, 1)).toBe(other);
  });
});
