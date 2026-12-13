import { DEFAULT_SETTINGS, type Shell, type ShellCommand, type ShellState } from "../shared/shell.js";

/**
 * Enough of a shell for the demo on the web: settings live in memory and nothing leaves the page.
 * `set` lets the demo's own controls change what the shell reports (the theme, the pairing).
 */
export interface DemoShell extends Shell {
  set(patch: Partial<ShellState>): void;
  /** What it reports right now, with no wait: for a page that tells one window what the other saved. */
  peek(): ShellState;
  /** What the shell would send the panel's page: its window was hidden, shown, a shortcut was pressed. */
  command(command: ShellCommand): void;
}

export function createDemoShell(): DemoShell {
  const dark = window.matchMedia?.("(prefers-color-scheme: dark)");
  let state: ShellState = {
    settings: { ...DEFAULT_SETTINGS, session: "main" },
    pairing: { paired: true, savedAt: Date.now() - 3 * 86_400_000, hint: "9f3a" },
    micPermission: "granted",
    hotkeyActive: true,
    muteHotkeyActive: false,
    callLive: false,
    appVersion: "demo",
    platform: "web",
    dark: dark?.matches ?? false,
    panelAnchor: "top",
    // On a page the panel is always in sight.
    panelVisible: true,
  };
  const listeners = new Set<(state: ShellState) => void>();
  const commands = new Set<(command: ShellCommand) => void>();
  const publish = () => {
    for (const listener of listeners) listener(state);
  };
  const sessions = ["main", "luis-dm", "casa", "convit-omie"];
  return {
    set(patch) {
      state = { ...state, ...patch };
      publish();
    },
    peek: () => state,
    command(command) {
      if (command.type === "shown" || command.type === "hidden")
        state = { ...state, panelVisible: command.type === "shown" };
      for (const listener of [...commands]) listener(command);
    },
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
    pair: async () => ({ code: "OK", reached: true, authorized: true, serverVersion: "0.1.0", sessions, live: true }),
    check: async () => ({ code: "OK", reached: true, authorized: true, serverVersion: "0.1.0", sessions, live: true }),
    findServer: async () => ({ url: "http://127.0.0.1:4211", version: "0.1.0" }),
    forgetKey: async () => state,
    askMicrophone: async () => "granted",
    openMicrophoneSettings: async () => undefined,
    openSettings: async () => undefined,
    showPanel: async () => undefined,
    hidePanel: async () => undefined,
    resizePanel: async () => undefined,
    reportCall: () => undefined,
    onCommand(listener) {
      commands.add(listener);
      return () => commands.delete(listener);
    },
    async copyText(text) {
      await navigator.clipboard?.writeText(text).catch(() => undefined);
    },
    openExternal: async () => undefined,
    quit: async () => undefined,
  };
}
