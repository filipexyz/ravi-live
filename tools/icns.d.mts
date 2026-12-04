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
}

export const ICNS_SET: readonly IcnsPicture[];

export function writeIcns(entries: readonly IcnsEntry[]): Buffer;
export function readIcns(file: Buffer): IcnsEntry[];
/** The type of an entry as it can be printed: its four characters, or its bytes when they do not all print. */
export function typeName(type: string): string;
