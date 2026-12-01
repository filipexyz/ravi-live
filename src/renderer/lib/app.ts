import { computed, type ReadonlySignal, type Signal, signal } from "@preact/signals";
import { budgetOf } from "../../core/budget.js";
import type { CallController } from "../../core/controller.js";
import { DemoCall } from "../../core/demo.js";
import { type Failure, serverFailure } from "../../core/errors.js";
import { type Cue, LiveCall } from "../../core/live-call.js";
import { activeTurns, type CallView, emptyCall, isInCall, openApprovals } from "../../core/view.js";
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
  readonly micLabel: ReadonlySignal<string> = computed(() =>
    currentDeviceLabel(this.devices.value.mics, this.mic.value),
  );
  readonly outputLabel: ReadonlySignal<string> = computed(() =>
    currentDeviceLabel(this.devices.value.outputs, this.output.value),
  );
  readonly budget = computed(() => budgetOf(this.call.value, this.now.value));

  private readonly voice: Voice | null;
  private readonly cues: CuePlayer;
  private readonly clock: () => number;
  private readonly disposers: Array<() => void> = [];
  private lastBadge = "";
  private starting = false;
  private sessionsRequest = 0;
  /** The panel is on screen, as far as the shell said. */
  private panelVisible = false;
  /** When the app last brought a hidden panel up by itself. */
  private raisedAt = 0;
  /** The devices the call and the cues were last told to use. */
  private appliedMic: string | undefined;
  private appliedOutput: string | undefined;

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
          this.panelVisible = true;
          void this.refresh();
        } else if (command.type === "hidden") this.panelVisible = false;
      }),
    );
    this.disposers.push(watchAudioDevices(() => void this.refreshDevices()));
    const timer = setInterval(() => this.tick(), 1000);
    this.disposers.push(() => clearInterval(timer));
    this.onShellState(await this.shell.getState());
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
      this.appliedMic = this.mic.value?.id;
      this.appliedOutput = this.output.value?.id;
      // From here the call itself says it is starting. Holding the flag any longer would ignore
      // the next tap for as long as an attempt the person already gave up on takes to time out.
      const started = this.controller.start({
        session: name,
        micDeviceId: this.appliedMic,
        outputDeviceId: this.appliedOutput,
      });
      this.starting = false;
      await started;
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

  /** When a tap on "approve" starts to count for this request. Until then the button is not live. */
  approveReadyAt(approvalId: string): number {
    const item = this.call.value.approvals.find((approval) => approval.id === approvalId);
    return Math.max(item?.receivedAt ?? 0, this.raisedAt) + APPROVE_GUARD_MS;
  }

  async approve(approvalId: string): Promise<void> {
    if (this.clock() < this.approveReadyAt(approvalId)) return;
    await this.controller.approve(approvalId);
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
    if (isInCall(this.call.value)) {
      try {
        // Switched first, kept only if it opened: the name on screen is the microphone in use.
        await this.controller.setMicrophone(chosen?.id);
      } catch {
        return;
      }
    }
    this.appliedMic = chosen?.id;
    await this.shell.saveSettings({ micId: chosen?.id ?? "", micLabel: chosen?.label ?? "" });
  }

  async chooseOutput(device: AudioDevice | undefined): Promise<void> {
    const chosen = device && !device.isDefault ? device : undefined;
    this.appliedOutput = chosen?.id;
    await this.shell.saveSettings({ outputId: chosen?.id ?? "", outputLabel: chosen?.label ?? "" });
    this.cues.setOutput(chosen?.id);
    await this.controller.setOutput(chosen?.id);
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
  }

  /**
   * The saved microphone and output, once they can be found. A device plugged in after the call
   * started, or a list that arrived after the settings, would otherwise be named on screen and
   * not used.
   */
  private async applyDevices(): Promise<void> {
    const output = this.output.value?.id;
    this.cues.setOutput(output);
    if (!isInCall(this.call.value)) return;
    if (output !== this.appliedOutput) {
      this.appliedOutput = output;
      await this.controller.setOutput(output);
    }
    const mic = this.mic.value?.id;
    // Only towards the saved device coming back. When it goes away the call moves by itself.
    if (mic === undefined) this.appliedMic = undefined;
    else if (mic !== this.appliedMic) {
      this.appliedMic = mic;
      await this.controller.setMicrophone(mic).catch(() => undefined);
    }
  }

  private onCall(view: CallView): void {
    const before = this.call.value;
    // What changed, changed now: a countdown that starts here must not start from a second gone by.
    this.now.value = this.clock();
    this.call.value = view;
    this.report(view);
    if (before.phase !== "ended" && view.phase === "ended") this.remember(view);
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
    if (!this.panelVisible) this.raisedAt = this.clock();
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
      leftRunning: activeTurns(view).length,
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
