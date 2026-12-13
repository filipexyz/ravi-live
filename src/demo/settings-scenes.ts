import type { AudioDevices } from "../renderer/lib/devices.js";
import {
  type ConnectionCheck,
  DEFAULT_SETTINGS,
  type MicPermission,
  normalizeServerUrl,
  type Pairing,
  type SettingsTab,
  type ShellState,
} from "../shared/shell.js";
import { createDemoShell, type DemoShell } from "./shell.js";

/**
 * The states of the settings window, for looking at them without a Mac. Each scene is the real
 * window in front of a stand-in shell whose answers are scripted, and then a person's own moves:
 * typing, clicking, pressing keys. Nothing is drawn that the window could not reach by itself.
 */

/** What the window is given to work with. */
export interface Stage {
  type(selector: string, text: string): Promise<void>;
  click(selector: string): Promise<void>;
  /** A key going down on whatever matches, with these modifiers held. */
  press(
    selector: string,
    code: string,
    held?: { alt?: boolean; shift?: boolean; ctrl?: boolean; meta?: boolean },
  ): void;
  /** Waits until the window says so. */
  until(check: (root: HTMLElement) => boolean): Promise<void>;
}

export interface SettingsScene {
  tab: SettingsTab;
  pairing?: Pairing;
  micPermission?: MicPermission;
  hotkeyActive?: boolean;
  /** A call is open while the window is up. */
  callLive?: boolean;
  /** What a search on this machine finds. Left out: the usual local server. */
  found?: { url: string; version?: string } | null;
  /** What "pair" and "check" answer, one per call. "never" leaves the test running. */
  answers?: Array<ConnectionCheck | "never">;
  devices?: AudioDevices;
  /** macOS says no to opening at login, without a word. */
  refusesLogin?: boolean;
  /** What the person does once the window is up. */
  play?: (stage: Stage) => Promise<void>;
}

const LOCAL = DEFAULT_SETTINGS.serverUrl;
const VERSION = "0.26.1128";
const SESSIONS = ["main", "luis-dm", "casa", "convit-omie"];
/** A key that opens a whole company, one name of it longer than a line of the window. */
const MANY_SESSIONS = [
  ...SESSIONS,
  "financeiro-contas-a-pagar",
  "suporte-n2",
  "vendas-sp",
  "marketing",
  "juridico",
  "rh-admissoes",
  "obra-ipanema-fornecedores-e-medicoes-semanais-da-reforma-2026",
  "estoque",
  "diretoria",
  "agenda-marina",
];
const KEY = "rctx_7Hq2c0d1e8a44b2f6d0m4Xa9f3a";

const reached = { reached: true, serverVersion: VERSION };
const OK: ConnectionCheck = { code: "OK", ...reached, authorized: true, sessions: SESSIONS, live: true };

export const DEVICES: AudioDevices = {
  mics: [
    { id: "default", label: "MacBook Pro Microphone", isDefault: true },
    { id: "mic-builtin", label: "MacBook Pro Microphone", isDefault: false },
    { id: "mic-airpods", label: "AirPods Pro", isDefault: false },
  ],
  outputs: [
    { id: "default", label: "RC-505mk2", isDefault: true },
    { id: "out-rc505", label: "RC-505mk2", isDefault: false },
    { id: "out-speakers", label: "MacBook Pro Speakers", isDefault: false },
    { id: "out-airpods", label: "AirPods Pro", isDefault: false },
  ],
};

/** Before the microphone is allowed, the system lists one nameless device of each kind. */
const NAMELESS: AudioDevices = {
  mics: [{ id: "", label: "", isDefault: false }],
  outputs: [{ id: "", label: "", isDefault: false }],
};

const checked = (code: string) => (root: HTMLElement) => root.dataset.check === code;

/** Types the key and asks for the test, the way a person would. */
const pairWith = (code: string, address?: string) => async (stage: Stage) => {
  if (address) await stage.type('input[name="address"]', address);
  await stage.type('input[name="key"]', KEY);
  await stage.click('[data-action="pair"]');
  await stage.until(checked(code));
};

export const SETTINGS_SCENES: Record<string, SettingsScene> = {
  unpaired: { tab: "pairing", pairing: { paired: false }, found: null },
  "unpaired-typed": {
    tab: "pairing",
    pairing: { paired: false },
    play: (stage) => stage.type('input[name="key"]', KEY),
  },
  checking: {
    tab: "pairing",
    pairing: { paired: false },
    answers: ["never"],
    async play(stage) {
      await stage.type('input[name="key"]', KEY);
      await stage.click('[data-action="pair"]');
      await stage.until((root) => root.dataset.busy === "pair");
    },
  },
  "checking-ok": { tab: "pairing", pairing: { paired: false }, answers: [OK], play: pairWith("OK") },
  "many-sessions": {
    tab: "pairing",
    pairing: { paired: false },
    answers: [{ ...OK, sessions: MANY_SESSIONS }],
    play: pairWith("OK"),
  },
  // The server accepted everything and did not say whether its live voice is ready.
  "live-unconfirmed": {
    tab: "pairing",
    pairing: { paired: false },
    answers: [{ code: "OK", ...reached, authorized: true, sessions: SESSIONS }],
    play: pairWith("OK"),
  },
  "key-expired": {
    tab: "pairing",
    pairing: { paired: false },
    answers: [{ code: "KEY_EXPIRED", ...reached, authorized: false, sessions: [], detail: "CONTEXT_EXPIRED" }],
    play: pairWith("KEY_EXPIRED"),
  },
  "key-invalid": {
    tab: "pairing",
    pairing: { paired: false },
    answers: [{ code: "KEY_INVALID", ...reached, authorized: false, sessions: [], detail: "UNAUTHORIZED" }],
    play: pairWith("KEY_INVALID"),
  },
  "server-down": {
    tab: "pairing",
    pairing: { paired: false },
    found: null,
    answers: [{ code: "SERVER_UNREACHABLE", reached: false, authorized: false, sessions: [] }],
    play: pairWith("SERVER_UNREACHABLE", "https://ravi.exemplo.com.br"),
  },
  // The search found the local server, and it stopped before the test.
  "found-then-down": {
    tab: "pairing",
    pairing: { paired: false },
    answers: [{ code: "SERVER_UNREACHABLE", reached: false, authorized: false, sessions: [] }],
    play: pairWith("SERVER_UNREACHABLE"),
  },
  // The search found nothing, and the server came up before the test.
  "none-then-up": {
    tab: "pairing",
    pairing: { paired: false },
    found: null,
    answers: [OK],
    play: pairWith("OK"),
  },
  "not-ravi": {
    tab: "pairing",
    pairing: { paired: false },
    found: null,
    answers: [{ code: "NOT_RAVI", reached: true, authorized: false, sessions: [] }],
    play: pairWith("NOT_RAVI", "http://127.0.0.1:8080"),
  },
  insecure: {
    tab: "pairing",
    pairing: { paired: false },
    found: null,
    answers: [{ code: "INSECURE_ADDRESS", ...reached, authorized: false, sessions: [] }, OK],
    play: pairWith("INSECURE_ADDRESS", "http://192.168.0.12:4211"),
  },
  "no-sessions": {
    tab: "pairing",
    pairing: { paired: false },
    answers: [{ code: "NO_SESSIONS", ...reached, authorized: true, sessions: [] }],
    play: pairWith("NO_SESSIONS"),
  },
  "live-not-ready": {
    tab: "pairing",
    pairing: { paired: false },
    answers: [{ code: "LIVE_NOT_READY", ...reached, authorized: true, sessions: SESSIONS }],
    play: pairWith("LIVE_NOT_READY"),
  },
  // The key is stored by then: the same button tests it again, with no key to paste.
  "live-not-ready-again": {
    tab: "pairing",
    pairing: { paired: false },
    answers: [{ code: "LIVE_NOT_READY", ...reached, authorized: true, sessions: SESSIONS }, OK],
    async play(stage) {
      await pairWith("LIVE_NOT_READY")(stage);
      await stage.click('[data-action="pair"]');
      await stage.until(checked("OK"));
    },
  },
  "not-saved": {
    tab: "pairing",
    pairing: { paired: false },
    answers: [{ code: "UNKNOWN", ...reached, authorized: false, sessions: [], keyNotSaved: true }],
    play: pairWith("UNKNOWN"),
  },
  paired: { tab: "pairing" },
  "paired-tested": {
    tab: "pairing",
    answers: [OK],
    async play(stage) {
      await stage.click('[data-action="test"]');
      await stage.until(checked("OK"));
    },
  },
  "paired-expired": {
    tab: "pairing",
    answers: [{ code: "KEY_EXPIRED", ...reached, authorized: false, sessions: [], detail: "CONTEXT_EXPIRED" }],
    async play(stage) {
      await stage.click('[data-action="test"]');
      await stage.until(checked("KEY_EXPIRED"));
    },
  },
  "paired-change": { tab: "pairing", play: (stage) => stage.click('[data-action="change"]') },
  "paired-change-no-key": {
    tab: "pairing",
    answers: [{ code: "NO_KEY", ...reached, authorized: false, sessions: [] }],
    async play(stage) {
      await stage.click('[data-action="change"]');
      await stage.click('[data-action="pair"]');
      await stage.until(checked("NO_KEY"));
    },
  },
  "paired-forget": { tab: "pairing", play: (stage) => stage.click('[data-action="forget"]') },
  unreadable: { tab: "pairing", pairing: { paired: false, unreadable: true } },
  audio: { tab: "audio" },
  "audio-ask": { tab: "audio", micPermission: "not-determined", devices: NAMELESS },
  "audio-denied": { tab: "audio", micPermission: "denied", devices: NAMELESS },
  "audio-unknown": { tab: "audio", micPermission: "unknown", devices: NAMELESS },
  general: { tab: "general" },
  "general-recording": {
    tab: "general",
    async play(stage) {
      const recorder = '[data-shortcut="hotkey"] [data-action="record"]';
      await stage.click(recorder);
      stage.press(recorder, "AltLeft", { alt: true });
      stage.press(recorder, "ShiftLeft", { alt: true, shift: true });
      await stage.until((root) => root.querySelectorAll('[data-shortcut="hotkey"] kbd').length === 2);
    },
  },
  "general-refused": {
    tab: "general",
    async play(stage) {
      const recorder = '[data-shortcut="muteHotkey"] [data-action="record"]';
      await stage.click(recorder);
      stage.press(recorder, "KeyM", { shift: true });
      await stage.until((root) => root.querySelector(".refusal") !== null);
    },
  },
  "general-hotkey-taken": { tab: "general", hotkeyActive: false },
  // In a call, and the system would not give the mute shortcut: another app has it.
  "general-mute-taken": { tab: "general", callLive: true },
  "general-login-refused": {
    tab: "general",
    refusesLogin: true,
    async play(stage) {
      await stage.click('input[name="launchAtLogin"]');
      await stage.until((root) => root.querySelector('[data-warning="login-refused"]') !== null);
    },
  },
};

export interface SceneSetup {
  dark: boolean;
  language: ShellState["settings"]["language"];
  now: () => number;
}

/**
 * The stand-in shell of one scene: `createDemoShell()` with the scene's facts, answering "pair"
 * and "check" from the script and keeping its own pairing the way the real shell does.
 */
export async function createSceneShell(scene: SettingsScene, setup: SceneSetup): Promise<DemoShell> {
  const shell = createDemoShell();
  const answers = [...(scene.answers ?? [])];
  const patch = async (change: (state: ShellState) => Partial<ShellState>) => {
    shell.set(change(await shell.getState()));
    return shell.getState();
  };
  const answer = (): Promise<ConnectionCheck> => {
    const next = answers.shift() ?? OK;
    return next === "never" ? new Promise<ConnectionCheck>(() => undefined) : Promise.resolve(next);
  };
  await patch((state) => ({
    dark: setup.dark,
    appVersion: "0.1.0",
    pairing: scene.pairing ?? { paired: true, savedAt: setup.now() - 3 * 86_400_000, hint: "9f3a" },
    micPermission: scene.micPermission ?? "granted",
    hotkeyActive: scene.hotkeyActive ?? true,
    callLive: scene.callLive ?? false,
    settings: { ...state.settings, language: setup.language },
  }));
  return {
    ...shell,
    findServer: async () => (scene.found === undefined ? { url: LOCAL, version: VERSION } : scene.found),
    async pair(input) {
      const check = await answer();
      if (check.authorized) {
        // An accepted key is stored with its address, whatever the later steps said.
        await patch((state) => ({
          pairing: { paired: true, savedAt: setup.now(), hint: input.key.trim().slice(-4) },
          settings: { ...state.settings, serverUrl: normalizeServerUrl(input.serverUrl) ?? state.settings.serverUrl },
        }));
      }
      return check;
    },
    check: answer,
    forgetKey: () => patch(() => ({ pairing: { paired: false } })),
    async saveSettings(change) {
      const { launchAtLogin, ...rest } = change;
      const allowed = scene.refusesLogin || launchAtLogin === undefined ? rest : change;
      await shell.saveSettings(allowed);
      // The stand-in has no system appearance to follow: "system" is the look the page asked for.
      return patch((state) => ({
        dark: state.settings.theme === "system" ? setup.dark : state.settings.theme === "dark",
      }));
    },
    async askMicrophone() {
      await patch(() => ({ micPermission: "granted" }));
      return "granted";
    },
  };
}

/** The devices a scene lists. Once the microphone is allowed, the names are there. */
export function sceneDevices(scene: SettingsScene, shell: DemoShell): () => Promise<AudioDevices> {
  return async () => {
    const state = await shell.getState();
    return state.micPermission === "granted" ? DEVICES : (scene.devices ?? DEVICES);
  };
}
