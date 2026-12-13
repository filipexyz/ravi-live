import { afterEach, describe, expect, it, vi } from "vitest";
import { FOLDED_KEY, readFolded, writeFolded } from "../../src/renderer/panel/use.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the folded form, remembered", () => {
  it("is kept in storage where there is one", () => {
    const stored = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
    });
    expect(readFolded()).toBe(false);
    writeFolded(true);
    expect(stored.get(FOLDED_KEY)).toBe("true");
    expect(readFolded()).toBe(true);
    // Storage is what is read: another launch, or a hand in the store, counts.
    stored.set(FOLDED_KEY, "false");
    expect(readFolded()).toBe(false);
  });

  it("still holds for the window when storage refuses", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    });
    writeFolded(true);
    expect(readFolded()).toBe(true);
    writeFolded(false);
    expect(readFolded()).toBe(false);
  });

  it("still holds where there is no storage at all", () => {
    vi.stubGlobal("localStorage", undefined);
    writeFolded(true);
    expect(readFolded()).toBe(true);
    writeFolded(false);
  });
});
