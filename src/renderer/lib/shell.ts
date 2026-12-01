import { DEFAULT_SETTINGS, type Shell, type ShellState } from "../../shared/shell.js";

declare global {
  interface Window {
    raviShell?: Shell;
  }
}

/** The Electron shell when there is one; otherwise a stand-in, so the windows also run in a browser. */
export function getShell(): Shell {
  return window.raviShell ?? webShell();
}

export function hasNativeShell(): boolean {
  return window.raviShell !== undefined;
}

let stand: Shell | null = null;

/** Enough of a shell for the demo on the web: settings live in memory, nothing leaves the page. */
function webShell(): Shell {
  if (stand) return stand;
  const dark = window.matchMedia?.("(prefers-color-scheme: dark)");
  let state: ShellState = {
    settings: { ...DEFAULT_SETTINGS, session: "main" },
    pairing: { paired: true, savedAt: Date.now() - 3 * 86_400_000, hint: "9f3a" },
    micPermission: "granted",
    hotkeyActive: true,
    muteHotkeyActive: false,
    appVersion: "demo",
    platform: "web",
    dark: dark?.matches ?? false,
  };
  const listeners = new Set<(state: ShellState) => void>();
  const publish = () => {
    for (const listener of listeners) listener(state);
  };
  dark?.addEventListener?.("change", (event) => {
    state = { ...state, dark: event.matches };
    publish();
  });
  stand = {
    getState: async () => state,
    onState(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async saveSettings(patch) {
      state = { ...state, settings: { ...state.settings, ...patch } };
      publish();
      return state;
    },
    pair: async () => ({
      code: "OK",
      reached: true,
      authorized: true,
      serverVersion: "0.1.0",
      sessions: ["main", "luis-dm", "casa", "convit-omie"],
    }),
    check: async () => ({
      code: "OK",
      reached: true,
      authorized: true,
      serverVersion: "0.1.0",
      sessions: ["main", "luis-dm", "casa", "convit-omie"],
    }),
    findServer: async () => ({ url: "http://127.0.0.1:4211", version: "0.1.0" }),
    forgetKey: async () => state,
    askMicrophone: async () => "granted",
    openMicrophoneSettings: async () => undefined,
    openSettings: async () => undefined,
    showPanel: async () => undefined,
    hidePanel: async () => undefined,
    resizePanel: async () => undefined,
    reportCall: () => undefined,
    onCommand: () => () => undefined,
    async copyText(text) {
      await navigator.clipboard?.writeText(text).catch(() => undefined);
    },
    openExternal: async () => undefined,
    quit: async () => undefined,
  };
  return stand;
}
