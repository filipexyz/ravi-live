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
import { getShell, hasNativeShell } from "./shell.js";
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
  /** A scripted call and sample data: nothing leaves the window. */
  demo?: boolean;
  shell?: Shell;
  voice?: Voice;
  controller?: CallController;
  cues?: CuePlayer;
  now?: () => number;
}

const RECENT_KEY = "ravi-voice.recent.v1";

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

  constructor(options: AppOptions = {}) {
    this.demo = options.demo ?? !hasNativeShell();
    this.shell = options.shell ?? getShell();
    this.clock = options.now ?? (() => Date.now());
    this.now = signal(this.clock());
    this.cues = options.cues ?? createCuePlayer();
    const onCue = (cue: Cue) => this.onCue(cue);
    if (options.controller) {
      this.controller = options.controller;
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
        else if (command.type === "shown") void this.refresh();
      }),
    );
    this.disposers.push(watchAudioDevices(() => void this.refreshDevices()));
    const timer = setInterval(() => this.tick(), 1000);
    this.disposers.push(() => clearInterval(timer));
    this.onShellState(await this.shell.getState());
    await this.refresh();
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
    const before = this.sessions.value;
    this.sessions.value = { ...before, status: before.items.length ? before.status : "loading" };
    try {
      const listed = await this.voice.sessions();
      this.sessions.value = { status: "ready", items: listed.items, total: listed.total };
    } catch (error) {
      this.sessions.value = { status: "failed", items: [], total: 0, failure: serverFailure(error) };
    }
  }

  async refreshDevices(): Promise<void> {
    this.devices.value = this.demo ? DEMO_DEVICES : await listAudioDevices();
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
      await this.controller.start({
        session: name,
        micDeviceId: this.mic.value?.id,
        outputDeviceId: this.output.value?.id,
      });
      // Device names are only readable once the microphone was allowed.
      void this.refreshDevices();
    } finally {
      this.starting = false;
    }
  }

  hangUp(): Promise<void> {
    return this.controller.hangUp();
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

  approve(approvalId: string): Promise<void> {
    return this.controller.approve(approvalId);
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
    await this.shell.saveSettings({ micId: chosen?.id ?? "", micLabel: chosen?.label ?? "" });
    if (isInCall(this.call.value)) await this.controller.setMicrophone(chosen?.id).catch(() => undefined);
  }

  async chooseOutput(device: AudioDevice | undefined): Promise<void> {
    const chosen = device && !device.isDefault ? device : undefined;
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
    // A key was saved or removed while the panel was open.
    if (before && before.pairing.paired !== state.pairing.paired) void this.refreshSessions();
  }

  private onCall(view: CallView): void {
    const before = this.call.value;
    this.call.value = view;
    this.report(view);
    if (before.phase !== "ended" && view.phase === "ended") this.remember(view);
    // A call that fails, or ends on its own, must not do so behind a hidden panel.
    if (
      before.phase !== view.phase &&
      (view.phase === "failed" || (view.phase === "ended" && view.endReason !== "ended"))
    ) {
      void this.shell.showPanel();
    }
  }

  private onCue(cue: Cue): void {
    this.cues.play(cue);
    // Nothing is said aloud about a request or a late result: bring the panel up.
    if (cue === "approval" || cue === "result") void this.shell.showPanel();
  }

  private tick(): void {
    this.now.value = this.clock();
    if (this.budget.value.warning) {
      this.controller.warnOnce();
      void this.shell.showPanel();
    }
  }

  private report(view: CallView): void {
    const badge: CallBadge = {
      phase: view.phase,
      session: view.session,
      startedAt: view.startedAt,
      muted: view.muted,
      approvals: isInCall(view) ? openApprovals(view).length : 0,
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
