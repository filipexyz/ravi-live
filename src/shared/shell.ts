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
  /**
   * Where the panel was left, in screen points: the corner on the edge it holds (its top edge, or
   * its bottom edge when `anchor` says so). Unset: the default corner.
   */
  panelPosition?: { x: number; y: number; anchor?: PanelAnchor };
}

/** The edge of the panel that stays put when its height changes. Its controls sit along it. */
export type PanelAnchor = "top" | "bottom";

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
  /**
   * A key is stored but this Mac cannot read it back (the Keychain refused, or the file was
   * changed by hand). Pairing again is the way out.
   */
  unreadable?: boolean;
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
  /** The mute shortcut is held only during a call: false outside one is not a fault. */
  muteHotkeyActive: boolean;
  /** There is a call to mute right now. With it, a mute shortcut that is not held is one another app has. */
  callLive: boolean;
  appVersion: string;
  platform: "darwin" | "linux" | "win32" | "web";
  /** The system's appearance right now. */
  dark: boolean;
  /** Which edge the panel's window holds. The panel puts its fixed part there and grows away from it. */
  panelAnchor: PanelAnchor;
  /**
   * The panel's window is on screen. The "shown" and "hidden" commands say when that changes; this
   * says how it is, for a page that loaded (or loaded again) with the window already up.
   */
  panelVisible: boolean;
  /**
   * The tallest the panel's window can be where it sits: the room from the edge it holds to the far
   * end of the screen. Left out when the shell has no such limit to give.
   */
  panelRoom?: number;
}

export type CheckCode =
  | "OK"
  | "BAD_ADDRESS"
  | "SERVER_UNREACHABLE"
  | "NOT_RAVI"
  /** Plain http to another machine: the key would cross the network readable. Asked before sending. */
  | "INSECURE_ADDRESS"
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
  /** The server said its live voice is ready. Left out when it did not say. */
  live?: boolean;
  /** The server accepted the key and this Mac could not store it. Nothing was paired. */
  keyNotSaved?: boolean;
  /** The server's own code for what stopped the test. Never something that went wrong on this Mac. */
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
  /** When the first of them expires, if it said. The menu bar counts down to it. */
  approvalDue?: number;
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
  /**
   * Runs the same check as `check` and, when the server accepts the key, stores the address and
   * the key. `allowInsecure` is the person saying yes to plain http on a network.
   */
  pair(input: { serverUrl: string; key: string; allowInsecure?: boolean }): Promise<ConnectionCheck>;
  /** Checks the stored pairing, or the given address and key without storing them. */
  check(input?: { serverUrl?: string; key?: string; allowInsecure?: boolean }): Promise<ConnectionCheck>;
  /** Looks for a Ravi server on this machine. */
  findServer(): Promise<{ url: string; version?: string } | null>;
  forgetKey(): Promise<ShellState>;
  askMicrophone(): Promise<MicPermission>;
  openMicrophoneSettings(): Promise<void>;
  openSettings(tab?: SettingsTab): Promise<void>;
  /**
   * The panel's own window. During a call it never takes the keyboard from the app in front, not
   * even on a click; with no call it is a picker and takes it like any search field.
   */
  showPanel(): Promise<void>;
  hidePanel(): Promise<void>;
  resizePanel(size: { width: number; height: number }): Promise<void>;
  reportCall(badge: CallBadge): void;
  onCommand(listener: (command: ShellCommand) => void): () => void;
  /** In a call the panel has no keyboard focus, so the web clipboard is not available to it. */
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

/**
 * An address the app will talk to: http or https, no credentials, no path beyond a prefix. Typed
 * without a scheme, an address on this machine is http and anything else is https: the device key
 * travels in every request.
 */
export function normalizeServerUrl(input: string): string | null {
  const text = input.trim();
  if (!text) return null;
  const explicit = /^[a-z][a-z0-9+.-]*:\/\//i.test(text);
  let url: URL;
  try {
    url = new URL(explicit ? text : `http://${text}`);
    if (!explicit && !isLoopbackHost(url.hostname)) url = new URL(`https://${text}`);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password || !url.hostname) return null;
  const path = url.pathname.replace(/\/+$/, "");
  return `${url.protocol}//${url.host}${path}`;
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "localhost" || host === "::1" || /^127\.\d+\.\d+\.\d+$/.test(host);
}

/** True for an address on this machine, where plain http does not leave it. */
export function isLoopback(serverUrl: string): boolean {
  try {
    return isLoopbackHost(new URL(serverUrl).hostname);
  } catch {
    return false;
  }
}

/** Plain http to another machine: whoever sits on the network between the two reads the key. */
export function isInsecure(serverUrl: string): boolean {
  try {
    return new URL(serverUrl).protocol === "http:" && !isLoopback(serverUrl);
  } catch {
    return false;
  }
}
