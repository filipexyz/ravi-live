/**
 * A scripted call. It feeds the same reducer the real stream feeds, in the order the server sends
 * things, so the panel behaves exactly as it does on a real call: late transcripts, silent work,
 * an approval that waits for a tap. No server, no microphone, no cost.
 */

import type { CallController } from "./controller.js";
import type { Cue, Levels, StartRequest } from "./live-call.js";
import { type CallAction, reduce } from "./reduce.js";
import { createStore, type Store } from "./store.js";
import { type CallView, currentTurn, emptyCall, isInCall } from "./view.js";

export interface DemoOptions {
  now?: () => number;
  onCue?: (cue: Cue) => void;
  /** Approve by itself after this long (the looping demo). `null` waits for a tap. */
  autoApproveMs?: number | null;
  /** Hang up by itself when the story is over. */
  autoEnd?: boolean;
  /** 2 plays twice as fast. Tests use a large number. */
  speed?: number;
  /** Start the clock this far into the call, for a believable timer. */
  alreadyMs?: number;
}

export const DEMO_REQUEST_1 = "Ravi, o que eu tenho na quinta?";
export const DEMO_REQUEST_2 = "E confirma com a Marina às três.";
export const DEMO_APPROVAL =
  "Enviar mensagem no WhatsApp para Marina Duarte: 'Confirmado, quinta às 15h na sala 2. Levo o contrato revisado.'";
export const DEMO_RESULT_1 = [
  "Quinta, 3 de dezembro:",
  "• 10:00 Revisão do contrato da Convit (45 min, Meet)",
  "• 15:00 Marina Duarte, ainda sem sala e sem confirmação",
  "• 18:30 Jantar com o Rafa, no Bráz",
].join("\n");
export const DEMO_RESULT_2 = [
  "Quinta, 3 de dezembro:",
  "• 10:00 Revisão do contrato da Convit (45 min, Meet)",
  "• 15:00 Marina Duarte, sala 2. Confirmado por WhatsApp agora.",
  "• 18:30 Jantar com o Rafa, no Bráz",
  "A reunião das 15h ainda não tinha sala; reservei a sala 2. O contrato revisado está em Documentos/Convit/contrato-v3.pdf.",
].join("\n");

class Stopped extends Error {}

export class DemoCall implements CallController {
  readonly store: Store<CallView> = createStore(emptyCall());

  private readonly now: () => number;
  private readonly speed: number;
  private readonly options: DemoOptions;
  private generation = 0;
  private seq = 0;
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private stoppers = new Set<() => void>();
  /** Until when each side "speaks", in clock time. */
  private youUntil = 0;
  private raviUntil = 0;
  private cancelled = new Set<string>();
  private decide: ((decision: "approved" | "rejected") => void) | null = null;
  /** Drops the request that is waiting for an answer, when its work is cancelled. */
  private withdraw: (() => void) | null = null;
  private warned = new Set<string>();

  constructor(options: DemoOptions = {}) {
    this.options = options;
    this.now = options.now ?? (() => Date.now());
    this.speed = options.speed ?? 1;
  }

  get view(): CallView {
    return this.store.get();
  }

  levels(): Levels {
    const now = this.now();
    const view = this.view;
    const live = view.phase === "live" || view.phase === "reconnecting";
    const youSpeaking = live && now < this.youUntil;
    const raviSpeaking = live && now < this.raviUntil && !view.hushed;
    return {
      you: youSpeaking ? speech(now, 0) : live ? roomTone(now, 0) : 0,
      ravi: raviSpeaking ? speech(now, 1.7) : 0,
      youSpeaking,
      raviSpeaking,
    };
  }

  async start(request: StartRequest): Promise<void> {
    if (isInCall(this.view)) return;
    const generation = ++this.generation;
    this.reset();
    this.dispatch({ type: "start", session: request.session, at: this.now() });
    try {
      await this.wait(650, generation);
      this.dispatch({ type: "step", step: "offer" });
      await this.wait(350, generation);
      this.dispatch({ type: "step", step: "server" });
      await this.wait(700, generation);
      this.dispatch({
        type: "opened",
        callId: "call_demo",
        profileId: "default",
        lastSeq: 0,
        at: this.now() - (this.options.alreadyMs ?? 0),
      });
      this.dispatch({ type: "limits", limits: { maxCallMinutes: 30, maxCallCostUsd: 2, maxDailyCostUsd: 10 } });
      this.emit("call.snapshot", { call: { usage: { engineSeconds: 0, estimatedCostUsd: 0 } }, openApprovals: [] });
      this.dispatch({ type: "step", step: "media" });
      await this.wait(500, generation);
      this.dispatch({ type: "live" });
      this.cue("connected");
      await this.story(generation);
    } catch (error) {
      if (!(error instanceof Stopped)) throw error;
    }
  }

  /** The story of the brief: a question, work, an interruption, an approval, a result. */
  private async story(generation: number): Promise<void> {
    const wait = (ms: number) => this.wait(ms, generation);
    await wait(1400);

    // The person asks. The transcript arrives late, as one whole utterance.
    await this.youSay(2300, generation);
    this.emit("user.transcript", { text: DEMO_REQUEST_1, turnId: "t1" });
    this.emit("work.state", { turnId: "t1", state: "queued" });
    this.emit("turn.accepted", { turnId: "t1", sessionName: this.view.session, text: "O que eu tenho na quinta?" });
    this.emit("agent.state", { state: "thinking" });
    this.usage(8, 0.007);

    // Ravi acknowledges while the session starts working.
    void this.raviSays("Deixa eu olhar tua agenda.", 1700, generation).catch(() => undefined);
    await wait(500);
    this.emit("work.state", { turnId: "t1", state: "running" });
    await wait(300);
    let asked = false;
    const askSecond = async () => {
      asked = true;
      await this.youSay(2400, generation);
      this.emit("user.transcript", { text: DEMO_REQUEST_2, turnId: "t2" });
      // It waits in the call's queue: the session takes one request at a time.
      this.emit("work.state", { turnId: "t2", state: "queued" });
      this.usage(19, 0.016);
    };
    const first = await this.work("t1", generation, async () => {
      await this.tool("t1", "mcp__calendar__list_events", 3000, generation);
      await this.tool("t1", "Read", 1000, generation);
      this.emit("work.tool", { turnId: "t1", phase: "started", name: "mcp__whatsapp__search" });
      await this.wait(1800, generation, "t1");
      // The person keeps talking while the session works.
      await askSecond();
      await this.wait(1500, generation, "t1");
      this.emit("work.tool", { turnId: "t1", phase: "completed", name: "mcp__whatsapp__search" });
      await wait(300);
    });
    if (first) {
      this.emit("work.state", { turnId: "t1", state: "done" });
      this.emit("turn.completed", {
        turnId: "t1",
        spokenText: "Quinta tu tens três compromissos.",
        fullText: DEMO_RESULT_1,
        delivery: "speak",
      });
      this.cue("result");
      this.emit("agent.transcript", { text: "Quinta tu tens três compromissos.", turnId: "t1" });
      this.emit("agent.state", { state: "listening" });
      void this.raviSays("Quinta tu tens três compromissos.", 2000, generation).catch(() => undefined);
    }

    // The second request was waiting its turn (or comes now, if the first was cancelled early).
    if (!asked) await askSecond();
    await wait(900);
    if (this.cancelled.has("t2")) {
      this.emit("work.state", { turnId: "t2", state: "cancelled" });
    } else {
      this.emit("turn.accepted", {
        turnId: "t2",
        sessionName: this.view.session,
        text: "Confirma com a Marina às três.",
      });
      this.emit("work.state", { turnId: "t2", state: "running" });
      let decision: "approved" | "rejected" = "approved";
      const second = await this.work("t2", generation, async () => {
        await this.tool("t2", "mcp__contacts__find", 1100, generation);
        this.emit("work.tool", { turnId: "t2", phase: "started", name: "mcp__whatsapp__send" });
        await wait(700);
        this.emit("turn.approval_requested", {
          approvalId: "ap_demo",
          version: 1,
          digest: "sha256:demo",
          text: `📋 *Permissão solicitada*\n\n${DEMO_APPROVAL}\n\n_Reaja com 👍 ou ❤️ pra aprovar, ou responda pra rejeitar._`,
          type: "permission",
          expiresAt: this.now() + 300_000,
        });
        this.cue("approval");
        decision = await this.decision(generation);
        this.emit("turn.approval_resolved", { approvalId: "ap_demo", decision });
        await wait(decision === "approved" ? 1600 : 500);
        this.emit("work.tool", { turnId: "t2", phase: "completed", name: "mcp__whatsapp__send" });
        await wait(400);
      });
      if (second) {
        const approved = decision === "approved";
        const spoken = approved
          ? "Quinta tu tens três compromissos, e a Marina já está confirmada."
          : "Tudo bem, não mandei nada para a Marina.";
        this.emit("work.state", { turnId: "t2", state: "done" });
        this.emit("turn.completed", {
          turnId: "t2",
          spokenText: spoken,
          fullText: approved
            ? DEMO_RESULT_2
            : "Não enviei a mensagem para a Marina Duarte. A reunião de quinta às 15h continua sem confirmação.",
          delivery: "speak",
        });
        this.cue("result");
        this.emit("agent.transcript", { text: spoken, turnId: "t2" });
        this.emit("agent.state", { state: "listening" });
        this.usage(41, 0.034);
        await this.raviSays(spoken, 3400, generation);
      }
    }

    await wait(4200);
    if (this.options.autoEnd) await this.hangUp();
  }

  // -------------------------------------------------------------------------
  // Controls (same surface as a real call)
  // -------------------------------------------------------------------------

  async hangUp(): Promise<void> {
    const view = this.view;
    if (!isInCall(view)) return;
    this.generation++;
    this.clearTimers();
    this.decide = null;
    if (view.phase === "starting") this.dispatch({ type: "reset" });
    else {
      this.dispatch({ type: "ended-locally", reason: "ended", at: this.now(), byYou: true });
      this.cue("ended");
    }
  }

  setMuted(muted: boolean): void {
    if (isInCall(this.view)) this.dispatch({ type: "muted", muted });
  }

  hush(): void {
    if (this.view.phase !== "live" || this.view.hushed) return;
    this.dispatch({ type: "hushed", hushed: true });
    const generation = this.generation;
    const release = () => {
      if (generation !== this.generation || !this.view.hushed) return;
      if (this.now() >= this.raviUntil) this.dispatch({ type: "hushed", hushed: false });
      else this.later(release, 150);
    };
    this.later(release, 400);
  }

  unhush(): void {
    if (this.view.hushed) this.dispatch({ type: "hushed", hushed: false });
  }

  async cancelWork(turnId?: string): Promise<void> {
    const id = turnId ?? currentTurn(this.view)?.id;
    if (!id) return;
    this.cancelled.add(id);
    // Cancelled while it waited for an answer: the request goes with it.
    if (id === "t2" && this.withdraw) {
      this.emit("turn.approval_resolved", { approvalId: "ap_demo", decision: "rejected" });
      this.withdraw();
    }
  }

  async endStrayCalls(): Promise<void> {}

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
    const decide = this.decide;
    this.decide = null;
    // The server takes a moment to answer.
    this.later(() => decide?.(choice === "approve" ? "approved" : "rejected"), 450);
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

  warnOnce(kind: "time" | "cost"): void {
    if (this.warned.has(kind)) return;
    this.warned.add(kind);
    this.cue("warning");
  }

  dispose(): void {
    this.generation++;
    this.clearTimers();
  }

  // -------------------------------------------------------------------------
  // Script helpers
  // -------------------------------------------------------------------------

  /** Runs one turn's steps; false when the person cancelled it meanwhile. */
  private async work(turnId: string, generation: number, steps: () => Promise<void>): Promise<boolean> {
    try {
      await steps();
    } catch (error) {
      if (!(error instanceof Cancelled)) throw error;
    }
    if (generation !== this.generation) throw new Stopped();
    if (!this.cancelled.has(turnId)) return true;
    this.emit("work.state", { turnId, state: "cancelled" });
    return false;
  }

  private async tool(turnId: string, name: string, ms: number, generation: number): Promise<void> {
    this.emit("work.tool", { turnId, phase: "started", name });
    await this.wait(ms, generation, turnId);
    this.emit("work.tool", { turnId, phase: "completed", name });
    await this.wait(200, generation, turnId);
  }

  private async youSay(ms: number, generation: number): Promise<void> {
    // A muted microphone sends nothing: the person is not heard until they unmute.
    while (this.view.muted) await this.wait(250, generation);
    this.youUntil = this.now() + ms / this.speed;
    await this.wait(ms + 350, generation);
  }

  private async raviSays(text: string, ms: number, generation: number): Promise<void> {
    this.raviUntil = this.now() + ms / this.speed;
    // The caption arrives a little after the voice starts.
    await this.wait(Math.min(450, ms / 2), generation);
    this.emit("agent.transcript", { text, source: "live" });
    await this.wait(ms - Math.min(450, ms / 2) + 250, generation);
  }

  private decision(generation: number): Promise<"approved" | "rejected"> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const settle = (decision: "approved" | "rejected") => {
        if (settled) return;
        settled = true;
        this.stoppers.delete(stop);
        this.withdraw = null;
        if (generation !== this.generation) reject(new Stopped());
        else resolve(decision);
      };
      const stop = () => {
        settled = true;
        this.withdraw = null;
        reject(new Stopped());
      };
      this.stoppers.add(stop);
      this.decide = settle;
      this.withdraw = () => {
        if (settled) return;
        settled = true;
        this.stoppers.delete(stop);
        this.decide = null;
        this.withdraw = null;
        reject(new Cancelled());
      };
      const auto = this.options.autoApproveMs;
      if (auto !== null && auto !== undefined) {
        this.later(() => {
          if (this.decide !== settle) return;
          this.dispatch({ type: "approval-sending", approvalId: "ap_demo", choice: "approve" });
          this.decide = null;
          this.later(() => settle("approved"), 450);
        }, auto);
      }
    });
  }

  private usage(engineSeconds: number, estimatedCostUsd: number): void {
    this.emit("usage", { engineSeconds, estimatedCostUsd });
  }

  private emit(type: string, data: Record<string, unknown>): void {
    const seq = type === "call.snapshot" ? 0 : ++this.seq;
    const at = this.now();
    this.dispatch({ type: "event", event: { callId: "call_demo", seq, type, data, createdAt: at }, at });
  }

  private wait(ms: number, generation: number, turnId?: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const stop = () => reject(new Stopped());
      this.stoppers.add(stop);
      this.later(() => {
        this.stoppers.delete(stop);
        if (generation !== this.generation) reject(new Stopped());
        else if (turnId && this.cancelled.has(turnId)) reject(new Cancelled());
        else resolve();
      }, ms);
    });
  }

  private later(run: () => void, ms: number): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      run();
    }, ms / this.speed);
    this.timers.add(timer);
  }

  /** Stops the script where it is: every step waiting on a timer or on a tap gives up. */
  private clearTimers(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    const stoppers = [...this.stoppers];
    this.stoppers.clear();
    for (const stop of stoppers) stop();
  }

  private reset(): void {
    this.clearTimers();
    this.seq = 0;
    this.youUntil = 0;
    this.raviUntil = 0;
    this.cancelled.clear();
    this.decide = null;
    this.withdraw = null;
    this.warned.clear();
  }

  private cue(cue: Cue): void {
    this.options.onCue?.(cue);
  }

  private dispatch(action: CallAction): void {
    this.store.update((view) => reduce(view, action));
  }
}

class Cancelled extends Error {}

/** A believable speech envelope: syllables with pauses, never a flat bar. */
export function speech(now: number, phase: number): number {
  const t = now / 1000 + phase;
  const syllable = Math.abs(Math.sin(t * 9.1)) ** 0.7;
  const word = 0.6 + 0.4 * Math.sin(t * 2.3 + 1);
  const breath = Math.sin(t * 0.9 + 2) > -0.75 ? 1 : 0.25;
  return clamp(0.34 + 0.52 * syllable * word * breath);
}

/** What an open microphone reads in a quiet room. */
export function roomTone(now: number, phase: number): number {
  const t = now / 1000 + phase;
  return clamp(0.07 + 0.03 * Math.sin(t * 3.1) + 0.02 * Math.sin(t * 7.7));
}

function clamp(value: number): number {
  return Math.min(1, Math.max(0, value));
}
