import { cleanApprovalText } from "./approval-text.js";
import { failureForEndReason } from "./errors.js";
import {
  type ApprovalView,
  answersOut,
  type CallView,
  type Caption,
  type ClockSample,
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
  /**
   * The request is offered again. With `callId` the server refused the answer, which stands for that
   * call also after it ended; `closed` when it said the request was no longer open there. Without,
   * the answer left during the call and nothing came back about it (the server had not decided, or
   * its reply was lost): the request keeps that an answer is out.
   */
  | { type: "approval-reopen"; approvalId: string; callId?: string; closed?: boolean }
  /** After the call: the server said the request was no longer open when the answer got there. */
  | { type: "approval-gone"; approvalId: string; callId: string }
  /** The server's own reply to an answer. It is about that call's request whenever it arrives. */
  | { type: "approval-answered"; callId: string; approvalId: string; decision: string }
  | { type: "notice"; code: string; detail?: string; at: number }
  | { type: "notice-clear" }
  /** The call did not open. */
  | { type: "failed"; code: string; detail?: string; at: number }
  /**
   * The app ended the call, or lost it for good, without a `call.ended` from the server.
   * `unconfirmed`: the server has not been heard to end it, so what waits in its queue may still run.
   */
  | { type: "ended-locally"; reason: string; at: number; byYou?: boolean; unconfirmed?: boolean }
  /** The end reached the server: what was only waiting in the call's queue is dropped for certain. */
  | { type: "end-confirmed"; callId: string }
  | { type: "reset" }
  | { type: "event"; event: VoiceEventLike; at: number };

const TURN_STATES: readonly TurnState[] = ["queued", "running", "done", "failed", "cancelled"];
const TERMINAL: ReadonlySet<TurnState> = new Set(["done", "failed", "cancelled"]);
const REQUEST_LOOKBACK_MS = 20_000;
/** How far back the fastest event is looked for. Longer, and a clock that was set would be believed late. */
const SKEW_WINDOW_MS = 30_000;
/** How long a wider difference must have lasted before it is believed. One late event does not last. */
const SKEW_CONFIRM_MS = 3000;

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
    case "approval-reopen": {
      if (action.callId !== undefined && action.callId !== view.callId) return view;
      const refused = action.callId !== undefined;
      const over = view.phase === "ended";
      return mapApproval(view, action.approvalId, (item) => {
        if (item.status === "sending") {
          // An answer already out is not erased by the one that went after it.
          if (!refused) return reopened({ ...item, unconfirmed: answersOut(item) }, over);
          // No longer open there: kept for an end of the call that comes before the stream says more.
          return reopened(action.closed ? { ...item, closed: item.sending } : item, over);
        }
        return refused && item.status === "sent" ? reopened(item, over) : item;
      });
    }
    case "approval-gone":
      if (action.callId !== view.callId) return view;
      return mapApproval(view, action.approvalId, (item) => {
        if (item.status !== "sent") return item;
        // An earlier answer with no word back may be what closed it: that one is still out.
        return item.unconfirmed ? reopened(item, true) : { ...item, status: "gone" };
      });
    case "approval-answered":
      if (action.callId !== view.callId) return view;
      return confirmed(
        mapApproval(view, action.approvalId, (item) =>
          item.status === "open" || item.status === "sending" || item.status === "sent"
            ? { ...item, status: decisionStatus(action.decision), sending: undefined }
            : item,
        ),
        action.approvalId,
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
      const ended = endCall(view, action.reason, action.at, !action.unconfirmed);
      return action.byYou && ended.phase === "ended" ? { ...ended, endedByYou: true } : ended;
    }
    case "end-confirmed":
      if (view.phase !== "ended" || view.callId !== action.callId || view.endedBlind) return view;
      return dropWaiting(view, view.endedAt ?? 0);
    case "reset":
      return emptyCall(view.session);
    case "event":
      return reduceEvent(view, action.event, action.at);
  }
}

function reduceEvent(view: CallView, event: VoiceEventLike, at: number): CallView {
  const data = event.data ?? {};
  if (event.type === "call.snapshot") return applySnapshot(withSkew({ ...view, lastEventAt: at }, event, at), data, at);
  // The kit's own events carry the last seq again; they are not part of the stream's order.
  if (event.type === "error" && isLocalErrorCode(str(data.code))) return applyError(view, data, at);

  // Replays after a reconnect repeat events already applied.
  if (event.seq > 0 && event.seq <= view.lastSeq) return view;
  let next: CallView = { ...view, lastSeq: Math.max(view.lastSeq, event.seq), streamUp: true, lastEventAt: at };
  next = withSkew(next, event, at);
  // When it happened, on this Mac's clock.
  const when = isMoment(event.createdAt) ? event.createdAt + (next.clockSkew ?? 0) : at;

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
      return confirmed(
        mapApproval(next, str(data.approvalId), (item) => ({
          ...item,
          status: decisionStatus(str(data.decision)),
          sending: undefined,
        })),
        str(data.approvalId),
      );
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

/** A stamp that can be a moment on a clock: the server's own, never something this file trusts blindly. */
function isMoment(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/**
 * The server stamps events with its own clock, which may be seconds away from this Mac's. The event
 * that travelled fastest shows the difference best: a late one (a replay, a slow link) does not widen
 * it while a faster one arrived in the last half minute.
 *
 * Fastest of the last half minute, not of the whole call: either clock can be set while a call is on
 * (a Mac waking up, a time server answering), and a minimum kept for ever would never notice. After
 * a half minute with no event the next one is all there is, and it may simply be late: a difference
 * that grew is believed only once readings a few seconds apart agree on it. A clock that was set
 * keeps saying so; a slow delivery does not. Until then things are still placed by the difference
 * known before, and a request shows no more time than it has. One that shrank is believed at once.
 */
function withSkew(view: CallView, event: VoiceEventLike, at: number): CallView {
  if (!isMoment(event.createdAt)) return view;
  const skew = at - event.createdAt;
  // A reading dated after `at` is from before this Mac's clock went back, and says nothing about now.
  const recent = (view.clockSamples ?? []).filter((old) => old.at > at - SKEW_WINDOW_MS && old.at <= at);
  // What is left is in order of arrival and of size: the first is the smallest still in the window.
  const kept = recent.filter((old) => old.skew < skew);
  // The readings this one takes the place of were at least as wide: it has lasted as long as they did.
  const since = Math.min(at, ...recent.filter((old) => old.skew >= skew).map((old) => old.since));
  const clockSamples: ClockSample[] = [...kept, { at, skew, since }];
  const fastest = clockSamples[0]!;
  const grew = view.clockSkew !== undefined && fastest.skew > view.clockSkew;
  const clockSkew = grew && at - fastest.since < SKEW_CONFIRM_MS ? view.clockSkew! : fastest.skew;
  if (clockSkew === view.clockSkew) return { ...view, clockSamples };
  // A deadline is a moment on the server's clock: it moves with what is known of the difference.
  const approvals = view.approvals.map((item) =>
    item.serverExpiresAt !== undefined && (item.status === "open" || item.status === "sending")
      ? { ...item, expiresAt: item.serverExpiresAt + clockSkew }
      : item,
  );
  return { ...view, clockSkew, clockSamples, approvals };
}

function applySnapshot(view: CallView, data: Record<string, unknown>, at: number): CallView {
  const call = record(data.call);
  let next: CallView = { ...view, streamUp: true };
  const usage = readUsage(call?.usage);
  if (usage) next = { ...next, usage };
  const open = Array.isArray(data.openApprovals) ? data.openApprovals : [];
  // The server lists the newest first. They are answered oldest first, like the ones that arrive one by one.
  for (const raw of open.slice().reverse()) {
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
  const serverExpiresAt = isMoment(data.expiresAt) ? data.expiresAt : undefined;
  const incoming: ApprovalView = {
    id,
    version: Number(data.version ?? 1) || 1,
    digest: str(data.digest),
    title: clean.title,
    text: clean.text,
    ...(clean.from ? { from: clean.from } : {}),
    ...(str(data.type) ? { kind: str(data.type) } : {}),
    ...(serverExpiresAt !== undefined ? { expiresAt: serverExpiresAt + (view.clockSkew ?? 0), serverExpiresAt } : {}),
    receivedAt: at,
    ...(seq ? { requestedSeq: seq } : {}),
    status: "open",
  };
  const existing = view.approvals.find((item) => item.id === id);
  if (!existing) return { ...view, approvals: [...view.approvals, incoming] };
  // A snapshot repeats open requests. Keep what the person is doing; refresh what the server owns.
  if (existing.status !== "open" && existing.status !== "sending") return view;
  return mapApproval(view, id, (item) => {
    const text = incoming.text || item.text;
    // Another thing to agree to under the same id: whoever is looking at it has to be told.
    const changed = incoming.version !== item.version || incoming.digest !== item.digest || text !== item.text;
    return {
      ...item,
      version: incoming.version,
      digest: incoming.digest,
      title: incoming.title || item.title,
      text,
      from: incoming.from ?? item.from,
      kind: item.kind ?? incoming.kind,
      expiresAt: incoming.expiresAt ?? item.expiresAt,
      serverExpiresAt: incoming.serverExpiresAt ?? item.serverExpiresAt,
      requestedSeq: item.requestedSeq ?? incoming.requestedSeq,
      // An answer still out, or refused, was an answer to the words that are gone.
      ...(changed ? { changedAt: at, unconfirmed: undefined, closed: undefined } : {}),
    };
  });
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

/**
 * `heard`: the server ended the call or is known to have. Only then is the fate of what waited in
 * its queue a fact, and only of what was known to wait there: with the stream down, the view of the
 * queue is as old as the last event, and the server may have handed it to the session since.
 */
function endCall(view: CallView, reason: string, at: number, heard = true): CallView {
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
  const ended: CallView = {
    ...view,
    phase: "ended",
    step: undefined,
    endReason: reason,
    endedAt: at,
    link: "lost",
    streamUp: false,
    hushed: false,
    // An answer that left and was not confirmed is neither answered nor unanswered: it was sent.
    // The server's reply, when it comes, says which (`approval-answered`, `approval-reopen`).
    approvals: view.approvals.map((item) =>
      item.status === "sending" ? { ...item, status: "sent" } : item.status === "open" ? reopened(item, true) : item,
    ),
    ...(view.streamUp ? {} : { endedBlind: true }),
  };
  return heard && view.streamUp ? dropWaiting(ended, at) : ended;
}

/**
 * A request back in the person's hands. Once the call is over nobody can answer it again, and an
 * answer that left earlier with no word back is what there is to say of it: it was sent. Failing
 * that, one the server had called no longer open is gone, not waiting to expire.
 */
function reopened(item: ApprovalView, over: boolean): ApprovalView {
  if (over && item.unconfirmed) {
    return { ...item, status: "sent", sending: item.unconfirmed === "both" ? undefined : item.unconfirmed };
  }
  if (over && item.closed) return { ...item, status: "gone", sending: item.closed };
  return item.status === "open" ? item : { ...item, status: "open", sending: undefined };
}

/** A request got its answer: a notice that no confirmation had come for it is no longer true. */
function confirmed(view: CallView, approvalId: string): CallView {
  const stale = view.notice?.code === "APPROVAL_UNCONFIRMED" && view.notice.detail === approvalId;
  return stale ? { ...view, notice: undefined } : view;
}

/**
 * The server drops what was still waiting in the call's queue when it ends the call, and says nothing
 * about it. Work the session already took keeps going.
 */
function dropWaiting(view: CallView, at: number): CallView {
  if (!view.turns.some((turn) => turn.state === "queued" && !turn.accepted)) return view;
  return {
    ...view,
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
