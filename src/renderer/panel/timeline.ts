import { type CallView, openApprovals, type TurnState } from "../../core/view.js";

/**
 * The last half minute of the call, as the three strips draw it: who was loud, when the
 * microphone was muted or the link was down, and what the session was doing. Pure data: the
 * panel feeds it once per frame and the canvases read it.
 */

/** One sample every 50 ms: 20 per second. */
export const SAMPLE_MS = 50;
/** What the strips show. */
export const WINDOW_MS = 30_000;
/** A pause this long between frames means nobody was looking: the strip shows a hole, not a guess. */
const GAP_MS = 1000;
const CAPACITY = WINDOW_MS / SAMPLE_MS + 40;

export type WorkKind = "none" | "queued" | "running" | "waiting";
export type MarkKind = "done" | "failed" | "cancelled";

/** What the call says about itself, apart from the two levels. */
export interface Facts {
  muted: boolean;
  hushed: boolean;
  /** The audio link is being put back: nothing is heard either way. */
  linkDown: boolean;
  /** The event stream is down: what is shown about the session is the last known, not live. */
  stale: boolean;
  /** Either of the two: news from the session cannot be trusted to be fresh. */
  quiet: boolean;
  work: WorkKind;
  phase: CallView["phase"];
  step: string;
}

export interface Sample {
  t: number;
  you: number;
  ravi: number;
  muted: boolean;
  hushed: boolean;
  linkDown: boolean;
  stale: boolean;
  work: WorkKind;
}

/** The moment a piece of work ended, and how. */
export interface Mark {
  t: number;
  kind: MarkKind;
  turnId: string;
}

export interface Bar {
  /** When the bar's slice of time starts. */
  t: number;
  /** The loudest moment in the slice, 0 to 1. */
  level: number;
  muted: boolean;
  hushed: boolean;
  linkDown: boolean;
}

export interface Span {
  from: number;
  to: number;
}

export interface WorkSpan extends Span {
  kind: Exclude<WorkKind, "none">;
  stale: boolean;
}

export function factsOf(view: CallView): Facts {
  const linkDown = view.phase === "reconnecting" || (view.phase === "live" && view.link === "lost");
  const stale = !view.streamUp;
  let work: WorkKind = "none";
  if (openApprovals(view).length > 0) work = "waiting";
  else if (view.turns.some((turn) => turn.state === "running")) work = "running";
  else if (view.turns.some((turn) => turn.state === "queued")) work = "queued";
  return {
    muted: view.muted,
    hushed: view.hushed,
    linkDown,
    stale,
    quiet: linkDown || stale,
    work,
    phase: view.phase,
    step: view.step ?? "",
  };
}

/**
 * When the session was last heard from. While the stream is down that is the moment it went: until
 * then, silence meant nothing had changed. While it is up, it is the last thing it brought. The
 * audio link has no part in this: the session's events come by another road.
 */
export function lastNewsAt(view: CallView, staleSince: number | undefined): number | undefined {
  if (!view.streamUp && staleSince !== undefined) return Math.max(staleSince, view.lastEventAt ?? 0);
  return view.lastEventAt;
}

/**
 * The moment the session's clocks read: now, or where the news stopped. Nothing about the session
 * ticks past the last thing known of it.
 */
export function sessionClock(view: CallView, now: number, staleSince: number | undefined): number {
  if (view.streamUp) return now;
  return Math.min(now, lastNewsAt(view, staleSince) ?? now);
}

const ENDED: ReadonlySet<TurnState> = new Set(["done", "failed", "cancelled"]);

export class Timeline {
  private readonly ring: Sample[] = [];
  /** Where the next sample goes once the ring is full. */
  private head = 0;
  private marked: Mark[] = [];
  private readonly seen = new Map<string, TurnState>();
  /** When this panel learned that a piece of work had ended. */
  private readonly endings = new Map<string, number>();
  private facts: Facts | null = null;
  private readonly changed = new Map<keyof Facts, number>();
  private lastSample: number | undefined;
  private peakYou = 0;
  private peakRavi = 0;
  private callKey = "";

  /**
   * The call changed, or may have. Keeps when each fact last changed, so "muted for 0:18" is
   * right even when no frame was drawn in between (the panel was hidden).
   */
  note(now: number, view: CallView): void {
    const key = view.phase === "idle" ? "" : `${view.session}:${view.callId ?? ""}:${view.startedAt ?? ""}`;
    if (view.phase === "starting" || view.phase === "idle" || (this.callKey && key !== this.callKey)) this.clear();
    this.callKey = key;
    const facts = factsOf(view);
    const before = this.facts;
    for (const name of Object.keys(facts) as Array<keyof Facts>) {
      if (!before || before[name] !== facts[name]) this.changed.set(name, now);
    }
    this.facts = facts;
    for (const turn of view.turns) {
      const was = this.seen.get(turn.id);
      if (was === turn.state) continue;
      this.seen.set(turn.id, turn.state);
      if (ENDED.has(turn.state) && !(was && ENDED.has(was))) {
        this.marked.push({ t: turn.endedAt ?? now, kind: turn.state as MarkKind, turnId: turn.id });
        this.endings.set(turn.id, now);
      }
    }
  }

  /** One frame: the two levels just read, and the call as it is. */
  frame(now: number, levels: { you: number; ravi: number }, view: CallView): void {
    this.note(now, view);
    const facts = this.facts!;
    if (facts.phase !== "live" && facts.phase !== "reconnecting") return;
    this.peakYou = Math.max(this.peakYou, levels.you);
    this.peakRavi = Math.max(this.peakRavi, levels.ravi);
    // This Mac's clock was set back: what was sampled is dated in a future that will not come as
    // it was. The strips start again from here.
    if (this.lastSample !== undefined && now < this.lastSample - SAMPLE_MS) this.restart(now);
    if (this.lastSample === undefined || now - this.lastSample > GAP_MS) this.lastSample = now - SAMPLE_MS;
    let pushed = false;
    while (now - this.lastSample >= SAMPLE_MS) {
      this.lastSample += SAMPLE_MS;
      this.push({
        t: this.lastSample,
        you: this.peakYou,
        ravi: this.peakRavi,
        muted: facts.muted,
        hushed: facts.hushed,
        linkDown: facts.linkDown,
        stale: facts.stale,
        work: facts.work,
      });
      pushed = true;
    }
    if (pushed) {
      this.peakYou = 0;
      this.peakRavi = 0;
    }
  }

  /** Since when the fact has had the value it has now. */
  since(name: keyof Facts): number | undefined {
    return this.changed.get(name);
  }

  /**
   * When the panel learned that this piece of work had ended. Not when it ended: news that came
   * late (the stream was down, the panel was folded) still gets its time on screen.
   */
  endSeen(turnId: string): number | undefined {
    return this.endings.get(turnId);
  }

  /** The samples inside the window, oldest first. */
  samples(now: number): Sample[] {
    const from = now - WINDOW_MS;
    const ordered =
      this.ring.length < CAPACITY ? this.ring : [...this.ring.slice(this.head), ...this.ring.slice(0, this.head)];
    return ordered.filter((sample) => sample.t > from && sample.t <= now);
  }

  marks(now: number): Mark[] {
    const from = now - WINDOW_MS;
    this.marked = this.marked.filter((mark) => mark.t > from);
    return this.marked.filter((mark) => mark.t <= now);
  }

  /**
   * One lane as bars. Slices are cut on absolute time, so a bar keeps its height as it travels
   * left: only the newest one grows.
   */
  bars(now: number, lane: "you" | "ravi", sliceMs: number): Bar[] {
    const bars: Bar[] = [];
    let current: Bar | undefined;
    for (const sample of this.samples(now)) {
      const start = Math.floor(sample.t / sliceMs) * sliceMs;
      if (!current || current.t !== start) {
        current = { t: start, level: 0, muted: false, hushed: false, linkDown: false };
        bars.push(current);
      }
      current.level = Math.max(current.level, sample[lane]);
      current.muted ||= sample.muted;
      current.hushed ||= sample.hushed;
      current.linkDown ||= sample.linkDown;
    }
    return bars;
  }

  /** Every stretch of time in which `test` held without a break. */
  spans(now: number, test: (sample: Sample) => boolean): Span[] {
    const spans: Span[] = [];
    let open: Span | undefined;
    for (const sample of this.samples(now)) {
      const follows = open !== undefined && sample.t - open.to <= SAMPLE_MS * 2;
      if (test(sample)) {
        if (open && follows) open.to = sample.t;
        else {
          open = { from: sample.t - SAMPLE_MS, to: sample.t };
          spans.push(open);
        }
      } else open = undefined;
    }
    return spans;
  }

  /** The session's lane: one block per stretch of the same kind of work. */
  workSpans(now: number): WorkSpan[] {
    const spans: WorkSpan[] = [];
    let open: WorkSpan | undefined;
    for (const sample of this.samples(now)) {
      if (sample.work === "none") {
        open = undefined;
        continue;
      }
      const follows = open !== undefined && sample.t - open.to <= SAMPLE_MS * 2;
      if (open && follows && open.kind === sample.work && open.stale === sample.stale) open.to = sample.t;
      else {
        open = { from: sample.t - SAMPLE_MS, to: sample.t, kind: sample.work, stale: sample.stale };
        spans.push(open);
      }
    }
    return spans;
  }

  private push(sample: Sample): void {
    if (this.ring.length < CAPACITY) this.ring.push(sample);
    else {
      this.ring[this.head] = sample;
      this.head = (this.head + 1) % CAPACITY;
    }
  }

  /** Drops the samples and marks dated after `now`. What the call says about itself stays. */
  private restart(now: number): void {
    const kept = this.samples(now);
    this.ring.length = 0;
    this.head = 0;
    for (const sample of kept) this.push(sample);
    this.marked = this.marked.filter((mark) => mark.t <= now);
    this.lastSample = undefined;
    this.peakYou = 0;
    this.peakRavi = 0;
    for (const [name, at] of this.changed) if (at > now) this.changed.set(name, now);
    for (const [id, at] of this.endings) if (at > now) this.endings.set(id, now);
  }

  private clear(): void {
    this.ring.length = 0;
    this.head = 0;
    this.marked = [];
    this.seen.clear();
    this.endings.clear();
    this.lastSample = undefined;
    this.peakYou = 0;
    this.peakRavi = 0;
  }
}

/** Where a moment sits on a strip `width` wide, with "now" at its right edge. */
export function xOf(t: number, now: number, width: number): number {
  return width - ((now - t) * width) / WINDOW_MS;
}
