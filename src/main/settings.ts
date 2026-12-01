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
  const position = raw.panelPosition as { x?: unknown; y?: unknown } | undefined;
  if (position && Number.isFinite(position.x) && Number.isFinite(position.y)) {
    settings.panelPosition = { x: Math.round(Number(position.x)), y: Math.round(Number(position.y)) };
  }
  return settings;
}

const MODIFIER = /^(Command|Cmd|Control|Ctrl|CommandOrControl|CmdOrCtrl|Alt|Option|AltGr|Shift|Super|Meta)$/;
const KEY =
  /^([A-Z0-9]|F([1-9]|1[0-9]|2[0-4])|Space|Tab|Backspace|Delete|Return|Enter|Up|Down|Left|Right|Home|End|PageUp|PageDown|Escape|Esc|[`\-=[\];',./\\])$/;

/** An Electron accelerator with at least one modifier, or nothing. */
export function accelerator(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 60) return undefined;
  const parts = value.split("+");
  const key = parts.pop() ?? "";
  if (!KEY.test(key) || parts.length === 0) return undefined;
  if (!parts.every((part) => MODIFIER.test(part))) return undefined;
  return value;
}
