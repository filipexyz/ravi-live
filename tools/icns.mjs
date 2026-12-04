// An .icns file written and read with nothing but Node, so the app icon is made and checked where
// there is no Mac.
//
//   writeIcns(entries)     the file: each entry's four-letter type and its bytes, in the order given
//   readIcns(file)         the entries back; throws, saying what is wrong, when the file is not whole
//   typeName(type)         the type of an entry as it can be printed
//   ICNS_SET               which pictures the .icns of an app icon holds
//
// The file: the letters "icns", the length of the whole file, then one entry after another, each of
// them its type, its own length (those eight bytes included) and its bytes. Lengths are 32 bits,
// big end first. Every picture of the set is a PNG, as it is.
//
// Read from three places that agree: Wikipedia's "Apple Icon Image format", the reader in Pillow
// (IcnsImagePlugin.py), and the writer inside electron-builder's icon tool.

/**
 * The pictures of an app icon, in the order they are written: the ten that electron-builder's
 * converter made of icon.png, less the first two, ic04 and ic05, the pictures of 16 and 32 px for
 * a 1x screen. tools/icons.mjs says what macOS did with those. Two sizes are there twice, as so
 * many points on a 1x screen and as half as many on a 2x one.
 */
export const ICNS_SET = [
  { type: "ic07", size: 128 },
  { type: "ic08", size: 256 },
  { type: "ic09", size: 512 },
  { type: "ic10", size: 1024 },
  { type: "ic11", size: 32 },
  { type: "ic12", size: 64 },
  { type: "ic13", size: 256 },
  { type: "ic14", size: 512 },
];

/** A length in words, for the errors. */
const inBytes = (length) => (length === 1 ? "1 byte" : `${length} bytes`);

/**
 * The type of an entry as it can be printed: its four characters, or its bytes when one of them
 * is not a character that prints. A file can put any four bytes there, and the end of a line
 * among them would break in two the line that names the entry.
 */
export function typeName(type) {
  return /^[ -~]{4}$/.test(type) ? type : `0x${Buffer.from(type, "latin1").toString("hex")}`;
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
    if (length < 8) {
      throw new Error(`holds an entry ${typeName(type)} of ${inBytes(length)}, less than its own head`);
    }
    if (at + length > file.length) {
      throw new Error(
        `holds an entry ${typeName(type)} of ${inBytes(length)} at byte ${at}, ${at + length - file.length} past its end`,
      );
    }
    entries.push({ type, body: file.subarray(at + 8, at + length) });
    at += length;
  }
  return entries;
}
