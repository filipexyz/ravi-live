// The types of icns.mjs, which is plain JavaScript so that tools/icons.mjs runs it as it is.

export interface IcnsEntry {
  /** Four letters: which picture this is. */
  type: string;
  body: Buffer;
}

export interface IcnsPicture {
  type: string;
  /** Pixels a side. */
  size: number;
  /** Packed ARGB, where the others are PNG. */
  argb: boolean;
}

export const ICNS_SET: readonly IcnsPicture[];

export function packRuns(bytes: Uint8Array): Buffer;
export function unpackRuns(packed: Buffer, from: number, wanted: number): { bytes: Buffer; next: number };
/** `pixels` holds four bytes a pixel: red, green, blue, and how opaque. So does what `fromArgb` returns. */
export function toArgb(pixels: Uint8Array): Buffer;
export function fromArgb(body: Buffer, size: number): Buffer;
export function writeIcns(entries: readonly IcnsEntry[]): Buffer;
export function readIcns(file: Buffer): IcnsEntry[];
