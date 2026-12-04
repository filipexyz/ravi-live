import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  app,
  BrowserWindow,
  clipboard,
  globalShortcut,
  type IpcMainInvokeEvent,
  ipcMain,
  Menu,
  nativeTheme,
  net,
  powerSaveBlocker,
  protocol,
  safeStorage,
  screen,
  session,
  shell,
  systemPreferences,
} from "electron";
import {
  APP_ORIGIN,
  APP_SCHEME,
  type CallBadge,
  type ConnectionCheck,
  IPC,
  type MicPermission,
  type SettingsTab,
  type ShellState,
} from "../shared/shell.js";
import { appMenuTemplate } from "./app-menu.js";
import { callLive, callOpen, IDLE_BADGE, sanitizeBadge } from "./badge.js";
import { type Fetcher, findServer } from "./gateway.js";
import { MenuBar } from "./menu-bar.js";
import { OpenCalls } from "./open-calls.js";
import { checkPairing, forgetDevice, type PairingDeps, pairDevice } from "./pairing.js";
import { Panel } from "./panel.js";
import { createAppHandler } from "./relay.js";
import { KeyStore } from "./secret.js";
import { pickWindowSettings, SettingsStore } from "./settings.js";

const here = dirname(fileURLToPath(import.meta.url));
const preload = join(here, "../preload/index.cjs");
const rendererDir = join(here, "../renderer");

/**
 * Switches for development and for the tests. A build someone runs ignores every one of them: they
 * would let another program on the Mac point the app, and the key it holds, somewhere else.
 */
const dev = !app.isPackaged;
const devServerUrl = dev ? process.env.ELECTRON_RENDERER_URL?.replace(/\/+$/, "") : undefined;
// Tests and side-by-side builds keep their own state.
if (dev && process.env.RAVI_LIVE_USER_DATA) app.setPath("userData", process.env.RAVI_LIVE_USER_DATA);
// Nor does it run with a debugger attached to the process that can read the Keychain.
const DEBUG_SWITCHES = ["remote-debugging-port", "remote-debugging-pipe", "inspect", "inspect-brk", "inspect-port"];
const debugged = !dev && DEBUG_SWITCHES.some((name) => app.commandLine.hasSwitch(name));

/** How long quitting may wait for the server to hear that the call ended. It also delays a logout. */
const QUIT_WAIT_MS = 3000;
/** An `activate` in the first moments is the launch itself, not the person asking for the app. */
const LAUNCH_ACTIVATE_MS = 1500;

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
let badge: CallBadge = IDLE_BADGE;
let hotkeyActive = false;
let muteHotkeyActive = false;
let awake: number | null = null;
let startedAt = 0;
let closingDown: Promise<void> | null = null;
let readyToQuit = false;

const fetcher: Fetcher = (url, init) => net.fetch(url, init);

if (debugged) {
  app.exit(1);
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => reveal());
  void app.whenReady().then(start);
}

async function start(): Promise<void> {
  startedAt = Date.now();
  const userData = app.getPath("userData");
  settings = new SettingsStore(userData);
  // Linux test machines have no keyring; the Mac always has the Keychain.
  if (dev && process.platform === "linux" && process.env.RAVI_LIVE_TEST_KEYSTORE === "1")
    safeStorage.setUsePlainTextEncryption(true);
  keys = new KeyStore(userData, {
    available: () => safeStorage.isAsyncEncryptionAvailable(),
    encrypt: (text) => safeStorage.encryptStringAsync(text),
    decrypt: async (data) => (await safeStorage.decryptStringAsync(data)).result,
  });
  nativeTheme.themeSource = settings.get().theme;

  // A menu-bar app: no Dock icon, no window of its own until asked.
  if (process.platform === "darwin") app.setActivationPolicy("accessory");
  setAppMenu();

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

  // Read once now: a key that is on disk but cannot be read back is not a pairing.
  await keys.load();

  panel = new Panel({
    preload,
    url: `${APP_ORIGIN}/panel.html`,
    position: settings.get().panelPosition,
    onMoved: (position) => settings.save({ panelPosition: position }),
    onAnchor: () => broadcast(),
    onVisibility: () => undefined,
    onRoom: () => broadcast(),
    onGone: () => panelGone(),
  });
  // A display plugged in or taken away, a resolution, the Dock: the panel may have less screen now.
  const screenChanged = () => panel?.screenChanged();
  screen.on("display-metrics-changed", screenChanged);
  screen.on("display-added", screenChanged);
  screen.on("display-removed", screenChanged);
  menuBar = new MenuBar({
    resourcesDir: join(app.getAppPath(), "resources"),
    language: () => settings.get().language,
    hotkey: () => (hotkeyActive ? settings.get().hotkey : ""),
    onToggle: () => panel?.toggle("tray"),
    onMute: () => panel?.send({ type: "toggle-mute" }),
    onHangUp: () => panel?.send({ type: "hang-up" }),
    onSettings: () => openSettings(),
    onQuit: () => app.quit(),
  });
  registerHotkeys();
  nativeTheme.on("updated", () => broadcast());

  // Nothing to talk to yet: start with the pairing window. Otherwise stay out of the way.
  if (!keys.pairing(settings.get().serverUrl).paired) openSettings("pairing");
  else if (dev && process.env.RAVI_LIVE_SHOW_PANEL === "1") panel.show("app");
}

app.on("window-all-closed", () => {
  // The app lives in the menu bar; closing a window is not quitting.
});

// Opening the app again (Finder, Spotlight) while it runs: macOS activates this one instead.
app.on("activate", () => {
  if (startedAt && Date.now() - startedAt > LAUNCH_ACTIVATE_MS) reveal();
});

/**
 * Every way out goes through here: the menu-bar item, Cmd+Q, the Dock, a logout. A call left open
 * on the server is counted by the minute until its cap, so the app does not go before the server
 * heard that the call ended, or before it has waited as long as it reasonably can.
 */
app.on("before-quit", (event) => {
  if (readyToQuit) return;
  event.preventDefault();
  // Asked twice (a second Cmd+Q, a logout on top of a quit): still one way out.
  if (closingDown) return;
  closingDown = closeDown().finally(leave);
});
app.on("will-quit", () => globalShortcut.unregisterAll());

/**
 * The way out, once the server was asked. Left to itself, a quit asks each window to close and
 * waits for its page to agree, and a page that refuses, or that no longer answers, keeps the app
 * running. Nothing a page could say matters by now, so none is asked: the windows are destroyed,
 * which leaves the quit nothing to wait for.
 *
 * A page may still have a message on its way when its window goes (the panel reports its call
 * ended, after the hang-up it was just asked for). Those are dropped where they arrive.
 */
function leave(): void {
  readyToQuit = true;
  panel?.destroy();
  for (const window of BrowserWindow.getAllWindows()) window.destroy();
  app.quit();
}

function closeDown(): Promise<void> {
  return openCalls.beforeQuit();
}

/**
 * What this device may have open on the server. It is not the page's word alone that decides
 * whether to look: a call hung up while the server could not be told is over for the page.
 */
const openCalls = new OpenCalls({
  fetcher,
  serverUrl: () => settings.get().serverUrl,
  keyFor: (serverUrl) => keys.keyFor(serverUrl),
  hangUp: () => panel?.send({ type: "hang-up" }),
  waitMs: QUIT_WAIT_MS,
});

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

function state(): ShellState {
  const current = settings.get();
  return {
    settings: { ...current, launchAtLogin: launchAtLogin() },
    pairing: keys.pairing(current.serverUrl),
    micPermission: micPermission(),
    hotkeyActive,
    muteHotkeyActive,
    callLive: callLive(badge),
    appVersion: app.getVersion(),
    platform: process.platform === "darwin" ? "darwin" : process.platform === "win32" ? "win32" : "linux",
    dark: nativeTheme.shouldUseDarkColors,
    panelAnchor: panel?.anchor ?? "top",
    panelVisible: panel?.visible ?? false,
    panelRoom: panel?.room,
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

/** What the system really has, not what was asked for: an unsigned build can be refused silently. */
function launchAtLogin(): boolean {
  if (!app.isPackaged || process.platform !== "darwin") return settings.get().launchAtLogin;
  return app.getLoginItemSettings().openAtLogin;
}

// ---------------------------------------------------------------------------
// Windows
// ---------------------------------------------------------------------------

/** The person asked for the app: the panel, or the pairing window when there is nothing to call yet. */
function reveal(): void {
  if (!settings || !keys) return;
  if (keys.pairing(settings.get().serverUrl).paired) panel?.show("tray");
  else openSettings("pairing");
}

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
    title: "Ravi Live",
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
// Shortcuts, the menus and the call as the shell sees it
// ---------------------------------------------------------------------------

function setAppMenu(): void {
  // Elsewhere the menu would sit inside the settings window; there, no menu is the plain choice.
  if (process.platform !== "darwin") {
    Menu.setApplicationMenu(null);
    return;
  }
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(
      appMenuTemplate({
        name: app.name,
        language: settings.get().language,
        packaged: app.isPackaged,
        onSettings: () => openSettings(),
        onQuit: () => app.quit(),
      }),
    ),
  );
}

function registerHotkeys(): void {
  globalShortcut.unregisterAll();
  const current = settings.get();
  hotkeyActive = register(current.hotkey, () => panel?.toggle("hotkey"));
  // The mute shortcut is held only while there is a call to mute.
  muteHotkeyActive = callLive(badge) && register(current.muteHotkey, () => panel?.send({ type: "toggle-mute" }));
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
  const wasLive = callLive(badge);
  const live = callLive(next);
  badge = next;
  openCalls.note(next);
  menuBar?.update(next);
  // While a call is open the panel cannot take the keyboard from what the person is typing in.
  panel?.setKeyboard(!callOpen(next));
  if (wasLive !== live) {
    registerHotkeys();
    broadcast();
    // The call's timers and audio must not be napped while the panel is hidden.
    if (live && awake === null) awake = powerSaveBlocker.start("prevent-app-suspension");
    if (!live && awake !== null) {
      powerSaveBlocker.stop(awake);
      awake = null;
    }
  }
}

/**
 * The page that held the call crashed or was loaded again. Whatever it had open is still open on
 * the server, and the menu bar still shows it: clear one and end the other.
 */
function panelGone(): void {
  openCalls.pageGone();
  onBadge(IDLE_BADGE);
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

  const pairing: PairingDeps = {
    fetcher,
    keys: {
      save: (serverUrl, key) => keys.save(serverUrl, key),
      keyFor: (serverUrl) => keys.keyFor(serverUrl),
      pairing: (serverUrl) => keys.pairing(serverUrl),
      clear: () => keys.clear(),
    },
    settings: { get: () => settings.get(), save: (patch) => settings.save(patch) },
    // Whatever is open belongs to the key in use now: it is ended before that key goes.
    endOpenCalls: () => openCalls.beforeKeyChange(),
  };

  handle(IPC.getState, () => state());

  handle(IPC.saveSettings, (_event, patch) => {
    const before = settings.get();
    const allowed = pickWindowSettings(patch);
    const after = settings.save(allowed);
    if (after.theme !== before.theme) nativeTheme.themeSource = after.theme;
    if (after.language !== before.language) setAppMenu();
    if (after.hotkey !== before.hotkey || after.muteHotkey !== before.muteHotkey) registerHotkeys();
    if ("launchAtLogin" in allowed && app.isPackaged) {
      // Asked every time, not only on a change: a refused registration can be tried again.
      app.setLoginItemSettings({ openAtLogin: after.launchAtLogin });
    }
    broadcast();
    return state();
  });

  handle(IPC.pair, async (_event, input): Promise<ConnectionCheck> => {
    const check = await pairDevice(pairing, input);
    if (check.authorized) broadcast();
    return check;
  });

  handle(IPC.check, (_event, input): Promise<ConnectionCheck> => checkPairing(pairing, input));

  handle(IPC.findServer, () => findServer(fetcher, settings.get().serverUrl));

  handle(IPC.forgetKey, async () => {
    await forgetDevice(pairing);
    broadcast();
    return state();
  });

  handle(IPC.askMicrophone, async (): Promise<MicPermission> => {
    // "unknown" is the system not saying: asking is the only way to find out.
    const status = micPermission();
    if (process.platform === "darwin" && (status === "not-determined" || status === "unknown")) {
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
    if (!panel?.holds(event.sender)) return;
    const { width, height } = (size ?? {}) as { width?: unknown; height?: unknown };
    if (typeof width === "number" && typeof height === "number") panel.resize({ width, height });
  });

  handle(IPC.copyText, async (_event, text) => {
    if (typeof text === "string" && text.length <= 200_000) await clipboard.writeText(text);
  });

  handle(IPC.openExternal, async (_event, url) => {
    // Only the web, and only over TLS: nothing a page could turn into running something here.
    if (typeof url === "string" && /^https:\/\/[^\s]+$/i.test(url) && url.length < 2000) await shell.openExternal(url);
  });

  handle(IPC.quit, () => app.quit());

  ipcMain.on(IPC.reportCall, (event, next) => {
    if (!panel?.holds(event.sender)) return;
    onBadge(sanitizeBadge(next));
  });
}
