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

export type ApprovalStatus = "open" | "sending" | "approved" | "rejected" | "expired";

export interface ApprovalView {
  id: string;
  /** Echoed back on approve so a request that changed is refused. */
  version: number;
  digest: string;
  /** "Permissão solicitada", "Plano pendente", ... */
  title: string;
  /** The request without chat framing. Shown exactly as the session wrote it. */
  text: string;
  kind?: string;
  expiresAt?: number;
  receivedAt: number;
  /** Place of the request in the stream, when known: a spoken "no" only refuses what came before it. */
  requestedSeq?: number;
  status: ApprovalStatus;
  /** Which choice is being sent while `status` is `sending`. */
  sending?: "approve" | "deny";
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

/** Work the session has not finished: running first, then queued, oldest first. */
export function activeTurns(view: CallView): TurnView[] {
  const running = view.turns.filter((turn) => turn.state === "running");
  const queued = view.turns.filter((turn) => turn.state === "queued");
  return [...running, ...queued];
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
