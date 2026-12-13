// The types of what icons.mjs gives a program that imports it. The file is plain JavaScript so that
// Node runs it as it is.

/**
 * The check of the pictures laid out under `base`, or of this project's own when none is given:
 * whether they are the drawn set, and what the command prints of them.
 */
export function report(base?: string): { ok: boolean; said: string };
