/**
 * The contract between the app's windows and its shell (the Electron main process, or a stand-in on
 * the web). Everything a window needs from the machine goes through here: settings, the pairing,
 * the panel's own window, the menu bar. The device key crosses it in one direction only.
 */

export type ThemeChoice = "system" | "light" | "dark";
export type Language = "pt-BR" | "en";

export interface AppSettings {
  /** Address of the Ravi server's gateway. */
  serverUrl: string;
  /** Global shortcut that shows and hides the panel, as an Electron accelerator. */
  hotkey: string;
  /** Global shortcut that mutes and unmutes during a call. Empty turns it off. */
  muteHotkey: string;
  /** Session chosen last. */
  session: string;
  micId?: string;
  micLabel?: string;
  outputId?: string;
  outputLabel?: string;
  /** Short sound cues: connected, approval waiting, result ready, ended. */
  sounds: boolean;
  theme: ThemeChoice;
  language: Language;
  launchAtLogin: boolean;
  /** Where the panel was left, in screen points. Unset: the default corner. */
  panelPosition?: { x: number; y: number };
}

export const DEFAULT_SETTINGS: AppSettings = {
  serverUrl: "http://127.0.0.1:4211",
  hotkey: "Alt+Shift+Space",
  muteHotkey: "Alt+Shift+M",
  session: "",
  sounds: true,
  theme: "system",
  language: "pt-BR",
  launchAtLogin: false,
};

export type MicPermission = "granted" | "denied" | "not-determined" | "restricted" | "unknown";

export interface Pairing {
  /** A key is stored for this address. */
  paired: boolean;
  /** When the key was saved. Keys last 30 days from when they were issued. */
  savedAt?: number;
  /** Last characters of the key, so the person can tell which one is stored. */
  hint?: string;
}

export interface ShellState {
  settings: AppSettings;
  pairing: Pairing;
  micPermission: MicPermission;
  /** False when another app holds the shortcut. */
  hotkeyActive: boolean;
  muteHotkeyActive: boolean;
  appVersion: string;
  platform: "darwin" | "linux" | "win32" | "web";
  /** The system's appearance right now. */
  dark: boolean;
}

export type CheckCode =
  | "OK"
  | "BAD_ADDRESS"
  | "SERVER_UNREACHABLE"
  | "NOT_RAVI"
  | "NO_KEY"
  | "KEY_EXPIRED"
  | "KEY_INVALID"
  | "NO_SESSIONS"
  | "LIVE_NOT_READY"
  | "UNKNOWN";

/** The result of "Testar": each step that passed, and the first that did not. */
export interface ConnectionCheck {
  code: CheckCode;
  /** The server answered at this address. */
  reached: boolean;
  serverVersion?: string;
  /** The key was accepted. */
  authorized: boolean;
  /** Sessions this key may call. */
  sessions: string[];
  detail?: string;
}

/** What the menu bar shows about the call. Sent by the panel on every change that matters. */
export interface CallBadge {
  phase: "idle" | "starting" | "live" | "reconnecting" | "ended" | "failed";
  session: string;
  startedAt?: number;
  muted: boolean;
  /** Approvals waiting for a tap. */
  approvals: number;
  /** The session is working on something. */
  working: boolean;
}

export type ShellCommand =
  /** The panel was shown by the shortcut or the menu bar. */
  | { type: "shown"; by: "hotkey" | "tray" | "app" }
  | { type: "hidden" }
  | { type: "toggle-mute" }
  | { type: "hang-up" }
  | { type: "start"; session?: string };

export type SettingsTab = "pairing" | "audio" | "general";

export interface Shell {
  getState(): Promise<ShellState>;
  onState(listener: (state: ShellState) => void): () => void;
  saveSettings(patch: Partial<AppSettings>): Promise<ShellState>;
  /** Stores the address and the key, then runs the same check as `check`. */
  pair(input: { serverUrl: string; key: string }): Promise<ConnectionCheck>;
  /** Checks the stored pairing, or the given address and key without storing them. */
  check(input?: { serverUrl?: string; key?: string }): Promise<ConnectionCheck>;
  /** Looks for a Ravi server on this machine. */
  findServer(): Promise<{ url: string; version?: string } | null>;
  forgetKey(): Promise<ShellState>;
  askMicrophone(): Promise<MicPermission>;
  openMicrophoneSettings(): Promise<void>;
  openSettings(tab?: SettingsTab): Promise<void>;
  /** The panel's own window. Showing it never takes the keyboard from the app in front. */
  showPanel(): Promise<void>;
  hidePanel(): Promise<void>;
  resizePanel(size: { width: number; height: number }): Promise<void>;
  reportCall(badge: CallBadge): void;
  onCommand(listener: (command: ShellCommand) => void): () => void;
  /** The panel does not take keyboard focus, so the web clipboard is not available to it. */
  copyText(text: string): Promise<void>;
  /** Opens the session in the Ravi app or site that knows how to show it. */
  openExternal(url: string): Promise<void>;
  quit(): Promise<void>;
}

export const IPC = {
  getState: "shell:get-state",
  state: "shell:state",
  saveSettings: "shell:save-settings",
  pair: "shell:pair",
  check: "shell:check",
  findServer: "shell:find-server",
  forgetKey: "shell:forget-key",
  askMicrophone: "shell:ask-microphone",
  openMicrophoneSettings: "shell:open-microphone-settings",
  openSettings: "shell:open-settings",
  showPanel: "shell:show-panel",
  hidePanel: "shell:hide-panel",
  resizePanel: "shell:resize-panel",
  reportCall: "shell:report-call",
  command: "shell:command",
  copyText: "shell:copy-text",
  openExternal: "shell:open-external",
  quit: "shell:quit",
} as const;

/** The origin every window of the app is served from. */
export const APP_SCHEME = "app";
export const APP_HOST = "ravi";
export const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;

/** The only commands of the server the windows may reach through the shell. */
const RELAYED_COMMANDS: ReadonlySet<string> = new Set([
  "targets/list",
  "profiles/list",
  "engines/check",
  "calls/start",
  "calls/connect",
  "calls/end",
  "calls/list",
  "calls/show",
  "calls/events",
  "calls/silence",
  "calls/cancel-turn",
  "calls/approve",
  "calls/deny",
]);

const VOICE_COMMAND = /^\/api\/v1\/voice\/([a-z-]+\/[a-z-]+)$/;
const VOICE_STREAM = /^\/api\/v1\/_stream\/voice\/[A-Za-z0-9_.:-]+$/;

/** Nothing else of the gateway is relayed: a window can call, never administer. */
export function isRelayedPath(method: string, pathname: string): boolean {
  const verb = method.toUpperCase();
  if (verb === "POST") {
    const command = VOICE_COMMAND.exec(pathname)?.[1];
    return command !== undefined && RELAYED_COMMANDS.has(command);
  }
  if (verb === "GET") return pathname === "/api/v1/_meta/version" || VOICE_STREAM.test(pathname);
  return false;
}

/** An address the app will talk to: http or https, no credentials, no path beyond a prefix. */
export function normalizeServerUrl(input: string): string | null {
  const text = input.trim();
  if (!text) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password || !url.hostname) return null;
  const path = url.pathname.replace(/\/+$/, "");
  return `${url.protocol}//${url.host}${path}`;
}

/** True for an address on this machine, where plain http does not leave it. */
export function isLoopback(serverUrl: string): boolean {
  try {
    const host = new URL(serverUrl).hostname.replace(/^\[|\]$/g, "");
    return host === "localhost" || host === "::1" || /^127\.\d+\.\d+\.\d+$/.test(host);
  } catch {
    return false;
  }
}
