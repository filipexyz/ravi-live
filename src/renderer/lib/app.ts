import { computed, type ReadonlySignal, type Signal, signal } from "@preact/signals";
import { budgetOf } from "../../core/budget.js";
import type { CallController } from "../../core/controller.js";
import { DemoCall } from "../../core/demo.js";
import { type Failure, serverFailure } from "../../core/errors.js";
import { type Cue, LiveCall } from "../../core/live-call.js";
import {
  activeTurns,
  approvalKey,
  type CallView,
  emptyCall,
  isInCall,
  openApprovals,
  takenTurns,
} from "../../core/view.js";
import type { CallBadge, SettingsTab, Shell, ShellState } from "../../shared/shell.js";
import { type CuePlayer, createCuePlayer } from "./cues.js";
import {
  type AudioDevice,
  type AudioDevices,
  currentDeviceLabel,
  listAudioDevices,
  resolveDevice,
  watchAudioDevices,
} from "./devices.js";
import { createVoice, type SessionTarget, type Voice } from "./voice.js";

export interface SessionList {
  status: "idle" | "loading" | "ready" | "failed";
  items: SessionTarget[];
  /** How many the server has; more than `items` when the list was cut. */
  total: number;
  failure?: Failure;
}

/** What this Mac remembers of the last call on a session. The server does not keep it for us. */
export interface RecentCall {
  endedAt: number;
  durationSeconds: number;
  costUsd: number;
  /** Pieces of work still running when the call ended. They kept going in the session. */
  leftRunning: number;
}

export interface AppOptions {
  /** The machine behind the windows: the Electron shell, or a stand-in on the web. */
  shell: Shell;
  /** A scripted call and sample data: nothing leaves the window. Only ever asked for, never a fallback. */
  demo?: boolean;
  voice?: Voice;
  /** A call controller to use instead of the real one, built with the app's way of hearing cues. */
  controller?: (onCue: (cue: Cue) => void) => CallController;
  cues?: CuePlayer;
  now?: () => number;
}

const RECENT_KEY = "ravi-live.recent.v1";

/**
 * A request that has just appeared, or a panel that has just come up by itself, does not take a
 * yes for this long: a click already on its way to something else must not approve anything, and
 * a second is about what it takes to see that the panel changed. The panel says "read the
 * request" for as long as this lasts.
 */
export const APPROVE_GUARD_MS = 1000;

export const DEMO_SESSIONS: SessionTarget[] = [
  { name: "main", agentId: "main", activeCalls: 0 },
  { name: "luis-dm", agentId: "main", activeCalls: 0 },
  { name: "casa", agentId: "casa", activeCalls: 0 },
  { name: "convit-omie", agentId: "convit", activeCalls: 0 },
];

export const DEMO_DEVICES: AudioDevices = {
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

/**
 * Everything the panel shows, as signals, and everything it can do, as methods. Components read
 * and call this; they hold no state about the call themselves.
 */
export class App {
  readonly demo: boolean;
  readonly shell: Shell;
  readonly controller: CallController;

  readonly shellState: Signal<ShellState | null> = signal(null);
  readonly call: Signal<CallView> = signal(emptyCall());
  readonly sessions: Signal<SessionList> = signal({ status: "idle", items: [], total: 0 });
  readonly devices: Signal<AudioDevices> = signal({ mics: [], outputs: [] });
  readonly recent: Signal<Record<string, RecentCall>> = signal({});
  /** One-second clock for timers and countdowns. */
  readonly now: Signal<number>;

  readonly paired: ReadonlySignal<boolean> = computed(() => this.shellState.value?.pairing.paired ?? false);
  readonly selected: ReadonlySignal<string> = computed(() => {
    const wanted = this.shellState.value?.settings.session ?? "";
    const items = this.sessions.value.items;
    if (!items.length) return wanted;
    return items.some((item) => item.name === wanted) ? wanted : (items[0]?.name ?? "");
  });
  readonly mic: ReadonlySignal<AudioDevice | undefined> = computed(() => {
    const settings = this.shellState.value?.settings;
    return resolveDevice(this.devices.value.mics, settings?.micId, settings?.micLabel);
  });
  readonly output: ReadonlySignal<AudioDevice | undefined> = computed(() => {
    const settings = this.shellState.value?.settings;
    return resolveDevice(this.devices.value.outputs, settings?.outputId, settings?.outputLabel);
  });
  /**
   * The devices the call was last told to use, and took (`undefined`: the system's). `null` when this
   * app told no call anything: outside a call, or a scripted one, the saved choice is all there is.
   */
  private readonly appliedMic: Signal<string | undefined | null> = signal(null);
  private readonly appliedOutput: Signal<string | undefined | null> = signal(null);
  /**
   * What is in use right now. During a call that is what the call is on, which is the saved choice
   * only once the call said the switch to it was made: a pick that did not open, did not take, or
   * came before the call had a microphone to move is not named. Nor is a device the call was told
   * to open with and that was not there: the call says it is on the system's, and so does the name.
   */
  readonly micInUse: ReadonlySignal<AudioDevice | undefined> = computed(() =>
    this.inUse(this.devices.value.mics, this.mic.value, this.appliedMic.value),
  );
  readonly outputInUse: ReadonlySignal<AudioDevice | undefined> = computed(() =>
    this.inUse(this.devices.value.outputs, this.output.value, this.appliedOutput.value),
  );
  readonly micLabel: ReadonlySignal<string> = computed(() =>
    currentDeviceLabel(this.devices.value.mics, this.micInUse.value),
  );
  readonly outputLabel: ReadonlySignal<string> = computed(() =>
    currentDeviceLabel(this.devices.value.outputs, this.outputInUse.value),
  );
  readonly budget = computed(() => budgetOf(this.call.value, this.now.value));
  /**
   * The panel's window is on screen, as far as the shell said. Nothing is drawn for a window nobody
   * sees, and a panel that comes up by itself does not take a yes at once.
   */
  readonly panelShown: Signal<boolean> = signal(false);

  private readonly voice: Voice | null;
  private readonly cues: CuePlayer;
  private readonly clock: () => number;
  private readonly disposers: Array<() => void> = [];
  private lastBadge = "";
  private starting = false;
  private sessionsRequest = 0;
  /** When the app last brought a hidden panel up by itself. */
  private raisedAt = 0;
  /** When the panel put each request, as it reads now, in front of the person. By `approvalKey`. */
  private readonly onScreen = new Map<string, number>();
  /**
   * The words of each request the person was last shown, by its id: which, since when, and whether
   * they took the place of other words of it that had been on screen.
   */
  private readonly shown = new Map<string, { key: string; at: number; replaced: boolean }>();
  /** A microphone the call was asked to move to and that did not open. Not asked again by itself. */
  private refusedMic: string | undefined | null = null;
  /** The same for an output the voice could not be moved to. */
  private refusedOutput: string | undefined | null = null;
  /**
   * The saved microphone changed during this call and the call is not on it yet. A pick can arrive
   * before the call has a microphone to move, "the system's" included, which no device list shows.
   */
  private micPicked = false;
  /** Counts the picks of a microphone, here and in the settings window: one that opens late may have been replaced. */
  private micPicks = 0;
  private applying: Promise<void> = Promise.resolve();

  constructor(options: AppOptions) {
    this.demo = options.demo ?? false;
    this.shell = options.shell;
    this.clock = options.now ?? (() => Date.now());
    this.now = signal(this.clock());
    this.cues = options.cues ?? createCuePlayer();
    const onCue = (cue: Cue) => this.onCue(cue);
    if (options.controller) {
      this.controller = options.controller(onCue);
      this.voice = options.voice ?? null;
    } else if (this.demo) {
      this.controller = new DemoCall({ onCue, autoApproveMs: null, now: this.clock });
      this.voice = null;
    } else {
      const voice = options.voice ?? createVoice();
      this.voice = voice;
      this.controller = new LiveCall({
        voice: voice.api,
        onCue,
        now: this.clock,
        log: (message, detail) => console.warn(`[call] ${message}`, detail ?? ""),
      });
    }
    this.call.value = this.controller.store.get();
    this.recent.value = readRecent();
  }

  /** Wires the app to the shell, the devices and the clock. Returns once the first state is in. */
  async init(): Promise<void> {
    this.disposers.push(this.controller.store.subscribe((view) => this.onCall(view)));
    this.disposers.push(this.shell.onState((state) => this.onShellState(state)));
    this.disposers.push(
      this.shell.onCommand((command) => {
        if (command.type === "toggle-mute") this.toggleMute();
        else if (command.type === "hang-up") void this.hangUp();
        else if (command.type === "start") void this.startCall(command.session);
        else if (command.type === "shown") {
          this.panelShown.value = true;
          void this.refresh();
        } else if (command.type === "hidden") this.panelShown.value = false;
      }),
    );
    this.disposers.push(
      watchAudioDevices(() => {
        // Something was plugged in or taken out: a device that did not open may open now.
        this.refusedMic = null;
        this.refusedOutput = null;
        void this.refreshDevices();
      }),
    );
    const timer = setInterval(() => this.tick(), 1000);
    this.disposers.push(() => clearInterval(timer));
    const state = await this.shell.getState();
    // A page loaded again in a window that is already up gets no "shown": the state says how it is.
    this.panelShown.value = state.panelVisible;
    this.onShellState(state);
    // A page loaded again starts with no call: the shell must not keep showing the one before.
    this.report(this.call.value);
    await this.refresh();
    // A call this Mac left open (the app quit or crashed mid-call) is still counted by the minute.
    if (this.paired.value) void this.controller.endStrayCalls(true);
  }

  dispose(): void {
    for (const dispose of this.disposers.splice(0)) dispose();
    this.controller.dispose();
    this.cues.close();
  }

  // -------------------------------------------------------------------------
  // What the panel can do
  // -------------------------------------------------------------------------

  async refresh(): Promise<void> {
    // An end that did not reach the server is tried again whenever the person comes back.
    void this.controller.endStrayCalls();
    await Promise.all([this.refreshSessions(), this.refreshDevices()]);
  }

  async refreshSessions(): Promise<void> {
    if (this.demo || !this.voice) {
      this.sessions.value = { status: "ready", items: DEMO_SESSIONS, total: DEMO_SESSIONS.length };
      return;
    }
    if (!this.paired.value) {
      this.sessions.value = { status: "failed", items: [], total: 0, failure: { code: "NOT_PAIRED" } };
      return;
    }
    // Only the latest answer counts: an older one must not repaint over it.
    const request = ++this.sessionsRequest;
    const before = this.sessions.value;
    this.sessions.value = { ...before, status: before.items.length ? before.status : "loading" };
    try {
      const listed = await this.voice.sessions();
      if (request !== this.sessionsRequest || !this.paired.value) return;
      this.sessions.value = { status: "ready", items: listed.items, total: listed.total };
    } catch (error) {
      if (request !== this.sessionsRequest || !this.paired.value) return;
      this.sessions.value = { status: "failed", items: [], total: 0, failure: serverFailure(error) };
    }
  }

  async refreshDevices(): Promise<void> {
    this.devices.value = this.demo ? DEMO_DEVICES : await listAudioDevices();
    await this.applyDevices();
  }

  async select(session: string): Promise<void> {
    if (session && session !== this.shellState.value?.settings.session) await this.shell.saveSettings({ session });
  }

  async startCall(session?: string): Promise<void> {
    if (this.starting || isInCall(this.call.value)) return;
    const name = session ?? this.selected.value;
    if (!name) return;
    this.starting = true;
    try {
      if (session) await this.select(session);
      if (!this.demo) {
        // macOS asks once, in its own dialog; after a "no" only System Settings can change it.
        await this.shell.askMicrophone();
      }
      const micDeviceId = this.mic.value?.id;
      const outputDeviceId = this.output.value?.id;
      this.appliedMic.value = micDeviceId;
      this.appliedOutput.value = outputDeviceId;
      this.refusedMic = null;
      this.refusedOutput = null;
      this.micPicked = false;
      // From here the call itself says it is starting. Holding the flag any longer would ignore
      // the next tap for as long as an attempt the person already gave up on takes to time out.
      const started = this.controller.start({ session: name, micDeviceId, outputDeviceId });
      this.starting = false;
      await started;
      // The saved microphone was not there when the call opened it, and the call is on the system's.
      // Like one that did not open on a switch, it is not asked again by itself.
      const used = this.controller.devicesInUse();
      if (used && used.mic === undefined && micDeviceId !== undefined && this.appliedMic.value === micDeviceId) {
        this.appliedMic.value = undefined;
        this.refusedMic = micDeviceId;
      }
      // Device names are only readable once the microphone was allowed.
      void this.refreshDevices();
    } finally {
      this.starting = false;
    }
  }

  async hangUp(): Promise<void> {
    await this.controller.hangUp();
    void this.controller.endStrayCalls();
  }

  toggleMute(): void {
    this.controller.setMuted(!this.call.value.muted);
  }

  toggleHush(): void {
    if (this.call.value.hushed) this.controller.unhush();
    else this.controller.hush();
  }

  cancelWork(turnId?: string): Promise<void> {
    return this.controller.cancelWork(turnId);
  }

  /**
   * When a tap on "approve" starts to count for this request. Until then the button is not live.
   * Counted from the last time the request became new to the eye: it arrived, the server replaced
   * what it says, the panel came up by itself, or the panel drew it where it was not a moment ago.
   */
  approveReadyAt(approvalId: string): number {
    const item = this.call.value.approvals.find((approval) => approval.id === approvalId);
    const drawn = item ? (this.onScreen.get(approvalKey(item)) ?? 0) : 0;
    return Math.max(item?.receivedAt ?? 0, item?.changedAt ?? 0, this.raisedAt, drawn) + APPROVE_GUARD_MS;
  }

  /**
   * The panel has just put this request, as it reads now, in front of the person: unfolded, promoted
   * from the waiting row, or drawn again because its text changed.
   */
  requestOnScreen(approvalId: string, at: number = this.clock()): void {
    const item = this.call.value.approvals.find((approval) => approval.id === approvalId);
    if (!item) return;
    const key = approvalKey(item);
    this.onScreen.set(key, at);
    const before = this.shown.get(item.id);
    // The first time these words are drawn, not each time: a panel unfolded again shows nothing new.
    if (before?.key !== key) this.shown.set(item.id, { key, at, replaced: before !== undefined });
  }

  /**
   * Since when the person has had in front of them words that took the place of other words of this
   * request they had been shown. 0 when there is nothing to read again: the request did not change,
   * or what it said before was never on screen (it waited behind another, or the panel was folded).
   * `drawingAt` is for the frame that draws the new words, which the app has not been told of yet.
   */
  changeShownAt(approvalId: string, drawingAt: number): number {
    const item = this.call.value.approvals.find((approval) => approval.id === approvalId);
    const before = item && this.shown.get(item.id);
    if (!item?.changedAt || !before) return 0;
    if (before.key !== approvalKey(item)) return Math.max(item.changedAt, drawingAt);
    return before.replaced ? Math.max(item.changedAt, before.at) : 0;
  }

  /**
   * Why a yes to this request would not count at this moment: it is not open here (`closed`: answered,
   * or an answer is on its way), it became new to the eye a moment ago (`soon`), or its deadline
   * passed (`late`). Null when it would count.
   */
  approveRefusal(approvalId: string): "closed" | "soon" | "late" | null {
    const item = this.call.value.approvals.find((approval) => approval.id === approvalId);
    const now = this.clock();
    if (item?.status !== "open") return "closed";
    if (now < this.approveReadyAt(approvalId)) return "soon";
    // The server stopped waiting: nothing on screen may look as if a yes went out.
    if (item.expiresAt !== undefined && now >= item.expiresAt) return "late";
    return null;
  }

  /**
   * Sends the yes, and says whether it did. False when the tap did not count (`approveRefusal` says
   * why). The panel tells the person, who did hold the button.
   */
  async approve(approvalId: string): Promise<boolean> {
    if (this.approveRefusal(approvalId)) return false;
    await this.controller.approve(approvalId);
    return true;
  }

  deny(approvalId: string): Promise<void> {
    return this.controller.deny(approvalId);
  }

  /** Back to the session list after a call ended or failed to open. */
  dismiss(): void {
    this.controller.dismiss();
    void this.refreshSessions();
  }

  clearNotice(): void {
    this.controller.clearNotice();
  }

  async chooseMic(device: AudioDevice | undefined): Promise<void> {
    const chosen = device && !device.isDefault ? device : undefined;
    const pick = ++this.micPicks;
    let pending = false;
    if (isInCall(this.call.value)) {
      try {
        // Switched first, kept only if it opened: the name on screen is the microphone in use.
        if (await this.controller.setMicrophone(chosen?.id)) this.appliedMic.value = chosen?.id;
        // Not made because the person picked another one since: that one is the choice now.
        else if (pick !== this.micPicks) return;
        // Not made (the call moved by itself meanwhile, or has no microphone yet): still the choice,
        // and still to be applied.
        else pending = isInCall(this.call.value);
      } catch {
        return;
      }
    }
    this.refusedMic = null;
    await this.shell.saveSettings({ micId: chosen?.id ?? "", micLabel: chosen?.label ?? "" });
    if (pending) {
      this.micPicked = true;
      void this.refreshDevices();
    }
  }

  async chooseOutput(device: AudioDevice | undefined): Promise<void> {
    const chosen = device && !device.isDefault ? device : undefined;
    const inCall = isInCall(this.call.value);
    // Moved first, kept only if it took: the name on screen is where the voice plays.
    const took = await this.controller.setOutput(chosen?.id);
    if (inCall && !took) return;
    if (inCall) this.appliedOutput.value = chosen?.id;
    this.refusedOutput = null;
    await this.shell.saveSettings({ outputId: chosen?.id ?? "", outputLabel: chosen?.label ?? "" });
    this.cues.setOutput(chosen?.id);
  }

  copy(text: string): Promise<void> {
    return this.shell.copyText(text);
  }

  hide(): Promise<void> {
    return this.shell.hidePanel();
  }

  openSettings(tab?: SettingsTab): Promise<void> {
    return this.shell.openSettings(tab);
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private onShellState(state: ShellState): void {
    const before = this.shellState.value;
    this.shellState.value = state;
    this.cues.setEnabled(state.settings.sounds);
    this.cues.setOutput(this.output.value?.id);
    document.documentElement.dataset.theme = state.dark ? "dark" : "light";
    document.documentElement.dataset.platform = state.platform;
    document.documentElement.lang = state.settings.language;
    // The window is never taller than the screen has room for: the panel lays itself out within that.
    const room = state.panelRoom;
    if (typeof room === "number" && room >= 1) {
      document.documentElement.style.setProperty("--panel-room", `${Math.floor(room)}px`);
    } else {
      document.documentElement.style.removeProperty("--panel-room");
    }
    // A key was saved, replaced or removed while the panel was open: the list is another one now.
    if (
      before &&
      (before.pairing.paired !== state.pairing.paired ||
        before.pairing.savedAt !== state.pairing.savedAt ||
        before.pairing.hint !== state.pairing.hint ||
        before.settings.serverUrl !== state.settings.serverUrl)
    ) {
      this.sessions.value = { status: "idle", items: [], total: 0 };
      void this.refreshSessions();
    }
    // A device picked in the settings window while a call is on. The panel names what is saved, so
    // the call has to move now, not the next time something reads the device list.
    if (before && isInCall(this.call.value)) {
      const mic = before.settings.micId !== state.settings.micId;
      const output = before.settings.outputId !== state.settings.outputId;
      if (mic) {
        this.refusedMic = null;
        this.micPicked = true;
        this.micPicks += 1;
      }
      if (output) this.refusedOutput = null;
      if (mic || output) void this.refreshDevices();
    }
  }

  private inUse(
    devices: AudioDevice[],
    saved: AudioDevice | undefined,
    applied: string | undefined | null,
  ): AudioDevice | undefined {
    if (applied === null || !isInCall(this.call.value)) return saved;
    if (applied === undefined) return undefined;
    return devices.find((device) => device.id === applied && !device.isDefault);
  }

  /**
   * The saved microphone and output, once they can be found. A device plugged in after the call
   * started, or a list that arrived after the settings, would otherwise be named on screen and
   * not used.
   */
  private applyDevices(): Promise<void> {
    // One at a time: two looks at the device list in a row must not open the same microphone twice.
    const run = this.applying.then(() => this.applyDevicesNow());
    this.applying = run.catch(() => undefined);
    return run;
  }

  private async applyDevicesNow(): Promise<void> {
    const output = this.output.value?.id;
    this.cues.setOutput(output);
    if (!isInCall(this.call.value)) return;
    // The voice arrived and could not be put where the call had been told to play it.
    const used = this.controller.devicesInUse();
    if (used && used.output === undefined && this.appliedOutput.value != null) {
      this.refusedOutput = this.appliedOutput.value;
      this.appliedOutput.value = undefined;
    }
    if (output !== this.appliedOutput.value && output !== this.refusedOutput) {
      // Kept only if it took. When it does not, the voice stays where it was and so does the name.
      if (await this.controller.setOutput(output)) this.appliedOutput.value = output;
      else this.refusedOutput = output;
    }
    const mic = this.mic.value?.id;
    const applied = this.appliedMic.value;
    if (mic === applied) {
      this.micPicked = false;
      return;
    }
    if (mic !== undefined) {
      // The saved microphone is there and the call is not on it: it was just picked, or it came back.
      if (mic !== this.refusedMic) await this.moveMic(mic);
    } else if (this.micPicked && !this.shellState.value?.settings.micId) {
      // "The system's" was picked: a choice like any other, and the call follows it.
      if (this.refusedMic !== undefined) await this.moveMic(undefined);
    } else if (applied != null && !this.devices.value.mics.some((device) => device.id === applied)) {
      // The microphone in use went away. The call moved to the system's by itself.
      this.appliedMic.value = undefined;
    }
  }

  /**
   * Kept only if the call says it is on it now. When it does not open, the call stays where it was
   * and so does the name. When no switch was made (the call is still opening its own microphone, or
   * another switch came after this one) the pick stands, and the next look at the devices applies it.
   */
  private async moveMic(id: string | undefined): Promise<void> {
    try {
      if (!(await this.controller.setMicrophone(id))) return;
    } catch {
      this.refusedMic = id;
      return;
    }
    this.appliedMic.value = id;
    this.micPicked = false;
  }

  private onCall(view: CallView): void {
    const before = this.call.value;
    // What changed, changed now: a countdown that starts here must not start from a second gone by.
    this.now.value = this.clock();
    this.call.value = view;
    this.report(view);
    if (before.phase !== "ended" && view.phase === "ended") this.remember(view);
    if (view.phase === "idle" || view.phase === "starting") {
      this.onScreen.clear();
      this.shown.clear();
    }
    // A call that fails, or that anyone but the person ends, must not do so behind a hidden panel.
    if (before.phase !== view.phase && (view.phase === "failed" || (view.phase === "ended" && !view.endedByYou))) {
      this.raise();
    }
  }

  private onCue(cue: Cue): void {
    this.cues.play(cue);
    // Nothing is said aloud about a request, a late result or a cap getting close: bring the panel up.
    if (cue === "approval" || cue === "result" || cue === "warning") this.raise();
  }

  /** The app shows the panel by itself. Once per reason: the person may hide it again. */
  private raise(): void {
    // A panel that pops up under the pointer must not turn a click meant for something else into a yes.
    if (!this.panelShown.value) this.raisedAt = this.clock();
    void this.shell.showPanel();
  }

  /** One second went by. */
  tick(): void {
    this.now.value = this.clock();
    const warning = this.budget.value.warning;
    if (warning) this.controller.warnOnce(warning);
  }

  private report(view: CallView): void {
    const waiting = isInCall(view) ? openApprovals(view) : [];
    const due = waiting.map((item) => item.expiresAt).filter((at): at is number => at !== undefined);
    const badge: CallBadge = {
      phase: view.phase,
      session: view.session,
      startedAt: view.startedAt,
      muted: view.muted,
      approvals: waiting.length,
      approvalDue: due.length ? Math.min(...due) : undefined,
      working: activeTurns(view).length > 0,
    };
    const text = JSON.stringify(badge);
    if (text === this.lastBadge) return;
    this.lastBadge = text;
    this.shell.reportCall(badge);
  }

  private remember(view: CallView): void {
    if (!view.session || !view.startedAt) return;
    const entry: RecentCall = {
      endedAt: view.endedAt ?? this.clock(),
      durationSeconds: Math.max(0, Math.round(((view.endedAt ?? this.clock()) - view.startedAt) / 1000)),
      costUsd: view.usage.costUsd,
      // Only what the session took: what waited in the call's own queue is not known to go on.
      leftRunning: takenTurns(view).length,
    };
    const next = { ...this.recent.value, [view.session]: entry };
    this.recent.value = next;
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify(next));
    } catch {
      // Remembering the last call is a convenience.
    }
  }
}

function readRecent(): Record<string, RecentCall> {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "{}") as Record<string, RecentCall>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}
