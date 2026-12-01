// An .icns file written and read with nothing but Node, so the app icon is made and checked where
// there is no Mac.
//
//   writeIcns(entries)     the file: each entry's four-letter type and its bytes, in the order given
//   readIcns(file)         the entries back; throws, saying what is wrong, when the file is not whole
//   toArgb(pixels)         the bytes of an ARGB entry, from four bytes a pixel (red, green, blue, opaque)
//   fromArgb(body, size)   the pixels back; throws when a channel does not come out at size x size
//   packRuns, unpackRuns   one channel of an ARGB entry, packed and unpacked
//   ICNS_SET               which pictures the .icns of an app icon holds
//
// The file: the letters "icns", the length of the whole file, then one entry after another, each of
// them its type, its own length (those eight bytes included) and its bytes. Lengths are 32 bits,
// big end first.
//
// A picture is a PNG as it is, except in the two entries for a plain screen at 16 and 32 px, which
// macOS 11 and later read as ARGB: the letters "ARGB", then the four channels one after another
// (all the alpha, all the red, the green, the blue), each packed on its own. A packed channel is a
// row of blocks. A first byte under 128 says that so many bytes and one more follow as they are;
// from 128 up, that the one next byte stands 3 to 130 times: the first byte less 125.
//
// Read from three places that agree: Wikipedia's "Apple Icon Image format", the reader in Pillow
// (IcnsImagePlugin.py), and the writer inside electron-builder's icon tool.

/**
 * The pictures of an app icon, in the order they are written: the ten that electron-builder's
 * converter made of icon.png, so the file is laid out as the one packaging used to build for itself.
 * Three sizes are there twice, as so many points on a plain screen and as half as many on a 2x one.
 */
export const ICNS_SET = [
  { type: "ic04", size: 16, argb: true },
  { type: "ic05", size: 32, argb: true },
  { type: "ic07", size: 128, argb: false },
  { type: "ic08", size: 256, argb: false },
  { type: "ic09", size: 512, argb: false },
  { type: "ic10", size: 1024, argb: false },
  { type: "ic11", size: 32, argb: false },
  { type: "ic12", size: 64, argb: false },
  { type: "ic13", size: 256, argb: false },
  { type: "ic14", size: 512, argb: false },
];

/** The channels of an ARGB entry, in the order the file holds them, and where each is in a pixel. */
const CHANNELS = [
  { name: "alpha", at: 3 },
  { name: "red", at: 0 },
  { name: "green", at: 1 },
  { name: "blue", at: 2 },
];

/** A length in words, for the errors. */
const inBytes = (length) => (length === 1 ? "1 byte" : `${length} bytes`);

const SHORTEST_RUN = 3;
const LONGEST_RUN = 130;
const MOST_PLAIN = 128;

/** One channel, packed. Two alike in a row stay plain: the format has no run shorter than three. */
export function packRuns(bytes) {
  const packed = [];
  let plain = [];
  const flush = () => {
    if (plain.length) packed.push(plain.length - 1, ...plain);
    plain = [];
  };
  for (let at = 0; at < bytes.length; ) {
    let alike = 1;
    while (alike < LONGEST_RUN && at + alike < bytes.length && bytes[at + alike] === bytes[at]) alike++;
    if (alike >= SHORTEST_RUN) {
      flush();
      packed.push(alike + 125, bytes[at]);
      at += alike;
      continue;
    }
    plain.push(bytes[at]);
    at++;
    if (plain.length === MOST_PLAIN) flush();
  }
  flush();
  return Buffer.from(packed);
}

/**
 * `wanted` bytes unpacked from `packed`, reading from `from`; `next` is where the channel after it
 * begins. A block that would overfill the channel is an error, not something to cut to fit: the
 * channels are packed apart, so it means the bytes are not this picture's.
 */
export function unpackRuns(packed, from, wanted) {
  const bytes = Buffer.alloc(wanted);
  let at = from;
  let filled = 0;
  while (filled < wanted) {
    if (at >= packed.length) throw new Error(`ends after ${filled} of its ${inBytes(wanted)}`);
    const lead = packed[at++];
    const run = lead >= 128;
    const length = run ? lead - 125 : lead + 1;
    if (filled + length > wanted) {
      throw new Error(`holds a block of ${inBytes(length)} at byte ${filled} of its ${wanted}`);
    }
    if (at + (run ? 1 : length) > packed.length) {
      throw new Error(`ends inside a block, at byte ${filled} of its ${wanted}`);
    }
    if (run) bytes.fill(packed[at++], filled, filled + length);
    else at += packed.copy(bytes, filled, at, at + length);
    filled += length;
  }
  return { bytes, next: at };
}

/**
 * The colours are written as they are, not multiplied by the alpha: what electron-builder's files
 * hold. Nothing is added after the blue channel either. macOS 11 is said to drop the last block of
 * all, so a picture should end in clear pixels, where the blue is 0 with or without it.
 */
export function toArgb(pixels) {
  const count = pixels.length / 4;
  const packed = CHANNELS.map(({ at }) => {
    const channel = Buffer.alloc(count);
    for (let pixel = 0; pixel < count; pixel++) channel[pixel] = pixels[pixel * 4 + at];
    return packRuns(channel);
  });
  return Buffer.concat([Buffer.from("ARGB", "latin1"), ...packed]);
}

export function fromArgb(body, size) {
  if (body.toString("latin1", 0, 4) !== "ARGB") throw new Error('it does not begin with "ARGB"');
  const count = size * size;
  const pixels = Buffer.alloc(count * 4);
  let from = 4;
  for (const { name, at } of CHANNELS) {
    let channel;
    try {
      channel = unpackRuns(body, from, count);
    } catch (error) {
      throw new Error(`its ${name} channel ${error.message}`);
    }
    for (let pixel = 0; pixel < count; pixel++) pixels[pixel * 4 + at] = channel.bytes[pixel];
    from = channel.next;
  }
  if (from !== body.length) throw new Error(`it has ${inBytes(body.length - from)} after its blue channel`);
  return pixels;
}

function head(type, length) {
  const bytes = Buffer.alloc(8);
  bytes.write(type, 0, 4, "latin1");
  bytes.writeUInt32BE(length, 4);
  return bytes;
}

export function writeIcns(entries) {
  const parts = entries.flatMap(({ type, body }) => [head(type, 8 + body.length), body]);
  const length = parts.reduce((sum, part) => sum + part.length, 8);
  return Buffer.concat([head("icns", length), ...parts]);
}

export function readIcns(file) {
  if (file.length < 8 || file.toString("latin1", 0, 4) !== "icns") throw new Error("is not an .icns file");
  const said = file.readUInt32BE(4);
  if (said > file.length) throw new Error(`is cut short: it holds ${file.length} of its ${inBytes(said)}`);
  if (said < file.length) throw new Error(`has ${inBytes(file.length - said)} after its end`);
  const entries = [];
  for (let at = 8; at < file.length; ) {
    if (at + 8 > file.length) throw new Error(`ends inside the head of an entry, at byte ${at}`);
    const type = file.toString("latin1", at, at + 4);
    const length = file.readUInt32BE(at + 4);
    // An entry shorter than its own head would be read again and again.
    if (length < 8) throw new Error(`holds an entry ${type} of ${inBytes(length)}, less than its own head`);
    if (at + length > file.length) {
      throw new Error(
        `holds an entry ${type} of ${inBytes(length)} at byte ${at}, ${at + length - file.length} past its end`,
      );
    }
    entries.push({ type, body: file.subarray(at + 8, at + length) });
    at += length;
  }
  return entries;
}
