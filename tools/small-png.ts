// A PNG made smaller, with nothing but Node: the web demo shows the app's 1024 px icon at 36 px,
// and a page that is one file should not carry the other thousand.
//
//   smallPng(buffer, width)   the same picture, `width` pixels wide, as a PNG buffer
//
// It reads what an icon is saved as (8 bits a channel, RGB or RGBA, not interlaced). Anything else
// comes back as it was, untouched.
import { deflateSync, inflateSync } from "node:zlib";

export interface Picture {
  width: number;
  height: number;
  /** Four bytes a pixel: red, green, blue, and how opaque. */
  pixels: Uint8Array;
}

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

const at = (bytes: Uint8Array, index: number) => bytes[index] ?? 0;

function crc(bytes: Uint8Array): number {
  let value = 0xffffffff;
  for (const byte of bytes) value = (CRC[(value ^ byte) & 0xff] ?? 0) ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, tail]);
}

/** The pixels of a PNG, or null when it is not of the plain kind this reads. */
export function readPng(png: Buffer): Picture | null {
  if (png.length < 33 || !png.subarray(0, 8).equals(SIGNATURE)) return null;
  let width = 0;
  let height = 0;
  let channels = 0;
  const packed: Buffer[] = [];
  for (let from = 8; from + 12 <= png.length; ) {
    const length = png.readUInt32BE(from);
    const type = png.toString("latin1", from + 4, from + 8);
    const data = png.subarray(from + 8, from + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const [depth, colour, , , interlace] = data.subarray(8);
      if (depth !== 8 || (colour !== 2 && colour !== 6) || interlace !== 0) return null;
      channels = colour === 6 ? 4 : 3;
    } else if (type === "IDAT") packed.push(data);
    else if (type === "IEND") break;
    from += 12 + length;
  }
  if (!width || !height || !channels) return null;

  const raw = inflateSync(Buffer.concat(packed));
  const stride = width * channels;
  const pixels = new Uint8Array(width * height * 4).fill(255);
  let before = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filter = at(raw, y * (stride + 1));
    const row = Uint8Array.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    // Each byte was stored as its difference from a guess made of its neighbours.
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? at(row, x - channels) : 0;
      const up = at(before, x);
      const corner = x >= channels ? at(before, x - channels) : 0;
      let guess = 0;
      if (filter === 1) guess = left;
      else if (filter === 2) guess = up;
      else if (filter === 3) guess = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - corner;
        const [a, b, c] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
        guess = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      row[x] = (at(row, x) + guess) & 0xff;
    }
    for (let x = 0; x < width; x++) pixels.set(row.subarray(x * channels, (x + 1) * channels), (y * width + x) * 4);
    before = row;
  }
  return { width, height, pixels };
}

export function writePng({ width, height, pixels }: Picture): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const stride = width * 4;
  // Every row starts with the byte that says its bytes are stored as they are.
  const rows = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) rows.set(pixels.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

export function smallPng(png: Buffer, wanted: number): Buffer {
  const source = readPng(png);
  if (!source || wanted >= source.width) return png;
  const width = Math.max(1, Math.round(wanted));
  const height = Math.max(1, Math.round((source.height * width) / source.width));
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const top = Math.floor((y * source.height) / height);
    const bottom = Math.max(top + 1, Math.floor(((y + 1) * source.height) / height));
    for (let x = 0; x < width; x++) {
      const left = Math.floor((x * source.width) / width);
      const right = Math.max(left + 1, Math.floor(((x + 1) * source.width) / width));
      // The mean of the block, with colour weighed by how opaque it is, so clear pixels add no fringe.
      let [red, green, blue, alpha] = [0, 0, 0, 0];
      for (let sy = top; sy < bottom; sy++) {
        for (let sx = left; sx < right; sx++) {
          const from = (sy * source.width + sx) * 4;
          const opaque = at(source.pixels, from + 3);
          red += at(source.pixels, from) * opaque;
          green += at(source.pixels, from + 1) * opaque;
          blue += at(source.pixels, from + 2) * opaque;
          alpha += opaque;
        }
      }
      const count = (bottom - top) * (right - left);
      const out = (y * width + x) * 4;
      pixels[out] = alpha ? Math.round(red / alpha) : 0;
      pixels[out + 1] = alpha ? Math.round(green / alpha) : 0;
      pixels[out + 2] = alpha ? Math.round(blue / alpha) : 0;
      pixels[out + 3] = Math.round(alpha / count);
    }
  }
  return writePng({ width, height, pixels });
}
