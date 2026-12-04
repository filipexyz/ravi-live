import { computed, type ReadonlySignal, type Signal, signal } from "@preact/signals";
import {
  type AppSettings,
  type ConnectionCheck,
  isLoopback,
  type Language,
  normalizeServerUrl,
  type SettingsTab,
  type Shell,
  type ShellState,
  type ThemeChoice,
} from "../../shared/shell.js";
import { type AudioDevice, type AudioDevices, listAudioDevices, watchAudioDevices } from "../lib/devices.js";
import { withHttps } from "./check-rows.js";

export interface SettingsOptions {
  /** The machine behind the window: the Electron shell, or a stand-in on the web. */
  shell: Shell;
  tab?: SettingsTab;
  /** How the audio devices are listed and watched. The web stand-in names its own. */
  devices?: () => Promise<AudioDevices>;
  watchDevices?: (listener: () => void) => () => void;
  now?: () => number;
}

/** A test that ran, with what it was run on. */
export interface TestResult {
  check: ConnectionCheck;
  /** The address it was about, as it was typed. */
  address: string;
  /** "pair" stores the key when the server accepts it; "test" only looks. */
  by: "pair" | "test";
}

/**
 * What the pairing part shows: the whole form (no key yet, or the key was accepted a moment ago
 * in this very form), the stored pairing, or the stored pairing with the steps for a new key.
 */
export type PairingView = "form" | "stored" | "change";

const FAILED: ConnectionCheck = { code: "UNKNOWN", reached: false, authorized: false, sessions: [] };

/**
 * Everything the window shows, as signals, and everything it can do, as methods. The key lives
 * here only while it is being typed; once the shell has it, the window forgets it.
 */
export class SettingsModel {
  readonly shell: Shell;
  readonly state: Signal<ShellState | null> = signal(null);
  readonly tab: Signal<SettingsTab>;

  /** The address the next pairing uses. */
  readonly address: Signal<string> = signal("");
  readonly key: Signal<string> = signal("");
  /** The search for a server on this machine. "idle": it has no answer to show, or not any more. */
  readonly search: Signal<"idle" | "running" | "done"> = signal("idle");
  /** The server known to answer on this machine: what the search found, or a test since then. */
  readonly found: Signal<string | null> = signal(null);
  readonly result: Signal<TestResult | null> = signal(null);
  readonly busy: Signal<"pair" | "test" | "forget" | null> = signal(null);
  readonly changing: Signal<boolean> = signal(false);
  readonly forgetAsked: Signal<boolean> = signal(false);

  readonly devices: Signal<AudioDevices> = signal({ mics: [], outputs: [] });
  /** The person asked to open at login and the system's answer was no. */
  readonly loginRefused: Signal<boolean> = signal(false);

  readonly paired: ReadonlySignal<boolean> = computed(() => this.state.value?.pairing.paired ?? false);
  readonly view: ReadonlySignal<PairingView> = computed(() => {
    if (!this.paired.value || this.formKept.value) return "form";
    return this.changing.value ? "change" : "stored";
  });
  /** The address in the field is the server that answered on this machine. */
  readonly foundHere: ReadonlySignal<boolean> = computed(() => {
    const found = this.found.value;
    return found !== null && isLoopback(found) && normalizeServerUrl(this.address.value) === found;
  });
  /** The search ended with nothing, and the field still points at this machine (or at nothing). */
  readonly nothingHere: ReadonlySignal<boolean> = computed(() => {
    if (this.search.value !== "done" || this.found.value !== null) return false;
    const address = this.address.value;
    return !address.trim() || isLoopback(normalizeServerUrl(address) ?? "");
  });
  /**
   * The form's button tests what is stored instead of pairing: this Mac holds a key for the
   * address in the field and no other key was typed. That key was shown once and cannot be
   * typed again, so asking for it would be asking for the impossible.
   */
  readonly testsStored: ReadonlySignal<boolean> = computed(() => {
    if (this.view.value !== "form" || !this.paired.value || this.key.value.trim()) return false;
    const saved = this.state.value?.settings.serverUrl ?? "";
    return normalizeServerUrl(this.address.value) === normalizeServerUrl(saved);
  });
  /** A call is open and the mute shortcut is not held: another app has it. Outside a call nobody holds it. */
  readonly muteTaken: ReadonlySignal<boolean> = computed(() => {
    const state = this.state.value;
    return state?.callLive === true && state.settings.muteHotkey !== "" && !state.muteHotkeyActive;
  });

  readonly now: () => number;
  /** The form that has just paired stays as it is, result and all, until the person moves on. */
  private readonly formKept: Signal<boolean> = signal(false);
  private readonly listDevices: () => Promise<AudioDevices>;
  private readonly watchDevices: (listener: () => void) => () => void;
  private readonly disposers: Array<() => void> = [];
  /** The person wrote in the address field: nothing fills it for them after that. */
  private typed = false;
  /** Counts the searches, so one that ends after a test said otherwise is not believed. */
  private searches = 0;

  constructor(options: SettingsOptions) {
    this.shell = options.shell;
    this.tab = signal(options.tab ?? "pairing");
    this.now = options.now ?? (() => Date.now());
    this.listDevices = options.devices ?? listAudioDevices;
    this.watchDevices = options.watchDevices ?? watchAudioDevices;
  }

  /** Wires the window to the shell and the devices. Returns once the first state is in. */
  async init(): Promise<void> {
    this.disposers.push(this.shell.onState((state) => this.apply(state)));
    this.apply(await this.shell.getState());
    this.disposers.push(this.watchDevices(() => void this.refreshDevices()));
    void this.refreshDevices();
    if (!this.paired.value) void this.findServer();
  }

  dispose(): void {
    for (const dispose of this.disposers.splice(0)) dispose();
  }

  showTab(tab: SettingsTab): void {
    if (tab === this.tab.value) return;
    this.tab.value = tab;
    // Coming back to the pairing part shows what is stored, not the form that was left behind.
    this.formKept.value = false;
    this.forgetAsked.value = false;
    if (this.paired.value) this.result.value = null;
  }

  // -------------------------------------------------------------------------
  // Pairing
  // -------------------------------------------------------------------------

  typeAddress(text: string): void {
    this.typed = true;
    this.setAddress(text);
  }

  /** Every change of the address field goes through here, whoever makes it. */
  private setAddress(text: string): void {
    if (text === this.address.value) return;
    this.address.value = text;
    // The question about plain http was about the address as it was: it goes with it.
    if (this.result.value?.check.code === "INSECURE_ADDRESS") this.result.value = null;
  }

  typeKey(text: string): void {
    this.key.value = text;
  }

  async findServer(): Promise<void> {
    const search = ++this.searches;
    this.search.value = "running";
    let found: { url: string } | null = null;
    try {
      found = await this.shell.findServer();
    } catch {
      found = null;
    }
    if (search !== this.searches) return;
    this.found.value = found?.url ?? null;
    this.search.value = "done";
    // Only a form nobody has used yet is filled in. Once a key is typed, a test is running or a
    // result is on screen, the address is what the person is acting on: changing it under them
    // would send the next press, and the key, somewhere they did not choose.
    const untouched = !this.typed && !this.key.value.trim() && !this.busy.value && !this.result.value;
    if (found && untouched && !this.paired.value) this.setAddress(found.url);
  }

  /** The form's one button: "Testar e parear", or "Testar conexão" once the key is stored. */
  submit(): Promise<void> {
    return this.testsStored.value ? this.test() : this.pair();
  }

  /** "Testar e parear". The shell keeps the address and the key only if the server accepts the key. */
  pair(): Promise<void> {
    return this.runPair(false);
  }

  /**
   * "Parear assim mesmo": the person's yes to plain http, good for the address the question was
   * about and nothing else.
   */
  async pairAnyway(): Promise<void> {
    const asked = this.result.value;
    if (asked?.check.code !== "INSECURE_ADDRESS" || asked.address !== this.address.value) return;
    await this.runPair(true);
  }

  /** "Usar https": the same address over TLS, tested again from the start. */
  async useHttps(): Promise<void> {
    const secure = withHttps(this.address.value);
    if (!secure) return;
    this.setAddress(secure);
    this.typed = true;
    await this.runPair(false);
  }

  /** "Testar conexão": the stored pairing, as it is. Stores nothing. */
  async test(): Promise<void> {
    if (this.busy.value) return;
    this.busy.value = "test";
    this.result.value = null;
    const address = this.state.value?.settings.serverUrl ?? "";
    let check: ConnectionCheck;
    try {
      check = await this.shell.check();
    } catch {
      check = FAILED;
    }
    this.learn(address, check);
    this.result.value = { check, address, by: "test" };
    this.busy.value = null;
  }

  startChange(): void {
    this.changing.value = true;
    this.forgetAsked.value = false;
    this.result.value = null;
    this.key.value = "";
    this.useStoredAddress();
  }

  cancelChange(): void {
    this.changing.value = false;
    this.result.value = null;
    this.key.value = "";
    this.useStoredAddress();
  }

  askForget(): void {
    this.forgetAsked.value = true;
  }

  cancelForget(): void {
    this.forgetAsked.value = false;
  }

  /** Removes the key from this Mac. The shell ends an open call first, with the key still in hand. */
  async forget(): Promise<void> {
    if (this.busy.value) return;
    this.busy.value = "forget";
    try {
      this.apply(await this.shell.forgetKey());
    } finally {
      this.busy.value = null;
      this.forgetAsked.value = false;
    }
    if (this.paired.value) return;
    this.formKept.value = false;
    this.result.value = null;
    this.key.value = "";
    this.useStoredAddress();
    void this.findServer();
  }

  private async runPair(allowInsecure: boolean): Promise<void> {
    if (this.busy.value) return;
    const address = this.address.value;
    // Set before the answer: the shell announces the new pairing first, and the form must not blink away.
    this.formKept.value = this.view.value === "form";
    this.busy.value = "pair";
    this.result.value = null;
    let check: ConnectionCheck;
    try {
      check = await this.shell.pair({
        serverUrl: address,
        key: this.key.value,
        ...(allowInsecure && { allowInsecure }),
      });
    } catch {
      check = FAILED;
    }
    if (check.authorized) {
      // The shell has the key now. Nothing of it stays in the window.
      this.key.value = "";
      this.changing.value = false;
      try {
        this.apply(await this.shell.getState());
      } catch {
        // The shell also says so by itself.
      }
      this.useStoredAddress();
    }
    this.learn(address, check);
    this.result.value = { check, address, by: "pair" };
    this.busy.value = null;
  }

  /**
   * A test is newer than the search: what it saw of an address on this machine replaces what the
   * search said, so the note beside the field never contradicts the result under it.
   */
  private learn(address: string, check: ConnectionCheck): void {
    const url = normalizeServerUrl(address);
    if (!url || !isLoopback(url)) return;
    const ravi = check.reached && check.code !== "NOT_RAVI";
    const gone = check.code === "SERVER_UNREACHABLE" || check.code === "NOT_RAVI";
    if (ravi) {
      this.found.value = url;
      this.search.value = "done";
    } else if (gone && this.found.value === url) {
      // No Ravi at that one address any more. That is not a search of the whole machine, so it
      // does not say "nothing here" either.
      this.found.value = null;
      this.search.value = "idle";
    } else return;
    // A search still running started before this test and would overwrite it.
    this.searches += 1;
  }

  private useStoredAddress(): void {
    this.typed = false;
    this.setAddress(this.state.value?.settings.serverUrl ?? "");
  }

  // -------------------------------------------------------------------------
  // Audio
  // -------------------------------------------------------------------------

  async refreshDevices(): Promise<void> {
    try {
      this.devices.value = await this.listDevices();
    } catch {
      this.devices.value = { mics: [], outputs: [] };
    }
  }

  /** An empty id is "whatever the system uses". */
  chooseMic(id: string): Promise<void> {
    const device = pick(this.devices.value.mics, id);
    return this.save({ micId: device?.id ?? "", micLabel: device?.label ?? "" });
  }

  chooseOutput(id: string): Promise<void> {
    const device = pick(this.devices.value.outputs, id);
    return this.save({ outputId: device?.id ?? "", outputLabel: device?.label ?? "" });
  }

  async askMicrophone(): Promise<void> {
    try {
      await this.shell.askMicrophone();
      this.apply(await this.shell.getState());
    } catch {
      // The state says what the permission is, whatever happened to the question.
    }
    // The names only come once the microphone is allowed.
    await this.refreshDevices();
  }

  setSounds(on: boolean): Promise<void> {
    return this.save({ sounds: on });
  }

  // -------------------------------------------------------------------------
  // General
  // -------------------------------------------------------------------------

  setHotkey(accelerator: string): Promise<void> {
    return this.save({ hotkey: accelerator });
  }

  /** An empty shortcut turns it off. */
  setMuteHotkey(accelerator: string): Promise<void> {
    return this.save({ muteHotkey: accelerator });
  }

  setTheme(theme: ThemeChoice): Promise<void> {
    return this.save({ theme });
  }

  setLanguage(language: Language): Promise<void> {
    return this.save({ language });
  }

  /** The state that comes back is the system's own: a login item can be refused without a word. */
  async setLaunchAtLogin(on: boolean): Promise<void> {
    await this.save({ launchAtLogin: on });
    this.loginRefused.value = on && this.state.value?.settings.launchAtLogin === false;
  }

  private async save(patch: Partial<AppSettings>): Promise<void> {
    try {
      this.apply(await this.shell.saveSettings(patch));
    } catch {
      // Nothing was saved; the window keeps showing what the shell last said.
    }
  }

  private apply(next: ShellState): void {
    const saved = this.state.value?.settings.serverUrl;
    this.state.value = next;
    // The field follows the saved address only when that address changes. A state sent for any
    // other reason (a theme, a permission) must not undo what the search put there.
    if (!this.typed && next.settings.serverUrl !== saved) this.setAddress(next.settings.serverUrl);
    if (next.settings.launchAtLogin) this.loginRefused.value = false;
    if (!next.pairing.paired) {
      this.changing.value = false;
      this.forgetAsked.value = false;
    }
  }
}

function pick(devices: AudioDevice[], id: string): AudioDevice | undefined {
  return id ? devices.find((device) => device.id === id && !device.isDefault) : undefined;
}
