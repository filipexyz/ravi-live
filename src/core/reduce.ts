import { cleanApprovalText } from "./approval-text.js";
import { failureForEndReason } from "./errors.js";
import {
  type ApprovalView,
  type CallView,
  type Caption,
  emptyCall,
  type Limits,
  type LinkState,
  MAX_CAPTIONS,
  type StartStep,
  type TurnState,
  type TurnView,
} from "./view.js";

/** One event of the `voice/{call}` stream, as `@ravi-os/voice` delivers it. */
export interface VoiceEventLike {
  callId?: string;
  seq: number;
  type: string;
  data: Record<string, unknown>;
  createdAt?: number;
}

export type CallAction =
  /** The person asked for a call. Everything from an earlier call is dropped. */
  | { type: "start"; session: string; at: number }
  | { type: "step"; step: StartStep }
  /** The server opened the call. `at` is when the clock (and the time cap) starts. */
  | { type: "opened"; callId: string; profileId?: string; lastSeq: number; at: number }
  | { type: "limits"; limits: Limits }
  | { type: "link"; link: LinkState }
  /** Media is flowing for the first time, or again after a reconnect. */
  | { type: "live" }
  | { type: "reconnecting" }
  | { type: "stream"; up: boolean }
  | { type: "muted"; muted: boolean }
  | { type: "hushed"; hushed: boolean }
  | { type: "approval-sending"; approvalId: string; choice: "approve" | "deny" }
  /** The request to approve or deny failed: the card is offered again. */
  | { type: "approval-reopen"; approvalId: string }
  | { type: "notice"; code: string; detail?: string; at: number }
  | { type: "notice-clear" }
  /** The call did not open. */
  | { type: "failed"; code: string; detail?: string; at: number }
  /** The app ended the call, or lost it for good, without a `call.ended` from the server. */
  | { type: "ended-locally"; reason: string; at: number; byYou?: boolean }
  | { type: "reset" }
  | { type: "event"; event: VoiceEventLike; at: number };

const TURN_STATES: readonly TurnState[] = ["queued", "running", "done", "failed", "cancelled"];
const TERMINAL: ReadonlySet<TurnState> = new Set(["done", "failed", "cancelled"]);
const REQUEST_LOOKBACK_MS = 20_000;

export function reduce(view: CallView, action: CallAction): CallView {
  switch (action.type) {
    case "start":
      return { ...emptyCall(action.session), phase: "starting", step: "mic" };
    case "step":
      return view.phase === "starting" ? { ...view, step: action.step } : view;
    case "opened":
      return {
        ...view,
        callId: action.callId,
        profileId: action.profileId,
        startedAt: action.at,
        lastSeq: Math.max(view.lastSeq, action.lastSeq),
      };
    case "limits":
      return { ...view, limits: action.limits };
    case "link":
      return view.link === action.link ? view : { ...view, link: action.link };
    case "live":
      if (view.phase === "ended" || view.phase === "failed" || view.phase === "idle") return view;
      return { ...view, phase: "live", step: undefined, link: "connected" };
    case "reconnecting":
      return view.phase === "live" ? { ...view, phase: "reconnecting" } : view;
    case "stream":
      return view.streamUp === action.up ? view : { ...view, streamUp: action.up };
    case "muted":
      return { ...view, muted: action.muted };
    case "hushed":
      return { ...view, hushed: action.hushed };
    case "approval-sending":
      return mapApproval(view, action.approvalId, (item) =>
        item.status === "open" ? { ...item, status: "sending", sending: action.choice } : item,
      );
    case "approval-reopen":
      return mapApproval(view, action.approvalId, (item) =>
        item.status === "sending" ? { ...item, status: "open", sending: undefined } : item,
      );
    case "notice":
      return { ...view, notice: { code: action.code, detail: action.detail, at: action.at } };
    case "notice-clear":
      return view.notice ? { ...view, notice: undefined } : view;
    case "failed":
      return {
        ...view,
        phase: "failed",
        step: undefined,
        link: "lost",
        streamUp: false,
        failure: { code: action.code, detail: action.detail, at: action.at },
      };
    case "ended-locally": {
      const ended = endCall(view, action.reason, action.at);
      return action.byYou && ended.phase === "ended" ? { ...ended, endedByYou: true } : ended;
    }
    case "reset":
      return emptyCall(view.session);
    case "event":
      return reduceEvent(view, action.event, action.at);
  }
}

function reduceEvent(view: CallView, event: VoiceEventLike, at: number): CallView {
  const data = event.data ?? {};
  if (event.type === "call.snapshot") return applySnapshot(withSkew(view, event, at), data, at);
  // The kit's own events carry the last seq again; they are not part of the stream's order.
  if (event.type === "error" && isLocalErrorCode(str(data.code))) return applyError(view, data, at);

  // Replays after a reconnect repeat events already applied.
  if (event.seq > 0 && event.seq <= view.lastSeq) return view;
  let next: CallView = event.seq > view.lastSeq ? { ...view, lastSeq: event.seq } : view;
  if (!next.streamUp) next = { ...next, streamUp: true };
  next = withSkew(next, event, at);
  // When it happened, on this Mac's clock.
  const stamped = typeof event.createdAt === "number" && event.createdAt > 0;
  const when = stamped ? (event.createdAt as number) + (next.clockSkew ?? 0) : at;

  switch (event.type) {
    case "call.state":
      // `ended` is followed by `call.ended`, which carries the reason.
      return next;
    case "call.ended": {
      const usage = readUsage(data.usage);
      return endCall(usage ? { ...next, usage } : next, str(data.reason) || "ended", when);
    }
    case "agent.state":
      return next;
    case "work.state":
      return applyWorkState(next, data, when);
    case "turn.accepted":
      return upsertTurn(next, str(data.turnId), when, (turn) => ({
        ...turn,
        accepted: true,
        request: str(data.text) || turn.request,
      }));
    case "work.tool":
      return applyTool(next, data, when);
    case "user.transcript":
      return applyUserTranscript(next, data, when);
    case "agent.transcript":
      return applyAgentTranscript(next, data, when);
    case "turn.completed":
      return upsertTurn(next, str(data.turnId), when, (turn) => ({
        ...turn,
        spokenText: str(data.spokenText) || turn.spokenText,
        fullText: str(data.fullText) || turn.fullText,
      }));
    case "turn.approval_requested":
      // Received when it got here: the time to read it starts on this screen, not on the server.
      return applyApprovalRequested(next, data, at, event.seq);
    case "turn.approval_resolved":
      return mapApproval(next, str(data.approvalId), (item) => ({
        ...item,
        status: decisionStatus(str(data.decision)),
        sending: undefined,
      }));
    case "usage": {
      const usage = readUsage(data);
      return usage ? { ...next, usage } : next;
    }
    case "error":
      return applyError(next, data, when);
    default:
      return next;
  }
}

/**
 * The server stamps events with its own clock, which may be seconds away from this Mac's. The event
 * that travelled fastest shows the difference best; a late one (a replay, a slow link) never widens it.
 */
function withSkew(view: CallView, event: VoiceEventLike, at: number): CallView {
  if (typeof event.createdAt !== "number" || event.createdAt <= 0) return view;
  const skew = Math.min(at - event.createdAt, view.clockSkew ?? Number.POSITIVE_INFINITY);
  return skew === view.clockSkew ? view : { ...view, clockSkew: skew };
}

function applySnapshot(view: CallView, data: Record<string, unknown>, at: number): CallView {
  const call = record(data.call);
  let next: CallView = { ...view, streamUp: true };
  const usage = readUsage(call?.usage);
  if (usage) next = { ...next, usage };
  const open = Array.isArray(data.openApprovals) ? data.openApprovals : [];
  for (const raw of open) {
    const item = record(raw);
    if (!item) continue;
    next = applyApprovalRequested(next, item, at);
  }
  return next;
}

function applyWorkState(view: CallView, data: Record<string, unknown>, when: number): CallView {
  const state = str(data.state) as TurnState;
  if (!TURN_STATES.includes(state)) return view;
  return upsertTurn(view, str(data.turnId), when, (turn) => {
    // A late "running" never reopens a finished turn.
    if (TERMINAL.has(turn.state) && !TERMINAL.has(state)) return turn;
    const next: TurnView = { ...turn, state };
    if (state === "running") {
      next.accepted = true;
      if (next.startedAt === undefined) next.startedAt = when;
    }
    if (TERMINAL.has(state)) {
      next.endedAt = next.endedAt ?? when;
      next.tools = next.tools.map((step) => (step.endedAt === undefined ? { ...step, endedAt: when } : step));
    }
    return next;
  });
}

function applyTool(view: CallView, data: Record<string, unknown>, when: number): CallView {
  const phase = str(data.phase);
  const name = str(data.name);
  return upsertTurn(view, str(data.turnId), when, (turn) => {
    if (phase === "started") {
      return { ...turn, tools: [...turn.tools, { name, startedAt: when }] };
    }
    if (phase !== "completed") return turn;
    // Tools may overlap: close the oldest open step with this name, else the oldest open one.
    let index = turn.tools.findIndex((step) => step.endedAt === undefined && step.name === name);
    if (index < 0) index = turn.tools.findIndex((step) => step.endedAt === undefined);
    if (index < 0) return turn;
    const tools = turn.tools.slice();
    tools[index] = { ...tools[index]!, endedAt: when };
    return { ...turn, tools };
  });
}

/**
 * A caption, never a turn: the server sends the transcript before it decides what to do with it,
 * and a spoken "cancela" carries a turn id that no turn will ever have. `work.state` makes turns.
 */
function applyUserTranscript(view: CallView, data: Record<string, unknown>, when: number): CallView {
  const text = str(data.text).trim();
  if (!text) return view;
  const turnId = str(data.turnId) || undefined;
  return pushCaption(view, { who: "you", text, at: when, ...(turnId ? { turnId } : {}) });
}

/**
 * What the person asked for, for a turn the session has not accepted yet (`turn.accepted` brings
 * the exact text later): the caption tagged with the turn, else what they said just before it.
 */
function requestFor(view: CallView, turnId: string, when: number): string {
  const tagged = view.captions.find((caption) => caption.turnId === turnId);
  if (tagged) return tagged.text;
  for (let i = view.captions.length - 1; i >= 0; i--) {
    const caption = view.captions[i]!;
    if (when - caption.at > REQUEST_LOOKBACK_MS) break;
    if (caption.who === "you" && !caption.turnId) return caption.text;
  }
  return "";
}

/**
 * A live call reports the voice twice: `{ source: "live" }` is what was actually said, sentence by
 * sentence, and `{ turnId }` is the line the session asked the voice to say. Only the first is a
 * caption; the second belongs to the turn's result.
 */
function applyAgentTranscript(view: CallView, data: Record<string, unknown>, when: number): CallView {
  const text = str(data.text).trim();
  if (!text) return view;
  const turnId = str(data.turnId) || undefined;
  if (turnId && str(data.source) !== "live") {
    return upsertTurn(view, turnId, when, (turn) => (turn.spokenText ? turn : { ...turn, spokenText: text }));
  }
  return pushCaption(view, { who: "ravi", text, at: when });
}

function applyApprovalRequested(view: CallView, data: Record<string, unknown>, at: number, seq?: number): CallView {
  const id = str(data.approvalId);
  if (!id) return view;
  const clean = cleanApprovalText(str(data.text));
  // The deadline is a moment on the server's clock: the countdown needs it on this one.
  const expiresAt = typeof data.expiresAt === "number" ? data.expiresAt + (view.clockSkew ?? 0) : undefined;
  const incoming: ApprovalView = {
    id,
    version: Number(data.version ?? 1) || 1,
    digest: str(data.digest),
    title: clean.title,
    text: clean.text,
    ...(str(data.type) ? { kind: str(data.type) } : {}),
    ...(expiresAt !== undefined ? { expiresAt } : {}),
    receivedAt: at,
    ...(seq ? { requestedSeq: seq } : {}),
    status: "open",
  };
  const existing = view.approvals.find((item) => item.id === id);
  if (!existing) return { ...view, approvals: [...view.approvals, incoming] };
  // A snapshot repeats open requests. Keep what the person is doing; refresh what the server owns.
  if (existing.status !== "open" && existing.status !== "sending") return view;
  return mapApproval(view, id, (item) => ({
    ...item,
    version: incoming.version,
    digest: incoming.digest,
    title: incoming.title || item.title,
    text: incoming.text || item.text,
    kind: item.kind ?? incoming.kind,
    expiresAt: incoming.expiresAt ?? item.expiresAt,
    requestedSeq: item.requestedSeq ?? incoming.requestedSeq,
  }));
}

function applyError(view: CallView, data: Record<string, unknown>, when: number): CallView {
  const code = str(data.code);
  switch (code) {
    case "STREAM_DROPPED":
      return view.streamUp ? { ...view, streamUp: false } : view;
    case "LISTENER_FAILED":
      return view;
    case "VOICE_TURN_TIMEOUT":
    case "VOICE_TURN_FAILED":
      return upsertTurn(view, str(data.turnId), when, (turn) => ({ ...turn, errorCode: code }));
    case "VOICE_LIMIT_REACHED":
      return { ...view, notice: { code, detail: str(data.limit) || undefined, at: when } };
    default:
      // Anything else is the server's or the live voice's own wording (`VOICE_LIVE_ERROR` carries
      // the provider's message). It has no words here and must not replace a notice that has.
      return view;
  }
}

function endCall(view: CallView, reason: string, at: number): CallView {
  if (view.phase === "ended" || view.phase === "failed" || view.phase === "idle") return view;
  if (view.phase === "starting") {
    // It ended before the voice connected: to the person, the call never opened.
    return {
      ...view,
      phase: "failed",
      step: undefined,
      link: "lost",
      streamUp: false,
      failure: { code: failureForEndReason(reason), detail: reason, at },
    };
  }
  return {
    ...view,
    phase: "ended",
    step: undefined,
    endReason: reason,
    endedAt: at,
    link: "lost",
    streamUp: false,
    hushed: false,
    // A request nobody can answer any more is not shown as answerable.
    approvals: view.approvals.map((item) =>
      item.status === "sending" ? { ...item, status: "open", sending: undefined } : item,
    ),
    // The server drops what was still waiting in the call's queue, and says nothing about it.
    // Work the session already took keeps going.
    turns: view.turns.map((turn) =>
      turn.state === "queued" && !turn.accepted ? { ...turn, state: "cancelled", endedAt: at } : turn,
    ),
  };
}

function upsertTurn(view: CallView, id: string, when: number, change: (turn: TurnView) => TurnView): CallView {
  if (!id) return view;
  const index = view.turns.findIndex((turn) => turn.id === id);
  if (index < 0) {
    const created = change({ id, request: requestFor(view, id, when), state: "queued", queuedAt: when, tools: [] });
    return { ...view, turns: [...view.turns, created] };
  }
  const current = view.turns[index]!;
  const changed = change(current);
  if (changed === current) return view;
  const turns = view.turns.slice();
  turns[index] = changed;
  return { ...view, turns };
}

function mapApproval(view: CallView, id: string, change: (item: ApprovalView) => ApprovalView): CallView {
  if (!id) return view;
  let touched = false;
  const approvals = view.approvals.map((item) => {
    if (item.id !== id) return item;
    const next = change(item);
    if (next !== item) touched = true;
    return next;
  });
  return touched ? { ...view, approvals } : view;
}

function pushCaption(view: CallView, caption: Omit<Caption, "id">): CallView {
  const last = view.captions[view.captions.length - 1];
  // The same line can arrive twice across a reconnect of the voice.
  if (last && last.who === caption.who && last.text === caption.text && caption.at - last.at < 1500) return view;
  const captions = [...view.captions, { ...caption, id: view.nextCaptionId }];
  if (captions.length > MAX_CAPTIONS) captions.splice(0, captions.length - MAX_CAPTIONS);
  return { ...view, captions, nextCaptionId: view.nextCaptionId + 1 };
}

function decisionStatus(decision: string): ApprovalView["status"] {
  if (decision === "approved") return "approved";
  if (decision === "expired") return "expired";
  return "rejected";
}

function isLocalErrorCode(code: string): boolean {
  return code === "STREAM_DROPPED" || code === "LISTENER_FAILED";
}

function readUsage(raw: unknown): CallView["usage"] | null {
  const usage = record(raw);
  if (!usage) return null;
  const engineSeconds = Number(usage.engineSeconds);
  const costUsd = Number(usage.estimatedCostUsd);
  if (!Number.isFinite(engineSeconds) && !Number.isFinite(costUsd)) return null;
  return {
    engineSeconds: Number.isFinite(engineSeconds) ? engineSeconds : 0,
    costUsd: Number.isFinite(costUsd) ? costUsd : 0,
  };
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}
