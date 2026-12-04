import type { CallController } from "../core/controller.js";
import { roomTone, speech } from "../core/demo.js";
import type { Levels, StartRequest } from "../core/live-call.js";
import { type CallAction, reduce } from "../core/reduce.js";
import { createStore, type Store } from "../core/store.js";
import { type CallView, currentTurn, emptyCall, isInCall } from "../core/view.js";

/**
 * A call held at one moment, for looking at a single state of the panel. Its view is built the way
 * a real call builds it (actions and stream events through the reducer); its buttons answer the way
 * the server would, so a still scene can be clicked. No server, no microphone.
 */
export class SceneCall implements CallController {
  readonly store: Store<CallView> = createStore(emptyCall());
  private seq = 0;
  /** While each side "speaks", in clock time: [from, until]. */
  private youSpans: Array<[number, number]> = [];
  private raviSpans: Array<[number, number]> = [];
  private timers = new Set<ReturnType<typeof setTimeout>>();

  constructor(
    private readonly now: () => number,
    /** A still scene has no call to open. A page that has one hears who was asked for. */
    private readonly onStart?: (request: StartRequest) => void,
  ) {}

  get view(): CallView {
    return this.store.get();
  }

  levels(): Levels {
    const now = this.now();
    const view = this.view;
    const live = view.phase === "live";
    const within = (spans: Array<[number, number]>) => spans.some(([from, until]) => now >= from && now < until);
    const youSpeaking = live && within(this.youSpans);
    const raviSpeaking = live && !view.hushed && within(this.raviSpans);
    return {
      you: youSpeaking ? speech(now, 0) : live ? roomTone(now, 0) : 0,
      ravi: raviSpeaking ? speech(now, 1.7) : 0,
      youSpeaking,
      raviSpeaking,
    };
  }

  // -------------------------------------------------------------------------
  // The scene's script
  // -------------------------------------------------------------------------

  dispatch(action: CallAction): void {
    this.store.update((view) => reduce(view, action));
  }

  /** One event of the stream, numbered and timed like the server's. */
  emit(type: string, data: Record<string, unknown>): void {
    const seq = type === "call.snapshot" ? 0 : ++this.seq;
    const at = this.now();
    this.dispatch({ type: "event", event: { callId: "call_demo", seq, type, data, createdAt: at }, at });
  }

  youSpeak(from: number, until: number): void {
    this.youSpans.push([from, until]);
  }

  raviSpeaks(from: number, until: number): void {
    this.raviSpans.push([from, until]);
  }

  // -------------------------------------------------------------------------
  // The same controls a real call has
  // -------------------------------------------------------------------------

  async start(request: StartRequest): Promise<void> {
    this.onStart?.(request);
  }

  async hangUp(): Promise<void> {
    const view = this.view;
    if (!isInCall(view)) return;
    if (view.phase === "starting") this.dispatch({ type: "reset" });
    else this.dispatch({ type: "ended-locally", reason: "ended", at: this.now(), byYou: true });
  }

  async endStrayCalls(): Promise<void> {}

  setMuted(muted: boolean): void {
    if (isInCall(this.view)) this.dispatch({ type: "muted", muted });
  }

  hush(): void {
    if (this.view.phase !== "live" || this.view.hushed) return;
    this.dispatch({ type: "hushed", hushed: true });
  }

  unhush(): void {
    if (this.view.hushed) this.dispatch({ type: "hushed", hushed: false });
  }

  async cancelWork(turnId?: string): Promise<void> {
    const id = turnId ?? currentTurn(this.view)?.id;
    if (!id) return;
    for (const item of this.view.approvals) {
      if (item.status === "open") this.emit("turn.approval_resolved", { approvalId: item.id, decision: "rejected" });
    }
    this.emit("work.state", { turnId: id, state: "cancelled" });
  }

  async approve(approvalId: string): Promise<void> {
    this.answer(approvalId, "approve");
  }

  async deny(approvalId: string): Promise<void> {
    this.answer(approvalId, "deny");
  }

  private answer(approvalId: string, choice: "approve" | "deny"): void {
    const item = this.view.approvals.find((approval) => approval.id === approvalId);
    if (item?.status !== "open" || !isInCall(this.view)) return;
    this.dispatch({ type: "approval-sending", approvalId, choice });
    // The server takes a moment to answer.
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      this.emit("turn.approval_resolved", { approvalId, decision: choice === "approve" ? "approved" : "rejected" });
    }, 450);
    this.timers.add(timer);
  }

  async setMicrophone(): Promise<boolean> {
    return true;
  }
  async setOutput(): Promise<boolean> {
    return true;
  }
  devicesInUse(): null {
    return null;
  }

  dismiss(): void {
    if (!isInCall(this.view)) this.dispatch({ type: "reset" });
  }

  clearNotice(): void {
    this.dispatch({ type: "notice-clear" });
  }

  warnOnce(): void {}

  dispose(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }
}
