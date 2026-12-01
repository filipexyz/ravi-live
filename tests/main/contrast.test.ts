import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The panel floats over wallpapers nobody chose. Every text colour must stay readable on the glass
 * whatever is behind it: the worst cases are pure black and pure white. This reads the real tokens,
 * so a colour changed in `tokens.css` is checked the moment it changes.
 */

type Rgba = [number, number, number, number];

// Comments go first: one of them sits right before the first selector.
const css = readFileSync(resolve("src/renderer/styles/tokens.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** The declarations of one theme: the shared `:root` block first, then the theme's own. */
function tokens(theme: "dark" | "light"): Map<string, string> {
  const found = new Map<string, string>();
  const blocks = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)];
  for (const [, selector, body] of blocks) {
    const names = selector!.split(",").map((part) => part.trim());
    const shared = names.includes(":root");
    const own = names.includes(`:root[data-theme="${theme}"]`);
    // The block that starts with a bare `:root` and also names the dark theme is the dark theme.
    const isTheme = names.some((name) => name.startsWith(":root[data-theme="));
    if (!(own || (shared && !isTheme))) continue;
    for (const [, name, value] of body!.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) found.set(name!, value!.trim());
  }
  return found;
}

function parse(value: string): Rgba {
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex) {
    const n = Number.parseInt(hex[1]!, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1];
  }
  const rgba = /^rgba?\(([^)]+)\)$/i.exec(value);
  if (rgba) {
    const parts = rgba[1]!.split(",").map((part) => Number(part.trim()));
    return [parts[0]!, parts[1]!, parts[2]!, parts[3] ?? 1];
  }
  throw new Error(`cannot read the colour "${value}"`);
}

function over(top: Rgba, bottom: Rgba): Rgba {
  const a = top[3];
  return [0, 1, 2].map((i) => top[i]! * a + bottom[i]! * (1 - a)).concat(1) as Rgba;
}

function luminance([r, g, b]: Rgba): number {
  const channel = (value: number) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(text: Rgba, ground: Rgba): number {
  const a = luminance(over(text, ground));
  const b = luminance(ground);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

const BLACK: Rgba = [0, 0, 0, 1];
const WHITE: Rgba = [255, 255, 255, 1];
const MINIMUM = 4.5;

describe.each(["dark", "light"] as const)("contrast in the %s theme", (theme) => {
  const all = tokens(theme);
  const token = (name: string): Rgba => {
    const value = all.get(name);
    if (!value) throw new Error(`${name} is not defined for the ${theme} theme`);
    return parse(value);
  };
  const inks = ["--ink", "--ink-2", "--ink-3", "--ink-machine", "--work", "--stop"];

  it.each([
    ["black", BLACK],
    ["white", WHITE],
  ] as const)("keeps every ink readable on the glass over pure %s", (_name, behind) => {
    const glass = over(token("--glass"), behind);
    for (const ink of inks) {
      expect(contrast(token(ink), glass), `${ink} on the glass`).toBeGreaterThanOrEqual(MINIMUM);
    }
    // The session's band is the glass with one more tint over it.
    const band = over(token("--back-room"), glass);
    for (const ink of inks) {
      expect(contrast(token(ink), band), `${ink} on the work band`).toBeGreaterThanOrEqual(MINIMUM);
    }
    // "Encerrar": red words on a red wash.
    const wash = over(token("--stop-wash"), glass);
    expect(contrast(token("--stop"), wash), "--stop on its wash").toBeGreaterThanOrEqual(MINIMUM);
    // Buttons at rest and under the pointer.
    for (const fill of ["--button", "--button-hover"]) {
      expect(contrast(token("--ink"), over(token(fill), glass)), `--ink on ${fill}`).toBeGreaterThanOrEqual(MINIMUM);
    }
    // The marked row of the picker: second-rank text on the same wash.
    const row = over(token("--button"), glass);
    expect(contrast(token("--ink-2"), row), "--ink-2 on the marked row").toBeGreaterThanOrEqual(MINIMUM);
    // A command to copy sits in a field, on the glass.
    const field = over(token("--field"), glass);
    expect(contrast(token("--ink-machine"), field), "--ink-machine in a field").toBeGreaterThanOrEqual(MINIMUM);
  });

  it("keeps every ink readable where there is no glass at all", () => {
    const solid = token("--glass-solid");
    for (const ink of inks) {
      expect(contrast(token(ink), solid), `${ink} on the opaque panel`).toBeGreaterThanOrEqual(MINIMUM);
    }
  });

  it("keeps the fills readable: the request, the muted microphone, the inverted chip", () => {
    expect(contrast(token("--on-mark"), token("--mark"))).toBeGreaterThanOrEqual(MINIMUM);
    expect(contrast(token("--on-mark-2"), token("--mark"))).toBeGreaterThanOrEqual(MINIMUM);
    expect(contrast(token("--on-stop"), token("--stop-fill"))).toBeGreaterThanOrEqual(MINIMUM);
    expect(contrast(token("--on-ink"), token("--ink"))).toBeGreaterThanOrEqual(MINIMUM);
  });

  it("keeps the thinner tint for native vibrancy readable over what the system puts behind it", () => {
    // macOS never shows the wallpaper raw behind a vibrant window: its own material sits in
    // between, dark in the dark appearance and light in the light one. These are that range.
    const material: Rgba[] = theme === "dark" ? [BLACK, [84, 84, 84, 1]] : [[170, 170, 170, 1], WHITE];
    for (const behind of material) {
      const glass = over(token("--glass-thin"), behind);
      for (const ink of inks) {
        expect(contrast(token(ink), glass), `${ink} on the thin glass`).toBeGreaterThanOrEqual(MINIMUM);
      }
    }
  });
});
