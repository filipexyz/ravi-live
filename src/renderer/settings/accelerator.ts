/**
 * From the keys a person presses to the shortcut the shell will hold, and back to the key caps
 * shown on screen. The rules are the shell's (`src/main/settings.ts`): the recorder refuses here,
 * in words, what the shell would drop without a word.
 */

export type KeyPlatform = "darwin" | "linux" | "win32" | "web";

/** The part of a `KeyboardEvent` that matters here. */
export interface KeyPress {
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

export type Recorded =
  /** A complete shortcut the shell accepts. */
  | { kind: "accelerator"; accelerator: string; modifiers: string[] }
  /** Only modifiers are down so far. */
  | { kind: "held"; modifiers: string[] }
  /** No modifier, or Shift alone: it would swallow ordinary typing everywhere. */
  | { kind: "refused"; reason: "modifier"; modifiers: string[] }
  /** A key the shell has no name for. */
  | { kind: "refused"; reason: "key"; modifiers: string[] };

// The same list as the shell's, in the same words.
const KEY =
  /^([A-Z0-9]|F([1-9]|1[0-9]|2[0-4])|Space|Tab|Backspace|Delete|Return|Enter|Up|Down|Left|Right|Home|End|PageUp|PageDown|Escape|Esc|[`\-=[\];',./\\])$/;

const MODIFIERS: Record<string, string> = {
  Command: "Command",
  Cmd: "Command",
  Control: "Control",
  Ctrl: "Control",
  CommandOrControl: "CommandOrControl",
  CmdOrCtrl: "CommandOrControl",
  Alt: "Alt",
  Option: "Alt",
  AltGr: "AltGr",
  Shift: "Shift",
  Super: "Super",
  Meta: "Super",
};

/** True for what the shell keeps as a system-wide shortcut. */
export function isAccelerator(value: string): boolean {
  if (value.length > 60) return false;
  const parts = value.split("+");
  const key = parts.pop() ?? "";
  if (!KEY.test(key) || parts.length === 0) return false;
  const seen = new Set<string>();
  for (const part of parts) {
    const modifier = Object.hasOwn(MODIFIERS, part) ? MODIFIERS[part] : undefined;
    if (!modifier || seen.has(modifier)) return false;
    seen.add(modifier);
  }
  return !(seen.size === 1 && seen.has("Shift"));
}

// Keys are read by their place on the keyboard, not by the character they type: Option turns M
// into µ on a Mac, and the shell registers the place anyway.
const NAMED: Record<string, string> = {
  Space: "Space",
  Tab: "Tab",
  Backspace: "Backspace",
  Delete: "Delete",
  Enter: "Return",
  NumpadEnter: "Return",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backslash: "\\",
};

const MODIFIER_CODE = /^(Shift|Control|Alt|Meta|OS)(Left|Right)?$/;

function keyName(code: string): string | undefined {
  const letter = /^Key([A-Z])$/.exec(code)?.[1];
  if (letter) return letter;
  const digit = /^Digit([0-9])$/.exec(code)?.[1];
  if (digit) return digit;
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  return Object.hasOwn(NAMED, code) ? NAMED[code] : undefined;
}

/** The modifiers held, in the order they are written: Control, Alt, Shift, then Command. */
export function heldModifiers(press: KeyPress, platform: KeyPlatform): string[] {
  const held: string[] = [];
  if (press.ctrlKey) held.push("Control");
  if (press.altKey) held.push("Alt");
  if (press.shiftKey) held.push("Shift");
  if (press.metaKey) held.push(isMac(platform) ? "Command" : "Super");
  return held;
}

/** What a key press means to the recorder. Escape is the recorder's own and never gets here. */
export function recordKey(press: KeyPress, platform: KeyPlatform): Recorded {
  const modifiers = heldModifiers(press, platform);
  if (MODIFIER_CODE.test(press.code)) return { kind: "held", modifiers };
  const key = keyName(press.code);
  if (!key) return { kind: "refused", reason: "key", modifiers };
  const accelerator = [...modifiers, key].join("+");
  if (!isAccelerator(accelerator)) return { kind: "refused", reason: "modifier", modifiers };
  return { kind: "accelerator", accelerator, modifiers };
}

const MAC_CAPS: Record<string, string> = {
  Control: "⌃",
  Alt: "⌥",
  AltGr: "⌥",
  Shift: "⇧",
  Command: "⌘",
  CommandOrControl: "⌘",
  Super: "⌘",
};

const PC_CAPS: Record<string, string> = {
  Control: "Ctrl",
  Alt: "Alt",
  AltGr: "AltGr",
  Shift: "Shift",
  Command: "Super",
  CommandOrControl: "Ctrl",
  Super: "Super",
};

const KEY_CAPS: Record<string, string> = {
  Return: "↩",
  Enter: "↩",
  Up: "↑",
  Down: "↓",
  Left: "←",
  Right: "→",
  Escape: "Esc",
};

function isMac(platform: KeyPlatform): boolean {
  // The web stand-in draws the Mac app.
  return platform === "darwin" || platform === "web";
}

/** The cap of one modifier, as printed on the keyboard in front of the person. */
export function modifierCap(modifier: string, platform: KeyPlatform): string {
  const canonical = Object.hasOwn(MODIFIERS, modifier) ? MODIFIERS[modifier]! : modifier;
  const caps = isMac(platform) ? MAC_CAPS : PC_CAPS;
  return caps[canonical] ?? modifier;
}

/** An accelerator as key caps, one per key: "Alt+Shift+Space" is ⌥ ⇧ Space on a Mac. */
export function keyCaps(accelerator: string, platform: KeyPlatform): string[] {
  if (!accelerator) return [];
  const parts = accelerator.split("+");
  const key = parts.pop() ?? "";
  return [...parts.map((part) => modifierCap(part, platform)), KEY_CAPS[key] ?? key];
}

/** The modifiers that make a shortcut safe, as caps, for the sentence that asks for one. */
export function safeModifierCaps(platform: KeyPlatform): string[] {
  return (isMac(platform) ? ["Control", "Alt", "Command"] : ["Control", "Alt", "Super"]).map((modifier) =>
    modifierCap(modifier, platform),
  );
}
