/**
 * The call as the screen needs it. One plain object, rebuilt by `reduce` from two sources: what the
 * app does locally (microphone, WebRTC link, buttons) and the events of the `voice/{call}` stream.
 *
 * Two lanes never merge here: `captions` is the conversation, `turns` is the work the session does.
 */

export type CallPhase =
  /** No call. */
  | "idle"
  /** Opening: microphone, offer, server, media. `step` says which. */
  | "starting"
  | "live"
  /** The media link dropped and the app is putting it back on the same call. */
  | "reconnecting"
  | "ended"
  /** The call never opened. `failure` says why. */
  | "failed";

export type StartStep = "mic" | "offer" | "server" | "media";

/** Media link to the voice. `unstable` is a short drop that may recover by itself. */
export type LinkState = "connecting" | "connected" | "unstable" | "lost";

export type TurnState = "queued" | "running" | "done" | "failed" | "cancelled";

export interface ToolStep {
  /** Raw tool name from the session, such as `Bash` or `mcp__calendar__list_events`. */
  name: string;
  startedAt: number;
  endedAt?: number;
}

/** One piece of work the voice handed to the session. */
export interface TurnView {
  id: string;
  /** What the person asked for, as the session received it. */
  request: string;
  state: TurnState;
  queuedAt: number;
  /**
   * The session took the request. Until then the turn only waits in the call's own queue, and the
   * server drops it if the call ends first.
   */
  accepted?: boolean;
  startedAt?: number;
  endedAt?: number;
  tools: ToolStep[];
  /** The 1-3 sentences the voice was asked to say. */
  spokenText?: string;
  /** The complete written answer. It only exists on screen. */
  fullText?: string;
  /** `VOICE_TURN_TIMEOUT` or `VOICE_TURN_FAILED`. */
  errorCode?: string;
}

/**
 * `sent` is an answer that left this Mac and that nobody confirmed before the call ended: it is not
 * known to have counted, and it is not unanswered either.
 *
 * `gone` is a request the server said was no longer open when the answer got there, and of which
 * the call ended before anything more was heard: it had been answered already, expired or been
 * withdrawn, and this answer did not count.
 */
export type ApprovalStatus = "open" | "sending" | "sent" | "gone" | "approved" | "rejected" | "expired";

export interface ApprovalView {
  id: string;
  /** Echoed back on approve so a request that changed is refused. */
  version: number;
  digest: string;
  /** "Permissão solicitada", "Plano pendente", ... */
  title: string;
  /** The request without chat framing. Shown exactly as the session wrote it. */
  text: string;
  /** The agent that asked on behalf of the session, when the request was delegated. */
  from?: string;
  kind?: string;
  /** The deadline, on this Mac's clock. */
  expiresAt?: number;
  /** The same deadline as the server wrote it, so the countdown follows the clock difference as it is learnt. */
  serverExpiresAt?: number;
  receivedAt: number;
  /** When the server last replaced what this request says or what it checks, on this Mac's clock. */
  changedAt?: number;
  /** Place of the request in the stream, when known: a spoken "no" only refuses what came before it. */
  requestedSeq?: number;
  status: ApprovalStatus;
  /**
   * Which choice is being sent while `status` is `sending`, or was sent when it is `sent` or `gone`.
   * Of a `sent` request with more than one answer out, `answersOut` says which.
   */
  sending?: "approve" | "deny";
  /**
   * An answer to the request as it reads now that left this Mac during the call and that nothing
   * confirmed or refused: the server had not decided, or its reply never came. The request is
   * offered again meanwhile; if the call ends first, that answer is still out. `both` when a yes
   * and a no are out: the server keeps the first that reaches it, and which that was is not known.
   */
  unconfirmed?: "approve" | "deny" | "both";
  /**
   * An answer to the request as it reads now that the server refused during the call because the
   * request was no longer open there. It stays on screen until the stream says what became of it;
   * if the call ends first, it was not left unanswered: it is `gone`.
   */
  closed?: "approve" | "deny";
}

/** One reading of the difference between the two clocks, from an event that arrived at `at`. */
export interface ClockSample {
  at: number;
  skew: number;
  /** Since when every reading has been at least this one. A difference that grew is believed only once it has lasted. */
  since: number;
}

export interface Caption {
  id: number;
  who: "you" | "ravi";
  text: string;
  at: number;
  /** Set when the line started a piece of work. */
  turnId?: string;
}

export interface Usage {
  engineSeconds: number;
  costUsd: number;
}

export interface Limits {
  maxCallMinutes: number;
  maxCallCostUsd: number;
  maxDailyCostUsd: number;
}

/** Something to tell the person. `code` is stable; the UI owns the words. */
export interface Notice {
  code: string;
  detail?: string;
  at: number;
}

export interface CallView {
  phase: CallPhase;
  step?: StartStep;
  session: string;
  callId?: string;
  profileId?: string;
  startedAt?: number;
  endedAt?: number;
  /** Server reason (`ended`, `limit`, `provider_closed`, ...) or a local one (`connection_lost`). */
  endReason?: string;
  /** The person hung up. Every other end is news to them, whatever its reason says. */
  endedByYou?: boolean;
  link: LinkState;
  /** The event stream is connected. When false the lanes may be stale. */
  streamUp: boolean;
  muted: boolean;
  /** Ravi's voice is silenced locally until its current sentence ends. */
  hushed: boolean;
  captions: Caption[];
  turns: TurnView[];
  approvals: ApprovalView[];
  usage: Usage;
  limits?: Limits;
  /** A non-fatal problem during a call. */
  notice?: Notice;
  /** Why the call did not open, or why it broke. */
  failure?: Notice;
  lastSeq: number;
  nextCaptionId: number;
  /**
   * This Mac's clock minus the server's, as close as the events have shown it. Every moment the
   * view keeps is on this Mac's clock, so "how long ago" never compares two machines.
   */
  clockSkew?: number;
  /** The readings of the last half minute that could still be the smallest one. */
  clockSamples?: ClockSample[];
  /** When the stream last brought anything, on this Mac's clock. */
  lastEventAt?: number;
  /**
   * The stream was down when the call ended: what the view says is waiting in the call's queue was
   * old by then, and the session may have taken it since.
   */
  endedBlind?: boolean;
}

export const MAX_CAPTIONS = 60;

export function emptyCall(session = ""): CallView {
  return {
    phase: "idle",
    session,
    link: "connecting",
    streamUp: false,
    muted: false,
    hushed: false,
    captions: [],
    turns: [],
    approvals: [],
    usage: { engineSeconds: 0, costUsd: 0 },
    lastSeq: 0,
    nextCaptionId: 1,
  };
}

// ---------------------------------------------------------------------------
// Selectors
// ---------------------------------------------------------------------------

export function isInCall(view: CallView): boolean {
  return view.phase === "starting" || view.phase === "live" || view.phase === "reconnecting";
}

export function openApprovals(view: CallView): ApprovalView[] {
  return view.approvals.filter((item) => item.status === "open" || item.status === "sending");
}

/**
 * The answers to a request that left this Mac with no word back: the one on its way, or that was
 * when the call ended, and any that went before it.
 */
export function answersOut(item: ApprovalView): "approve" | "deny" | "both" | undefined {
  const { sending, unconfirmed } = item;
  if (!sending || !unconfirmed) return sending ?? unconfirmed;
  return sending === unconfirmed ? sending : "both";
}

/**
 * What the person was shown. A request whose text, version or digest the server replaced is, to
 * whoever is about to answer it, another request: it is announced, read and guarded again.
 */
export function approvalKey(item: ApprovalView): string {
  return `${item.id}:${item.version}:${item.digest}:${item.changedAt ?? 0}`;
}

/** The order requests are answered in: the one that waited longest first. */
export function olderFirst(a: ApprovalView, b: ApprovalView): number {
  if (a.receivedAt !== b.receivedAt) return a.receivedAt - b.receivedAt;
  // Several can arrive in one snapshot, at the same instant: the stream's own order decides, then the deadline.
  if (a.requestedSeq !== undefined && b.requestedSeq !== undefined && a.requestedSeq !== b.requestedSeq) {
    return a.requestedSeq - b.requestedSeq;
  }
  if (a.expiresAt !== undefined && b.expiresAt !== undefined) return a.expiresAt - b.expiresAt;
  return 0;
}

/** Work the session has not finished: running first, then queued, oldest first. */
export function activeTurns(view: CallView): TurnView[] {
  const running = view.turns.filter((turn) => turn.state === "running");
  const queued = view.turns.filter((turn) => turn.state === "queued");
  return [...running, ...queued];
}

/**
 * Work the session is known to have: running, or queued after the session took it. What only waited
 * in the call's own queue is not in it; whether that reached the session depends on how the call ended.
 */
export function takenTurns(view: CallView): TurnView[] {
  return activeTurns(view).filter((turn) => turn.state === "running" || turn.accepted === true);
}

/** The turn "Cancelar" acts on. */
export function currentTurn(view: CallView): TurnView | undefined {
  return activeTurns(view)[0];
}

/** The most recent finished turn that has something to read. */
export function latestResult(view: CallView): TurnView | undefined {
  for (let i = view.turns.length - 1; i >= 0; i--) {
    const turn = view.turns[i]!;
    if (turn.state === "done" && (turn.fullText || turn.spokenText)) return turn;
  }
  return undefined;
}

export function runningTool(turn: TurnView): ToolStep | undefined {
  for (let i = turn.tools.length - 1; i >= 0; i--) {
    const step = turn.tools[i]!;
    if (step.endedAt === undefined) return step;
  }
  return undefined;
}
