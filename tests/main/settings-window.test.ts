import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { accelerator } from "../../src/main/settings.js";
import { enSettings, ptSettings } from "../../src/renderer/lib/words-settings.js";
import { isAccelerator, type KeyPlatform, recordKey } from "../../src/renderer/settings/accelerator.js";

describe("the recorder and the shell agree on what a shortcut is", () => {
  const codes = [
    ...[..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map((letter) => `Key${letter}`),
    ...[..."0123456789"].map((digit) => `Digit${digit}`),
    ...Array.from({ length: 24 }, (_, index) => `F${index + 1}`),
    ...["Space", "Tab", "Backspace", "Delete", "Enter", "NumpadEnter", "Home", "End", "PageUp", "PageDown"],
    ...["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"],
    ...["Backquote", "Minus", "Equal", "BracketLeft", "BracketRight", "Semicolon", "Quote", "Comma", "Period"],
    ...["Slash", "Backslash", "Numpad5", "NumpadAdd", "IntlBackslash", "CapsLock", "ContextMenu", "PrintScreen"],
  ];
  const platforms: KeyPlatform[] = ["darwin", "linux", "win32", "web"];

  it("records nothing the shell would drop, and refuses nothing it would keep", () => {
    let recorded = 0;
    for (const platform of platforms) {
      for (const code of codes) {
        for (let mask = 0; mask < 16; mask++) {
          const press = {
            code,
            ctrlKey: (mask & 1) > 0,
            altKey: (mask & 2) > 0,
            shiftKey: (mask & 4) > 0,
            metaKey: (mask & 8) > 0,
          };
          const result = recordKey(press, platform);
          const where = `${platform} ${code} ${mask}`;
          if (result.kind === "accelerator") {
            recorded += 1;
            expect(accelerator(result.accelerator), where).toBe(result.accelerator);
          } else {
            expect(result.kind, where).toBe("refused");
            // Without a safe modifier the shell would refuse it too, whatever the key.
            if (result.kind === "refused" && result.reason === "modifier") {
              expect(press.ctrlKey || press.altKey || press.metaKey, where).toBe(false);
            }
          }
        }
      }
    }
    expect(recorded).toBeGreaterThan(3000);
  });

  it("judges a written shortcut the same way", () => {
    const written = [
      "Alt+Shift+Space",
      "Alt+Shift+M",
      "Command+K",
      "CmdOrCtrl+Shift+F12",
      "Super+`",
      "Option+Return",
      "A",
      "Shift+A",
      "Alt+Alt+A",
      "Alt+Option+A",
      "Ctrl+Control+A",
      "Alt+",
      "+A",
      "Alt+Plus",
      "Hyper+A",
      "constructor+A",
      "",
      `Alt+${"A".repeat(60)}`,
    ];
    for (const value of written) expect(isAccelerator(value), value).toBe(accelerator(value) !== undefined);
  });
});

// ---------------------------------------------------------------------------
// The look: contrast and the smallest type, read from the stylesheets themselves.
// ---------------------------------------------------------------------------

const tokens = readFileSync("src/renderer/styles/tokens.css", "utf8");
const sheet = readFileSync("src/renderer/settings/settings.css", "utf8");

/** The custom properties declared in the blocks whose selector matches exactly. */
function declared(css: string, selector: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [, selectors, body] of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const names = selectors!.split(",").map((name) => name.trim().replace(/\s+/g, " "));
    if (!names.includes(selector)) continue;
    for (const [, name, value] of body!.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[name!] = value!.trim();
  }
  return out;
}

type Rgba = [number, number, number, number];

function colour(text: string): Rgba {
  const hex = /^#([0-9a-f]{6})$/i.exec(text)?.[1];
  if (hex) return [0, 2, 4].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)).concat(1) as Rgba;
  const parts = /^rgba?\(([^)]+)\)$/
    .exec(text)?.[1]
    ?.split(",")
    .map((part) => Number(part.trim()));
  if (parts && parts.length >= 3) return [parts[0]!, parts[1]!, parts[2]!, parts[3] ?? 1];
  throw new Error(`not a colour this test can read: ${text}`);
}

/** `top` laid over an opaque `under`. */
function over(top: Rgba, under: Rgba): Rgba {
  const [r, g, b, a] = top;
  return [r * a + under[0] * (1 - a), g * a + under[1] * (1 - a), b * a + under[2] * (1 - a), 1];
}

function luminance([r, g, b]: Rgba): number {
  const linear = (value: number) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function contrast(text: Rgba, ground: Rgba): number {
  const [light, dark] = [luminance(over(text, ground)), luminance(ground)].sort((a, b) => b - a) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

describe.each(["dark", "light"] as const)("the settings window in the %s theme", (theme) => {
  const shared = { ...declared(tokens, ":root"), ...declared(tokens, `:root[data-theme="${theme}"]`) };
  const own = {
    ...declared(sheet, ".settings"),
    ...(theme === "light" ? declared(sheet, ':root[data-theme="light"] .settings') : {}),
  };
  const value = (name: string): Rgba => {
    let text = own[name] ?? shared[name];
    // The window points the shared names at its own values.
    for (let hops = 0; text?.startsWith("var(") && hops < 4; hops++) {
      const target = /^var\((--[\w-]+)\)$/.exec(text)?.[1] ?? "";
      text = shared[target] ?? own[target];
    }
    if (!text) throw new Error(`${name} is not defined for the ${theme} theme`);
    return colour(text);
  };
  const window = value("--window");
  const field = over(value("--field"), window);
  const button = over(value("--button"), window);
  const pressed = over(value("--button-hover"), window);
  const chosen = over(value("--chosen"), button);
  const wash = over(value("--stop-wash"), window);

  const pairs: Array<[string, Rgba, Rgba]> = [
    ["text on the window", value("--ink"), window],
    ["second text on the window", value("--ink-2"), window],
    ["third text on the window", value("--ink-3"), window],
    ["machine text on the window", value("--ink-machine"), window],
    ["red text on the window", value("--stop"), window],
    ["text in a field", value("--ink"), field],
    ["a placeholder in a field", value("--ink-3"), field],
    ["a note in a field", value("--ink-2"), field],
    ["text on a button", value("--ink"), button],
    ["second text on a button", value("--ink-2"), button],
    ["text on a button under the pointer", value("--ink"), pressed],
    ["the chosen segment", value("--ink"), chosen],
    ["the primary button", value("--on-ink"), over(value("--ink"), window)],
    ["the primary button under the pointer", value("--on-ink"), over(value("--ink-2"), window)],
    ["red text on its wash", value("--stop"), wash],
  ];

  it.each(pairs)("reads at 4.5:1 or better: %s", (_name, text, ground) => {
    expect(contrast(text, ground)).toBeGreaterThanOrEqual(4.5);
  });

  it("sets no text under 11 px", () => {
    const sizes = { ...shared, ...own };
    const px = (text: string): number => {
      const direct = /^([\d.]+)px$/.exec(text)?.[1];
      if (direct) return Number(direct);
      const floor = /^max\(([\d.]+)px,\s*var\((--[\w-]+)\)\)$/.exec(text);
      if (floor) return Math.max(Number(floor[1]), px(sizes[floor[2]!] ?? ""));
      const name = /^var\((--[\w-]+)\)$/.exec(text)?.[1];
      if (name && sizes[name]) return px(sizes[name]);
      throw new Error(`not a size this test can read: ${text}`);
    };
    const fonts = [...sheet.matchAll(/font:\s*(?:\d{3}\s+)?([^/;\s]+(?:\([^;/]*\))?)\s*\//g)].map((match) => match[1]!);
    expect(fonts.length).toBeGreaterThan(20);
    for (const size of fonts) expect(px(size), size).toBeGreaterThanOrEqual(11);
    // Sizes are only ever set through the `font` shorthand, so the list above is all of them.
    expect(sheet).not.toMatch(/font-size\s*:/);
  });
});

describe("a long list of sessions in the settings window", () => {
  /** The declarations of one rule, by its exact selector. */
  const rule = (selector: string): string => {
    for (const [, selectors, body] of sheet.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (selectors!.split(",").some((name) => name.trim().replace(/\s+/g, " ") === selector)) return body!;
    }
    throw new Error(`no rule for ${selector}`);
  };

  it("may break between names, and inside a name wider than the line", () => {
    const name = rule(".settings .check-name");
    // Nothing that forbids a break: with it, fourteen sessions made one line 1389 px wide.
    expect(name).not.toMatch(/white-space\s*:\s*(pre|nowrap)\s*;/);
    expect(name).toMatch(/display\s*:\s*inline-block/);
    expect(name).toMatch(/max-width\s*:\s*100%/);
    expect(name).toMatch(/overflow-wrap\s*:\s*anywhere/);
  });

  it("never scrolls the window sideways", () => {
    expect(rule(".settings .content")).toMatch(/overflow-x\s*:\s*hidden/);
  });
});

// ---------------------------------------------------------------------------
// The words
// ---------------------------------------------------------------------------

describe("the words of the settings window", () => {
  const outcomes = [
    "BAD_ADDRESS",
    "SERVER_UNREACHABLE",
    "NOT_RAVI",
    "NO_KEY",
    "KEY_EXPIRED",
    "KEY_INVALID",
    "NO_SESSIONS",
    "LIVE_NOT_READY",
    "UNKNOWN",
    "DROPPED",
    "NOT_SAVED",
  ];

  it("have a sentence and a fix for every way a test can stop", () => {
    for (const outcome of outcomes) {
      expect(ptSettings, outcome).toHaveProperty([`check.${outcome}`]);
      expect(ptSettings, outcome).toHaveProperty([`fix.${outcome}`]);
    }
    expect(ptSettings).toHaveProperty(["check.OK"]);
    expect(ptSettings).toHaveProperty(["check.INSECURE_ADDRESS"]);
    // Passed, with the live voice not confirmed: its own sentence, not the one of a clean pass.
    expect(ptSettings).toHaveProperty(["check.UNCONFIRMED"]);
    expect(ptSettings).toHaveProperty(["fix.UNCONFIRMED"]);
  });

  it("point at nothing by a number: the same sentence shows where the steps carry none", () => {
    for (const catalog of [ptSettings, enSettings]) {
      for (const [key, text] of Object.entries(catalog)) {
        if (key.startsWith("fix.") || key.startsWith("check.")) expect(text, key).not.toMatch(/\b(passo|step)\s+\d/i);
      }
    }
  });

  it("name no vendor, model or engine, in either language", () => {
    const named = /openai|gpt|gemini|anthropic|claude|elevenlabs|deepgram|whisper|realtime|webrtc|electron|chromium/i;
    for (const catalog of [ptSettings, enSettings]) {
      for (const [key, text] of Object.entries(catalog)) expect(text, key).not.toMatch(named);
    }
  });

  it("keep the same blanks to fill in both languages", () => {
    const blanks = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
    for (const key of Object.keys(ptSettings) as Array<keyof typeof ptSettings>) {
      expect(blanks(enSettings[key]), key).toEqual(blanks(ptSettings[key]));
    }
  });
});
