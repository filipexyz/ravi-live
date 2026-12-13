import { describe, expect, it } from "vitest";
import {
  isAccelerator,
  type KeyPress,
  keyCaps,
  recordKey,
  safeModifierCaps,
} from "../../src/renderer/settings/accelerator.js";

const press = (code: string, held: Partial<KeyPress> = {}): KeyPress => ({
  code,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  ...held,
});

describe("recording a shortcut", () => {
  it("writes the keys the way the shell stores them", () => {
    expect(recordKey(press("Space", { altKey: true, shiftKey: true }), "darwin")).toMatchObject({
      kind: "accelerator",
      accelerator: "Alt+Shift+Space",
    });
    expect(recordKey(press("KeyM", { altKey: true, shiftKey: true }), "darwin")).toMatchObject({
      accelerator: "Alt+Shift+M",
    });
    expect(recordKey(press("Digit1", { ctrlKey: true }), "darwin")).toMatchObject({ accelerator: "Control+1" });
    expect(recordKey(press("F5", { metaKey: true }), "darwin")).toMatchObject({ accelerator: "Command+F5" });
    expect(recordKey(press("ArrowUp", { ctrlKey: true, altKey: true }), "darwin")).toMatchObject({
      accelerator: "Control+Alt+Up",
    });
    expect(recordKey(press("Slash", { metaKey: true, shiftKey: true }), "darwin")).toMatchObject({
      accelerator: "Shift+Command+/",
    });
    expect(recordKey(press("Enter", { altKey: true }), "darwin")).toMatchObject({ accelerator: "Alt+Return" });
  });

  it("reads the place of the key, not the character Option turns it into", () => {
    // On a Mac, Option+M types µ; the key is still M.
    expect(recordKey(press("KeyM", { altKey: true }), "darwin")).toMatchObject({ accelerator: "Alt+M" });
  });

  it("calls the Command key Super away from the Mac", () => {
    expect(recordKey(press("KeyK", { metaKey: true }), "linux")).toMatchObject({ accelerator: "Super+K" });
    expect(recordKey(press("KeyK", { metaKey: true }), "win32")).toMatchObject({ accelerator: "Super+K" });
    expect(recordKey(press("KeyK", { metaKey: true }), "web")).toMatchObject({ accelerator: "Command+K" });
  });

  it("waits while only modifiers are down", () => {
    expect(recordKey(press("AltLeft", { altKey: true }), "darwin")).toEqual({ kind: "held", modifiers: ["Alt"] });
    expect(recordKey(press("ShiftRight", { altKey: true, shiftKey: true }), "darwin")).toEqual({
      kind: "held",
      modifiers: ["Alt", "Shift"],
    });
    expect(recordKey(press("MetaLeft", { metaKey: true }), "darwin")).toEqual({ kind: "held", modifiers: ["Command"] });
  });

  it("refuses a key alone, and a key with Shift only", () => {
    expect(recordKey(press("KeyA"), "darwin")).toMatchObject({ kind: "refused", reason: "modifier" });
    expect(recordKey(press("KeyA", { shiftKey: true }), "darwin")).toMatchObject({
      kind: "refused",
      reason: "modifier",
    });
    expect(recordKey(press("F5"), "darwin")).toMatchObject({ kind: "refused", reason: "modifier" });
  });

  it("refuses a key the shell has no name for", () => {
    expect(recordKey(press("Numpad1", { altKey: true }), "darwin")).toMatchObject({ kind: "refused", reason: "key" });
    expect(recordKey(press("IntlRo", { altKey: true }), "darwin")).toMatchObject({ kind: "refused", reason: "key" });
    expect(recordKey(press("CapsLock", { ctrlKey: true }), "darwin")).toMatchObject({ kind: "refused", reason: "key" });
    expect(recordKey(press("", { ctrlKey: true }), "darwin")).toMatchObject({ kind: "refused", reason: "key" });
  });
});

describe("what counts as a shortcut", () => {
  it("accepts a key with a modifier other than Shift alone", () => {
    for (const value of ["Alt+Shift+Space", "Alt+Shift+M", "Command+K", "Control+Alt+Shift+Command+F12", "Alt+`"]) {
      expect(isAccelerator(value), value).toBe(true);
    }
  });

  it("refuses the rest", () => {
    for (const value of ["", "A", "Shift+A", "Alt+Alt+A", "Alt+Option+A", "Alt+", "Alt+Plus", "Hyper+A", "Alt+ab"]) {
      expect(isAccelerator(value), value).toBe(false);
    }
    expect(isAccelerator(`Alt+${"A".repeat(60)}`)).toBe(false);
  });
});

describe("key caps", () => {
  it("shows the Mac's symbols on a Mac and on the web stand-in", () => {
    expect(keyCaps("Alt+Shift+Space", "darwin")).toEqual(["⌥", "⇧", "Space"]);
    expect(keyCaps("Control+Command+K", "web")).toEqual(["⌃", "⌘", "K"]);
    expect(keyCaps("CommandOrControl+Return", "darwin")).toEqual(["⌘", "↩"]);
  });

  it("shows words on other keyboards", () => {
    expect(keyCaps("Alt+Shift+Space", "linux")).toEqual(["Alt", "Shift", "Space"]);
    expect(keyCaps("Super+K", "win32")).toEqual(["Super", "K"]);
    expect(keyCaps("CmdOrCtrl+Up", "linux")).toEqual(["Ctrl", "↑"]);
  });

  it("shows nothing for a shortcut that was removed", () => {
    expect(keyCaps("", "darwin")).toEqual([]);
  });

  it("names the modifiers that make a shortcut safe", () => {
    expect(safeModifierCaps("darwin")).toEqual(["⌃", "⌥", "⌘"]);
    expect(safeModifierCaps("linux")).toEqual(["Ctrl", "Alt", "Super"]);
  });
});
