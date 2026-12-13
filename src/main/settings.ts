import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type AppSettings, DEFAULT_SETTINGS, normalizeServerUrl } from "../shared/shell.js";

/** The app's preferences: one small JSON file in the app's own folder. No secrets in it. */
export class SettingsStore {
  private readonly file: string;
  private current: AppSettings;

  constructor(private readonly dir: string) {
    this.file = join(dir, "settings.json");
    this.current = sanitize(readJson(this.file));
  }

  get(): AppSettings {
    return this.current;
  }

  save(patch: Partial<AppSettings>): AppSettings {
    this.current = sanitize({ ...this.current, ...patch });
    mkdirSync(this.dir, { recursive: true });
    // Written beside and renamed, so a crash never leaves half a file.
    const temp = `${this.file}.tmp`;
    writeFileSync(temp, `${JSON.stringify(this.current, null, 2)}\n`, { mode: 0o600 });
    renameSync(temp, this.file);
    return this.current;
  }
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}

/** Whatever is on disk (or sent by a window) becomes a complete, valid settings object. */
export function sanitize(input: unknown): AppSettings {
  const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const text = (value: unknown, max = 200): string | undefined =>
    typeof value === "string" && value.length <= max ? value : undefined;
  const settings: AppSettings = {
    serverUrl: normalizeServerUrl(text(raw.serverUrl, 500) ?? "") ?? DEFAULT_SETTINGS.serverUrl,
    hotkey: accelerator(raw.hotkey) ?? DEFAULT_SETTINGS.hotkey,
    muteHotkey: raw.muteHotkey === "" ? "" : (accelerator(raw.muteHotkey) ?? DEFAULT_SETTINGS.muteHotkey),
    session: text(raw.session) ?? "",
    sounds: typeof raw.sounds === "boolean" ? raw.sounds : DEFAULT_SETTINGS.sounds,
    theme: raw.theme === "light" || raw.theme === "dark" ? raw.theme : "system",
    language: raw.language === "en" ? "en" : "pt-BR",
    launchAtLogin: raw.launchAtLogin === true,
  };
  const micId = text(raw.micId, 400);
  const outputId = text(raw.outputId, 400);
  if (micId) {
    settings.micId = micId;
    settings.micLabel = text(raw.micLabel) ?? "";
  }
  if (outputId) {
    settings.outputId = outputId;
    settings.outputLabel = text(raw.outputLabel) ?? "";
  }
  const position = raw.panelPosition as { x?: unknown; y?: unknown; anchor?: unknown } | undefined;
  if (position && Number.isFinite(position.x) && Number.isFinite(position.y)) {
    settings.panelPosition = { x: Math.round(Number(position.x)), y: Math.round(Number(position.y)) };
    if (position.anchor === "bottom") settings.panelPosition.anchor = "bottom";
  }
  return settings;
}

/** What a window may change. The server address and the panel's place are the shell's own. */
export const WINDOW_SETTINGS = [
  "hotkey",
  "muteHotkey",
  "session",
  "micId",
  "micLabel",
  "outputId",
  "outputLabel",
  "sounds",
  "theme",
  "language",
  "launchAtLogin",
] as const satisfies ReadonlyArray<keyof AppSettings>;

/** The part of a window's request that it is allowed to change. An emptied device means "the system default". */
export function pickWindowSettings(input: unknown): Partial<AppSettings> {
  const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const name of WINDOW_SETTINGS) if (name in raw) out[name] = raw[name];
  return out as Partial<AppSettings>;
}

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
const KEY =
  /^([A-Z0-9]|F([1-9]|1[0-9]|2[0-4])|Space|Tab|Backspace|Delete|Return|Enter|Up|Down|Left|Right|Home|End|PageUp|PageDown|Escape|Esc|[`\-=[\];',./\\])$/;

/**
 * An Electron accelerator fit for a system-wide shortcut, or nothing. It needs a modifier other
 * than Shift (Shift+A alone would swallow every capital A typed anywhere) and no modifier twice.
 */
export function accelerator(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 60) return undefined;
  const parts = value.split("+");
  const key = parts.pop() ?? "";
  if (!KEY.test(key) || parts.length === 0) return undefined;
  const seen = new Set<string>();
  for (const part of parts) {
    const modifier = Object.hasOwn(MODIFIERS, part) ? MODIFIERS[part] : undefined;
    if (!modifier || seen.has(modifier)) return undefined;
    seen.add(modifier);
  }
  if (seen.size === 1 && seen.has("Shift")) return undefined;
  return value;
}
