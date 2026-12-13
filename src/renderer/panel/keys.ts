/**
 * A global shortcut as the person reads it on their keyboard. Settings keep it as an Electron
 * accelerator (`Alt+Shift+Space`); on the Mac that is shown with the key symbols.
 */

const MAC: Record<string, string> = {
  alt: "⌥",
  option: "⌥",
  shift: "⇧",
  command: "⌘",
  cmd: "⌘",
  meta: "⌘",
  super: "⌘",
  commandorcontrol: "⌘",
  cmdorctrl: "⌘",
  control: "⌃",
  ctrl: "⌃",
};

const ELSEWHERE: Record<string, string> = {
  alt: "Alt",
  option: "Alt",
  shift: "Shift",
  command: "Win",
  cmd: "Win",
  meta: "Win",
  super: "Win",
  commandorcontrol: "Ctrl",
  cmdorctrl: "Ctrl",
  control: "Ctrl",
  ctrl: "Ctrl",
};

const NAMED: Record<string, string> = {
  space: "Space",
  return: "↵",
  enter: "↵",
  escape: "Esc",
  esc: "Esc",
  up: "↑",
  down: "↓",
  left: "←",
  right: "→",
  plus: "+",
  tab: "Tab",
  backspace: "⌫",
  delete: "Del",
};

/** One cap per key, modifiers first in the order they were saved. */
export function keyCaps(accelerator: string, platform: string): string[] {
  const modifiers = platform === "darwin" || platform === "web" ? MAC : ELSEWHERE;
  return accelerator
    .split("+")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const key = part.toLowerCase();
      return modifiers[key] ?? NAMED[key] ?? (part.length === 1 ? part.toUpperCase() : part);
    });
}

/** The caps as one run of text: `⌥⇧Space` on the Mac, `Alt+Shift+Space` elsewhere. */
export function keysText(accelerator: string, platform: string): string {
  const caps = keyCaps(accelerator, platform);
  return platform === "darwin" || platform === "web" ? caps.join("") : caps.join("+");
}
