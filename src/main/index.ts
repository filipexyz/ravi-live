import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  app,
  BrowserWindow,
  clipboard,
  globalShortcut,
  type IpcMainInvokeEvent,
  ipcMain,
  nativeTheme,
  net,
  powerSaveBlocker,
  protocol,
  safeStorage,
  session,
  shell,
  systemPreferences,
} from "electron";
import {
  APP_ORIGIN,
  APP_SCHEME,
  type AppSettings,
  type CallBadge,
  type ConnectionCheck,
  IPC,
  type MicPermission,
  normalizeServerUrl,
  type SettingsTab,
  type ShellState,
} from "../shared/shell.js";
import { checkConnection, type Fetcher, findServer } from "./gateway.js";
import { MenuBar } from "./menu-bar.js";
import { Panel } from "./panel.js";
import { createAppHandler } from "./relay.js";
import { KeyStore } from "./secret.js";
import { SettingsStore, sanitize } from "./settings.js";

const here = dirname(fileURLToPath(import.meta.url));
const preload = join(here, "../preload/index.cjs");
const rendererDir = join(here, "../renderer");
const devServerUrl = process.env.ELECTRON_RENDERER_URL?.replace(/\/+$/, "");

// Tests and side-by-side builds keep their own state.
if (process.env.RAVI_VOICE_USER_DATA) app.setPath("userData", process.env.RAVI_VOICE_USER_DATA);

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true },
  },
]);

// Ravi's voice starts playing when the call connects, not on a click inside the panel.
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");

let settings: SettingsStore;
let keys: KeyStore;
let panel: Panel | null = null;
let menuBar: MenuBar | null = null;
let settingsWindow: BrowserWindow | null = null;
let badge: CallBadge = { phase: "idle", session: "", muted: false, approvals: 0, working: false };
let hotkeyActive = false;
let muteHotkeyActive = false;
let awake: number | null = null;

const fetcher: Fetcher = (url, init) => net.fetch(url, init);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => panel?.show("app"));
  void app.whenReady().then(start);
}

function start(): void {
  const userData = app.getPath("userData");
  settings = new SettingsStore(userData);
  // Linux test machines have no keyring; the Mac always has the Keychain.
  if (process.platform === "linux" && process.env.RAVI_VOICE_TEST_KEYSTORE === "1")
    safeStorage.setUsePlainTextEncryption(true);
  keys = new KeyStore(userData, {
    available: () => safeStorage.isAsyncEncryptionAvailable(),
    encrypt: (text) => safeStorage.encryptStringAsync(text),
    decrypt: async (data) => (await safeStorage.decryptStringAsync(data)).result,
  });
  nativeTheme.themeSource = settings.get().theme;

  // A menu-bar app: no Dock icon, no window of its own until asked.
  if (process.platform === "darwin") app.setActivationPolicy("accessory");

  protocol.handle(
    APP_SCHEME,
    createAppHandler({
      rendererDir,
      devServerUrl,
      serverUrl: () => settings.get().serverUrl,
      keyFor: (serverUrl) => keys.keyFor(serverUrl),
      fetch: (url, init) => net.fetch(url, init),
      log: (message, detail) => console.warn(`[relay] ${message}`, detail ?? ""),
    }),
  );
  lockDownWebContents();
  allowMicrophone();
  registerIpc();

  panel = new Panel({
    preload,
    url: `${APP_ORIGIN}/panel.html`,
    position: settings.get().panelPosition,
    onMoved: (position) => settings.save({ panelPosition: position }),
    onVisibility: () => undefined,
  });
  menuBar = new MenuBar({
    resourcesDir: join(app.getAppPath(), "resources"),
    language: () => settings.get().language,
    hotkey: () => (hotkeyActive ? settings.get().hotkey : ""),
    onToggle: () => panel?.toggle("tray"),
    onMute: () => panel?.send({ type: "toggle-mute" }),
    onHangUp: () => panel?.send({ type: "hang-up" }),
    onSettings: () => openSettings(),
    onQuit: () => quit(),
  });
  registerHotkeys();
  nativeTheme.on("updated", () => broadcast());

  // Nothing to talk to yet: start with the pairing window. Otherwise stay out of the way.
  if (!keys.pairing(settings.get().serverUrl).paired) openSettings("pairing");
  else if (process.env.RAVI_VOICE_SHOW_PANEL === "1") panel.show("app");
}

app.on("window-all-closed", () => {
  // The app lives in the menu bar; closing a window is not quitting.
});
app.on("before-quit", () => panel?.destroy());
app.on("will-quit", () => globalShortcut.unregisterAll());

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

function state(): ShellState {
  const current = settings.get();
  return {
    settings: current,
    pairing: keys.pairing(current.serverUrl),
    micPermission: micPermission(),
    hotkeyActive,
    muteHotkeyActive,
    appVersion: app.getVersion(),
    platform: process.platform === "darwin" ? "darwin" : process.platform === "win32" ? "win32" : "linux",
    dark: nativeTheme.shouldUseDarkColors,
  };
}

function broadcast(): void {
  const current = state();
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send(IPC.state, current);
  }
}

function micPermission(): MicPermission {
  if (process.platform !== "darwin") return "granted";
  return systemPreferences.getMediaAccessStatus("microphone");
}

// ---------------------------------------------------------------------------
// Windows
// ---------------------------------------------------------------------------

function openSettings(tab: SettingsTab = "pairing"): void {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    void settingsWindow.loadURL(`${APP_ORIGIN}/settings.html#${tab}`);
    settingsWindow.show();
    settingsWindow.focus();
    return;
  }
  // An ordinary window: it takes the keyboard, so the app shows in the Dock while it is open.
  if (process.platform === "darwin") void app.dock?.show();
  settingsWindow = new BrowserWindow({
    width: 560,
    height: 660,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    title: "Ravi Voz",
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#17181c" : "#f4f3f0",
    webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
  });
  settingsWindow.once("ready-to-show", () => {
    settingsWindow?.show();
    if (process.platform === "darwin") app.focus({ steal: true });
  });
  settingsWindow.on("closed", () => {
    settingsWindow = null;
    if (process.platform === "darwin") app.dock?.hide();
  });
  void settingsWindow.loadURL(`${APP_ORIGIN}/settings.html#${tab}`);
}

/** The windows show the app and nothing else: no navigation away, no new windows, no webviews. */
function lockDownWebContents(): void {
  app.on("web-contents-created", (_event, contents) => {
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", (event, url) => {
      if (!isOurs(url)) event.preventDefault();
    });
    contents.on("will-attach-webview", (event) => event.preventDefault());
  });
}

/** The microphone and the choice of speaker, for the app's own windows only. Never the camera. */
function allowMicrophone(): void {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((contents, permission, callback, details) => {
    if (!isOurs(contents.getURL())) return callback(false);
    if (permission === "media") {
      const types = (details as { mediaTypes?: string[] }).mediaTypes ?? [];
      return callback(types.length > 0 && types.every((type) => type === "audio"));
    }
    callback(permission === "speaker-selection");
  });
  ses.setPermissionCheckHandler((_contents, permission, origin, details) => {
    if (!isOurs(origin)) return false;
    if (permission === "media") return (details as { mediaType?: string }).mediaType !== "video";
    return permission === "speaker-selection";
  });
}

function isOurs(url: string): boolean {
  return url === APP_ORIGIN || url.startsWith(`${APP_ORIGIN}/`);
}

// ---------------------------------------------------------------------------
// Shortcuts and the menu bar
// ---------------------------------------------------------------------------

function registerHotkeys(): void {
  globalShortcut.unregisterAll();
  const current = settings.get();
  hotkeyActive = register(current.hotkey, () => panel?.toggle("hotkey"));
  // The mute shortcut is held only while there is a call to mute.
  const inCall = badge.phase === "live" || badge.phase === "reconnecting";
  muteHotkeyActive = inCall && register(current.muteHotkey, () => panel?.send({ type: "toggle-mute" }));
}

function register(accelerator: string, run: () => void): boolean {
  if (!accelerator) return false;
  try {
    return globalShortcut.register(accelerator, run);
  } catch {
    return false;
  }
}

function onBadge(next: CallBadge): void {
  const wasInCall = badge.phase === "live" || badge.phase === "reconnecting";
  const inCall = next.phase === "live" || next.phase === "reconnecting";
  badge = next;
  menuBar?.update(next);
  if (wasInCall !== inCall) {
    registerHotkeys();
    broadcast();
    // The call's timers and audio must not be napped while the panel is hidden.
    if (inCall && awake === null) awake = powerSaveBlocker.start("prevent-app-suspension");
    if (!inCall && awake !== null) {
      powerSaveBlocker.stop(awake);
      awake = null;
    }
  }
}

function quit(): void {
  panel?.send({ type: "hang-up" });
  // Give the hang-up a moment to reach the server; the call would otherwise stay open and billed.
  setTimeout(() => app.quit(), badge.phase === "idle" || badge.phase === "ended" || badge.phase === "failed" ? 0 : 600);
}

// ---------------------------------------------------------------------------
// What the windows may ask for
// ---------------------------------------------------------------------------

function registerIpc(): void {
  const handle = <T>(channel: string, run: (event: IpcMainInvokeEvent, ...args: unknown[]) => T | Promise<T>) => {
    ipcMain.handle(channel, (event, ...args) => {
      if (!isOurs(event.senderFrame?.url ?? "")) throw new Error("FORBIDDEN");
      return run(event, ...args);
    });
  };

  handle(IPC.getState, () => state());

  handle(IPC.saveSettings, (_event, patch) => {
    const before = settings.get();
    const allowed = pick(patch, [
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
    ]);
    // An emptied device choice means "the system default".
    const merged = { ...before, ...allowed };
    if (allowed.micId === "") {
      delete merged.micId;
      delete merged.micLabel;
    }
    if (allowed.outputId === "") {
      delete merged.outputId;
      delete merged.outputLabel;
    }
    const after = settings.save(sanitize(merged));
    if (after.theme !== before.theme) nativeTheme.themeSource = after.theme;
    if (after.hotkey !== before.hotkey || after.muteHotkey !== before.muteHotkey) registerHotkeys();
    if (after.launchAtLogin !== before.launchAtLogin && app.isPackaged) {
      app.setLoginItemSettings({ openAtLogin: after.launchAtLogin });
    }
    broadcast();
    return state();
  });

  handle(IPC.pair, async (_event, input): Promise<ConnectionCheck> => {
    const { serverUrl, key } = (input ?? {}) as { serverUrl?: unknown; key?: unknown };
    const url = normalizeServerUrl(typeof serverUrl === "string" ? serverUrl : "");
    const secret = typeof key === "string" ? key.trim() : "";
    if (!url) return { code: "BAD_ADDRESS", reached: false, authorized: false, sessions: [] };
    if (!secret || secret.length > 4096) return { code: "NO_KEY", reached: false, authorized: false, sessions: [] };
    const check = await checkConnection(fetcher, url, secret);
    // Kept only when the server accepted it; a typo never replaces a working key.
    if (check.authorized) {
      try {
        await keys.save(url, secret);
      } catch (error) {
        return {
          ...check,
          code: "UNKNOWN",
          authorized: false,
          detail: error instanceof Error ? error.message : "KEY_NOT_SAVED",
        };
      }
      const current = settings.get();
      const session = check.sessions.includes(current.session) ? current.session : (check.sessions[0] ?? "");
      settings.save({ serverUrl: url, session });
      broadcast();
    }
    return check;
  });

  handle(IPC.check, async (_event, input): Promise<ConnectionCheck> => {
    const { serverUrl, key } = (input ?? {}) as { serverUrl?: unknown; key?: unknown };
    const url = typeof serverUrl === "string" && serverUrl ? serverUrl : settings.get().serverUrl;
    const normalized = normalizeServerUrl(url);
    const secret =
      typeof key === "string" && key.trim() ? key.trim() : normalized ? await keys.keyFor(normalized) : null;
    return checkConnection(fetcher, url, secret);
  });

  handle(IPC.findServer, () => findServer(fetcher, settings.get().serverUrl));

  handle(IPC.forgetKey, () => {
    keys.clear();
    broadcast();
    return state();
  });

  handle(IPC.askMicrophone, async (): Promise<MicPermission> => {
    if (process.platform === "darwin" && systemPreferences.getMediaAccessStatus("microphone") === "not-determined") {
      await systemPreferences.askForMediaAccess("microphone");
      broadcast();
    }
    return micPermission();
  });

  handle(IPC.openMicrophoneSettings, async () => {
    if (process.platform === "darwin") {
      await shell.openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone");
    }
  });

  handle(IPC.openSettings, (_event, tab) => {
    openSettings(tab === "audio" || tab === "general" ? tab : "pairing");
  });

  handle(IPC.showPanel, () => panel?.show("app"));

  handle(IPC.hidePanel, () => panel?.hide());

  handle(IPC.resizePanel, (event, size) => {
    if (!panel || event.sender !== panel.window.webContents) return;
    const { width, height } = (size ?? {}) as { width?: unknown; height?: unknown };
    if (typeof width === "number" && typeof height === "number") panel.resize({ width, height });
  });

  handle(IPC.copyText, (_event, text) => {
    if (typeof text === "string" && text.length <= 200_000) clipboard.writeText(text);
  });

  handle(IPC.openExternal, async (_event, url) => {
    // Only the web, and only over TLS: nothing a page could turn into running something here.
    if (typeof url === "string" && /^https:\/\/[^\s]+$/i.test(url) && url.length < 2000) await shell.openExternal(url);
  });

  handle(IPC.quit, () => quit());

  ipcMain.on(IPC.reportCall, (event, next) => {
    if (!panel || event.sender !== panel.window.webContents) return;
    onBadge(sanitizeBadge(next));
  });
}

function pick(input: unknown, names: Array<keyof AppSettings>): Partial<AppSettings> {
  const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const name of names) if (name in raw) out[name] = raw[name];
  return out as Partial<AppSettings>;
}

function sanitizeBadge(input: unknown): CallBadge {
  const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const phases = ["idle", "starting", "live", "reconnecting", "ended", "failed"] as const;
  const phase = phases.find((item) => item === raw.phase) ?? "idle";
  return {
    phase,
    session: typeof raw.session === "string" ? raw.session.slice(0, 120) : "",
    startedAt: typeof raw.startedAt === "number" && Number.isFinite(raw.startedAt) ? raw.startedAt : undefined,
    muted: raw.muted === true,
    approvals: typeof raw.approvals === "number" ? Math.max(0, Math.min(99, Math.floor(raw.approvals))) : 0,
    working: raw.working === true,
  };
}
