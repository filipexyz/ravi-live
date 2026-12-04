import { describe, expect, it } from "vitest";
import { type CallView, emptyCall, type TurnView } from "../../src/core/view.js";
import {
  factsOf,
  lastNewsAt,
  SAMPLE_MS,
  sessionClock,
  Timeline,
  WINDOW_MS,
  xOf,
} from "../../src/renderer/panel/timeline.js";

const T0 = 1_800_000_000_000;

function live(patch: Partial<CallView> = {}): CallView {
  return {
    ...emptyCall("main"),
    phase: "live",
    callId: "call_1",
    startedAt: T0,
    link: "connected",
    streamUp: true,
    ...patch,
  };
}

function turn(id: string, state: TurnView["state"], patch: Partial<TurnView> = {}): TurnView {
  return { id, request: "o que eu tenho na quinta?", state, queuedAt: T0, tools: [], ...patch };
}

/** Feeds one frame every 50 ms from `from` to `to`, both in ms after T0. */
function run(
  timeline: Timeline,
  from: number,
  to: number,
  view: CallView,
  levels: (at: number) => { you: number; ravi: number } = () => ({ you: 0.02, ravi: 0 }),
): void {
  for (let at = from; at <= to; at += SAMPLE_MS) timeline.frame(T0 + at, levels(at), view);
}

describe("factsOf", () => {
  it("calls the link down while reconnecting or lost, and the session stale without its stream", () => {
    expect(factsOf(live()).linkDown).toBe(false);
    expect(factsOf(live({ phase: "reconnecting" })).linkDown).toBe(true);
    expect(factsOf(live({ link: "lost" })).linkDown).toBe(true);
    expect(factsOf(live({ link: "unstable" })).linkDown).toBe(false);
    expect(factsOf(live({ streamUp: false }))).toMatchObject({ stale: true, quiet: true, linkDown: false });
  });

  it("puts a request for permission before running, and running before queued", () => {
    const queued = turn("t2", "queued");
    const running = turn("t1", "running");
    expect(factsOf(live()).work).toBe("none");
    expect(factsOf(live({ turns: [queued] })).work).toBe("queued");
    expect(factsOf(live({ turns: [queued, running] })).work).toBe("running");
    const asked = live({
      turns: [running],
      approvals: [{ id: "a1", version: 1, digest: "d", title: "", text: "rm -rf", receivedAt: T0, status: "open" }],
    });
    expect(factsOf(asked).work).toBe("waiting");
    expect(factsOf(live({ turns: [turn("t1", "done")] })).work).toBe("none");
  });
});

describe("Timeline", () => {
  it("samples twenty times a second, however often it is fed", () => {
    const timeline = new Timeline();
    const view = live();
    // 60 frames a second for one second.
    for (let at = 0; at <= 1000; at += 1000 / 60) timeline.frame(T0 + at, { you: 0.1, ravi: 0 }, view);
    const samples = timeline.samples(T0 + 1000);
    expect(samples.length).toBeGreaterThanOrEqual(20);
    expect(samples.length).toBeLessThanOrEqual(21);
    for (let index = 1; index < samples.length; index++) {
      expect(samples[index]!.t - samples[index - 1]!.t).toBe(SAMPLE_MS);
    }
  });

  it("keeps the loudest moment between two samples", () => {
    const timeline = new Timeline();
    const view = live();
    timeline.frame(T0, { you: 0, ravi: 0 }, view);
    timeline.frame(T0 + 10, { you: 0.9, ravi: 0 }, view);
    timeline.frame(T0 + 20, { you: 0.1, ravi: 0.4 }, view);
    timeline.frame(T0 + 50, { you: 0, ravi: 0 }, view);
    const last = timeline.samples(T0 + 50).at(-1)!;
    expect(last.you).toBe(0.9);
    expect(last.ravi).toBe(0.4);
    timeline.frame(T0 + 100, { you: 0.2, ravi: 0 }, view);
    expect(timeline.samples(T0 + 100).at(-1)!.you).toBe(0.2);
  });

  it("only shows the last thirty seconds", () => {
    const timeline = new Timeline();
    run(timeline, 0, 45_000, live());
    const samples = timeline.samples(T0 + 45_000);
    expect(samples.length).toBe(WINDOW_MS / SAMPLE_MS);
    expect(samples[0]!.t).toBeGreaterThan(T0 + 15_000);
    expect(samples.at(-1)!.t).toBe(T0 + 45_000);
    // The ring wrapped: still oldest first.
    for (let index = 1; index < samples.length; index++) {
      expect(samples[index]!.t).toBeGreaterThan(samples[index - 1]!.t);
    }
  });

  it("leaves a hole where nobody was looking, instead of guessing", () => {
    const timeline = new Timeline();
    run(timeline, 0, 2000, live());
    // The panel was hidden for five seconds.
    run(timeline, 7000, 8000, live());
    const samples = timeline.samples(T0 + 8000);
    expect(samples.some((sample) => sample.t > T0 + 2100 && sample.t < T0 + 6900)).toBe(false);
    expect(timeline.spans(T0 + 8000, () => true)).toHaveLength(2);
  });

  it("takes no samples outside a call", () => {
    const timeline = new Timeline();
    timeline.frame(T0, { you: 0.5, ravi: 0 }, { ...emptyCall("main"), phase: "starting", startedAt: T0 });
    timeline.frame(T0 + 50, { you: 0.5, ravi: 0 }, { ...live(), phase: "ended" });
    expect(timeline.samples(T0 + 100)).toHaveLength(0);
  });

  it("remembers since when each fact holds, even with no frame in between", () => {
    const timeline = new Timeline();
    timeline.note(T0, live());
    timeline.note(T0 + 4000, live({ muted: true }));
    timeline.note(T0 + 9000, live({ muted: true, hushed: true }));
    expect(timeline.since("muted")).toBe(T0 + 4000);
    expect(timeline.since("hushed")).toBe(T0 + 9000);
    timeline.note(T0 + 12_000, live({ muted: true, phase: "reconnecting" }));
    expect(timeline.since("linkDown")).toBe(T0 + 12_000);
    expect(timeline.since("phase")).toBe(T0 + 12_000);
    // Still muted: the moment it began does not move.
    expect(timeline.since("muted")).toBe(T0 + 4000);
  });

  it("marks muted, hushed and link-down stretches on the samples", () => {
    const timeline = new Timeline();
    run(timeline, 0, 1000, live());
    run(timeline, 1050, 2000, live({ muted: true }));
    run(timeline, 2050, 3000, live({ phase: "reconnecting" }));
    const now = T0 + 3000;
    const muted = timeline.spans(now, (sample) => sample.muted);
    expect(muted).toHaveLength(1);
    expect(muted[0]!.from).toBe(T0 + 1000);
    expect(muted[0]!.to).toBe(T0 + 2000);
    const down = timeline.spans(now, (sample) => sample.linkDown);
    expect(down).toEqual([{ from: T0 + 2000, to: T0 + 3000 }]);
  });

  it("cuts bars on absolute time, so a bar keeps its height as it moves left", () => {
    const timeline = new Timeline();
    const loudUntil = 2000;
    run(timeline, 0, 4000, live(), (at) => ({ you: at <= loudUntil ? 0.8 : 0.05, ravi: 0 }));
    const early = timeline.bars(T0 + 4000, "you", 500);
    run(timeline, 4050, 6000, live());
    const later = timeline.bars(T0 + 6000, "you", 500);
    for (const bar of early.slice(0, -1)) {
      expect(later.find((other) => other.t === bar.t)?.level).toBe(bar.level);
    }
    expect(early.find((bar) => bar.t === T0 + 1000)!.level).toBe(0.8);
    expect(early.find((bar) => bar.t === T0 + 3000)!.level).toBe(0.05);
  });

  it("draws the session's work as one block per kind, hollow while the stream is down", () => {
    const timeline = new Timeline();
    const queued = live({ turns: [turn("t1", "queued")] });
    const running = live({ turns: [turn("t1", "running")] });
    const stale = live({ turns: [turn("t1", "running")], streamUp: false });
    run(timeline, 0, 1000, live());
    run(timeline, 1050, 2000, queued);
    run(timeline, 2050, 4000, running);
    run(timeline, 4050, 5000, stale);
    const spans = timeline.workSpans(T0 + 5000);
    expect(spans.map((span) => [span.kind, span.stale])).toEqual([
      ["queued", false],
      ["running", false],
      ["running", true],
    ]);
    expect(spans[1]).toMatchObject({ from: T0 + 2000, to: T0 + 4000 });
  });

  it("marks the moment a piece of work ends, once, and how", () => {
    const timeline = new Timeline();
    run(timeline, 0, 1000, live({ turns: [turn("t1", "running"), turn("t2", "running"), turn("t3", "queued")] }));
    const after = live({
      turns: [
        turn("t1", "done", { endedAt: T0 + 900 }),
        turn("t2", "failed"),
        turn("t3", "cancelled", { endedAt: T0 + 1020 }),
      ],
    });
    run(timeline, 1050, 2000, after);
    expect(timeline.marks(T0 + 2000)).toEqual([
      { t: T0 + 900, kind: "done", turnId: "t1" },
      // No time from the server: the moment the panel learned of it.
      { t: T0 + 1050, kind: "failed", turnId: "t2" },
      { t: T0 + 1020, kind: "cancelled", turnId: "t3" },
    ]);
    // Out of the window, a mark is gone.
    expect(timeline.marks(T0 + 1030 + WINDOW_MS)).toHaveLength(1);
  });

  it("remembers when it learned that a piece of work ended, whoever was drawing", () => {
    const timeline = new Timeline();
    run(timeline, 0, 1000, live({ turns: [turn("t1", "running")] }));
    expect(timeline.endSeen("t1")).toBeUndefined();
    // No frame in between (the panel was folded): the view alone is enough.
    timeline.note(T0 + 4000, live({ turns: [turn("t1", "failed", { endedAt: T0 + 1500 })] }));
    expect(timeline.endSeen("t1")).toBe(T0 + 4000);
    // Seeing it again does not start the count again.
    timeline.note(T0 + 9000, live({ turns: [turn("t1", "failed", { endedAt: T0 + 1500 })] }));
    expect(timeline.endSeen("t1")).toBe(T0 + 4000);
    timeline.note(T0 + 20_000, { ...emptyCall("main"), phase: "starting", startedAt: T0 + 20_000 });
    expect(timeline.endSeen("t1")).toBeUndefined();
  });

  it("starts clean with each call", () => {
    const timeline = new Timeline();
    run(timeline, 0, 3000, live({ turns: [turn("t1", "running")] }));
    timeline.note(T0 + 3100, live({ phase: "ended", turns: [turn("t1", "done")] }));
    expect(timeline.samples(T0 + 3100).length).toBeGreaterThan(0);
    // The strips of the call that ended stay until the next one opens.
    timeline.note(T0 + 9000, { ...emptyCall("main"), phase: "starting", startedAt: T0 + 9000 });
    expect(timeline.samples(T0 + 9000)).toHaveLength(0);
    expect(timeline.marks(T0 + 9000)).toHaveLength(0);
    expect(timeline.since("phase")).toBe(T0 + 9000);
  });
});

describe("xOf", () => {
  it("puts now at the right edge and thirty seconds ago at the left", () => {
    expect(xOf(T0, T0, 200)).toBe(200);
    expect(xOf(T0 - WINDOW_MS, T0, 200)).toBe(0);
    expect(xOf(T0 - WINDOW_MS / 2, T0, 200)).toBe(100);
  });
});

describe("news from the session", () => {
  it("keeps the session's clocks running while only the audio link is down", () => {
    // Wi-Fi dropped the voice; the event stream, by another road, is fine and brought a step 7 s ago.
    const view = live({ phase: "reconnecting", link: "lost", lastEventAt: T0 + 12_000 });
    const timeline = new Timeline();
    timeline.note(T0, live());
    timeline.note(T0 + 5000, live({ phase: "reconnecting", link: "lost" }));
    expect(factsOf(view)).toMatchObject({ linkDown: true, stale: false });
    expect(sessionClock(view, T0 + 19_000, timeline.since("stale"))).toBe(T0 + 19_000);
    // And the last signal is the last event, not the moment the audio went.
    expect(lastNewsAt(view, timeline.since("stale"))).toBe(T0 + 12_000);
  });

  it("stops them where the stream stopped, and dates the last signal from there", () => {
    const timeline = new Timeline();
    timeline.note(T0, live({ lastEventAt: T0 }));
    const down = live({ streamUp: false, lastEventAt: T0 + 4000 });
    timeline.note(T0 + 10_000, down);
    expect(sessionClock(down, T0 + 30_000, timeline.since("stale"))).toBe(T0 + 10_000);
    expect(lastNewsAt(down, timeline.since("stale"))).toBe(T0 + 10_000);
    // Never ahead of the clock that reads it.
    expect(sessionClock(down, T0 + 9000, timeline.since("stale"))).toBe(T0 + 9000);
  });

  it("dates the last signal from what arrived last when two causes overlap", () => {
    const timeline = new Timeline();
    timeline.note(T0, live());
    // Stream down at 0:10, audio down at 0:50, stream back at 0:55.
    timeline.note(T0 + 10_000, live({ streamUp: false }));
    timeline.note(T0 + 50_000, live({ streamUp: false, phase: "reconnecting", link: "lost" }));
    const back = live({ phase: "reconnecting", link: "lost", lastEventAt: T0 + 55_000 });
    timeline.note(T0 + 55_000, back);
    expect(factsOf(back)).toMatchObject({ quiet: true, stale: false });
    expect(lastNewsAt(back, timeline.since("stale"))).toBe(T0 + 55_000);
    expect(sessionClock(back, T0 + 58_000, timeline.since("stale"))).toBe(T0 + 58_000);
  });
});

describe("when this Mac's clock is set back", () => {
  it("starts the strips again from the new time, instead of standing empty until the old one comes round", () => {
    const timeline = new Timeline();
    run(timeline, 0, 10_000, live(), () => ({ you: 0.5, ravi: 0 }));
    expect(timeline.samples(T0 + 10_000).length).toBeGreaterThan(150);
    // A minute back: every sample on the strip is now dated in the future.
    run(timeline, -60_000, -50_000, live(), () => ({ you: 0.5, ravi: 0 }));
    const samples = timeline.samples(T0 - 50_000);
    expect(samples.length).toBeGreaterThan(150);
    expect(samples.every((sample) => sample.t <= T0 - 50_000)).toBe(true);
    // Nothing from the time that no longer exists is left to come back later.
    expect(timeline.samples(T0 + 10_000).every((sample) => sample.t <= T0 - 50_000)).toBe(true);
  });
});
