import { type Span, type Timeline, WINDOW_MS, xOf } from "./timeline.js";

/**
 * The strips, painted. Three lanes on one time axis: the last thirty seconds, now at the right
 * edge. Shape tells the lanes apart, not colour: the person is solid bars, Ravi is hollow bars,
 * the session is blocks. Colours come from the tokens.
 */

export type Lane = "you" | "ravi" | "work" | "all";

export interface Paint {
  ink: string;
  ink2: string;
  ink3: string;
  hair: string;
  hairStrong: string;
  stop: string;
  work: string;
  mark: string;
}

export function readPaint(element: Element): Paint {
  const style = getComputedStyle(element);
  const token = (name: string) => style.getPropertyValue(name).trim() || "#888";
  return {
    ink: token("--ink"),
    ink2: token("--ink-2"),
    ink3: token("--ink-3"),
    hair: token("--hair"),
    hairStrong: token("--hair-strong"),
    stop: token("--stop"),
    work: token("--work"),
    mark: token("--mark"),
  };
}

/** One bar every 4 px: 3 of bar, 1 of air. Wide enough to read from across the desk. */
const PITCH = 4;
const BAR = 3;

interface Area {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function paintLane(
  ctx: CanvasRenderingContext2D,
  lane: Lane,
  timeline: Timeline,
  now: number,
  width: number,
  height: number,
  paint: Paint,
): void {
  ctx.clearRect(0, 0, width, height);
  if (lane === "all") {
    folded(ctx, timeline, now, width, height, paint);
    return;
  }
  const area = { x: 0, y: 0, w: width, h: height };
  if (lane === "you") you(ctx, timeline, now, area, paint);
  else if (lane === "ravi") ravi(ctx, timeline, now, area, paint);
  else work(ctx, timeline, now, area, paint);
}

/** Below this the microphone hears the room, not a voice. */
const ROOM = 0.16;
/** Folded: the work is a line this thick under the voices, with this much air above it. */
const UNDER = 2;
const UNDER_GAP = 1;

/**
 * Folded: both voices on one axis, the work as a line under it. Three stacked lanes of 4 px
 * each said nothing; here silence is a plain line, the person is solid bars, Ravi is hollow
 * bars, and only a lost link is dashed.
 */
function folded(
  ctx: CanvasRenderingContext2D,
  timeline: Timeline,
  now: number,
  width: number,
  height: number,
  paint: Paint,
): void {
  const axis = { x: 0, y: 0, w: width, h: height - UNDER - UNDER_GAP };
  const base = axis.h - 1;
  const span = (stretch: Span): [number, number] => [
    Math.max(0, snap(xOf(stretch.from, now, width))),
    Math.min(width, snap(xOf(stretch.to, now, width))),
  ];

  ctx.fillStyle = paint.hair;
  ctx.fillRect(0, base, width, 1);
  ctx.fillStyle = paint.ink2;
  for (const stretch of timeline.spans(now, (sample) => !sample.linkDown)) {
    const [from, to] = span(stretch);
    ctx.fillRect(from, base, to - from, 1);
  }
  for (const stretch of timeline.spans(now, (sample) => sample.linkDown)) {
    const [from, to] = span(stretch);
    ctx.clearRect(from, base, to - from, 1);
    for (let x = from; x < to; x += 8) ctx.fillRect(x, base, Math.min(4, to - x), 1);
  }
  for (const stretch of timeline.spans(now, (sample) => sample.hushed)) hatch(ctx, stretch, now, axis, paint.ink2);
  for (const stretch of timeline.spans(now, (sample) => sample.muted)) hatch(ctx, stretch, now, axis, paint.stop);

  const slice = sliceOf(width);
  const rise = (level: number) => Math.min(base, Math.max(4, Math.round(level * 1.25 * base)));
  ctx.strokeStyle = paint.ink;
  ctx.lineWidth = 1;
  for (const bar of timeline.bars(now, "ravi", slice)) {
    if (bar.linkDown || bar.hushed || bar.level < ROOM) continue;
    const tall = rise(bar.level);
    ctx.strokeRect(snap(xOf(bar.t, now, width)) + 0.5, base - tall + 0.5, BAR - 1, tall);
  }
  for (const bar of timeline.bars(now, "you", slice)) {
    if (bar.linkDown || bar.level < ROOM) continue;
    const tall = rise(bar.level);
    ctx.fillStyle = bar.muted ? paint.stop : paint.ink;
    ctx.fillRect(snap(xOf(bar.t, now, width)), base - tall, BAR, tall + 1);
  }

  const y = height - UNDER;
  for (const stretch of timeline.workSpans(now)) {
    const [from, to] = span(stretch);
    if (to - from < 1) continue;
    ctx.fillStyle = stretch.kind === "running" ? paint.work : stretch.kind === "waiting" ? paint.mark : paint.ink2;
    // Not live: queued work is dotted, last-known work is dashed.
    const [on, off] = stretch.kind === "queued" ? [2, 2] : stretch.stale ? [6, 3] : [to - from, 0];
    for (let x = from; x < to; x += on + off) ctx.fillRect(x, y, Math.min(on, to - x), UNDER);
  }
}

function you(ctx: CanvasRenderingContext2D, timeline: Timeline, now: number, area: Area, paint: Paint): void {
  const base = area.y + area.h - 1;
  baseline(ctx, timeline, now, area, paint);
  for (const span of timeline.spans(now, (sample) => sample.muted)) hatch(ctx, span, now, area, paint.stop);
  for (const bar of timeline.bars(now, "you", sliceOf(area.w))) {
    if (bar.linkDown) continue;
    const x = snap(xOf(bar.t, now, area.w));
    const rise = Math.max(1, Math.round(bar.level * (area.h - 2)));
    ctx.fillStyle = bar.muted ? paint.stop : paint.ink;
    ctx.fillRect(x, base - rise, BAR, rise + 1);
  }
}

function ravi(ctx: CanvasRenderingContext2D, timeline: Timeline, now: number, area: Area, paint: Paint): void {
  const base = area.y + area.h - 1;
  baseline(ctx, timeline, now, area, paint);
  for (const span of timeline.spans(now, (sample) => sample.hushed)) hatch(ctx, span, now, area, paint.ink2);
  ctx.strokeStyle = paint.ink;
  ctx.fillStyle = paint.ink;
  ctx.lineWidth = 1;
  for (const bar of timeline.bars(now, "ravi", sliceOf(area.w))) {
    // Ravi has no room tone: silence is the bare baseline.
    if (bar.linkDown || bar.hushed || bar.level < 0.03) continue;
    const x = snap(xOf(bar.t, now, area.w));
    const rise = Math.max(2, Math.round(bar.level * (area.h - 2)));
    if (rise < 4) ctx.fillRect(x, base - rise, BAR, rise + 1);
    else ctx.strokeRect(x + 0.5, base - rise + 0.5, BAR - 1, rise);
  }
}

function work(ctx: CanvasRenderingContext2D, timeline: Timeline, now: number, area: Area, paint: Paint): void {
  const inset = 4;
  const top = area.y + inset;
  const tall = area.h - inset * 2;
  ctx.fillStyle = paint.hair;
  ctx.fillRect(area.x, snap(area.y + area.h / 2), area.w, 1);
  ctx.lineWidth = 1;
  for (const span of timeline.workSpans(now)) {
    const from = Math.max(0, snap(xOf(span.from, now, area.w)));
    const to = Math.min(area.w, snap(xOf(span.to, now, area.w)));
    const wide = to - from;
    if (wide < 1) continue;
    const colour = span.kind === "running" ? paint.work : span.kind === "waiting" ? paint.mark : paint.ink2;
    ctx.clearRect(from, top, wide, tall);
    if (span.kind === "queued" || span.stale) {
      // Not live: queued work is a dotted outline, last-known work a hollow one.
      ctx.strokeStyle = colour === paint.mark ? paint.ink : colour;
      ctx.setLineDash(span.kind === "queued" ? [2, 2] : []);
      if (wide > 2 && tall > 2) ctx.strokeRect(from + 0.5, top + 0.5, wide - 1, tall - 1);
      else ctx.fillRect(from, top, wide, tall);
      ctx.setLineDash([]);
    } else {
      ctx.fillStyle = colour;
      ctx.fillRect(from, top, wide, tall);
      if (span.kind === "waiting") {
        // Yellow alone fades on a light panel: an ink edge keeps the block a block.
        ctx.strokeStyle = paint.ink;
        ctx.strokeRect(from + 0.5, top + 0.5, Math.max(1, wide - 1), tall - 1);
      }
    }
  }
  const middle = area.y + area.h / 2;
  for (const mark of timeline.marks(now)) {
    const x = snap(xOf(mark.t, now, area.w));
    if (x < -6) continue;
    // Marks sit just after the block they close, clear of it. One that falls on "now" is drawn
    // whole, inside the strip: the end of the work must show the moment it is known.
    const cx = Math.min(area.w - 7, x + 6);
    ctx.clearRect(cx - 6, area.y, 12, area.h);
    ctx.lineWidth = 1.5;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    if (mark.kind === "done") {
      ctx.strokeStyle = paint.ink;
      ctx.moveTo(cx - 4, middle);
      ctx.lineTo(cx - 1, middle + 3);
      ctx.lineTo(cx + 4, middle - 3.5);
    } else if (mark.kind === "failed") {
      ctx.strokeStyle = paint.stop;
      ctx.moveTo(cx - 3.5, middle - 3.5);
      ctx.lineTo(cx + 3.5, middle + 3.5);
      ctx.moveTo(cx + 3.5, middle - 3.5);
      ctx.lineTo(cx - 3.5, middle + 3.5);
    } else {
      ctx.strokeStyle = paint.ink2;
      ctx.arc(cx, middle, 3.25, 0, Math.PI * 2);
    }
    ctx.stroke();
    ctx.lineCap = "butt";
  }
}

/** The floor of a level lane: faint where nothing was seen, firm where it was, dashed with no signal. */
function baseline(ctx: CanvasRenderingContext2D, timeline: Timeline, now: number, area: Area, paint: Paint): void {
  const y = area.y + area.h - 1;
  ctx.fillStyle = paint.hair;
  ctx.fillRect(area.x, y, area.w, 1);
  ctx.fillStyle = paint.hairStrong;
  for (const span of timeline.spans(now, (sample) => !sample.linkDown)) {
    const from = Math.max(0, snap(xOf(span.from, now, area.w)));
    ctx.fillRect(from, y, Math.min(area.w, snap(xOf(span.to, now, area.w))) - from, 1);
  }
  ctx.fillStyle = paint.ink2;
  for (const span of timeline.spans(now, (sample) => sample.linkDown)) {
    const from = Math.max(0, snap(xOf(span.from, now, area.w)));
    const to = Math.min(area.w, snap(xOf(span.to, now, area.w)));
    ctx.clearRect(from, y, to - from, 1);
    for (let x = from; x < to; x += 6) ctx.fillRect(x, y, Math.min(3, to - x), 1);
  }
}

/** Diagonal lines over a stretch of time: "off" for as long as it lasted. */
function hatch(ctx: CanvasRenderingContext2D, span: Span, now: number, area: Area, colour: string): void {
  const from = Math.max(0, snap(xOf(span.from, now, area.w)));
  const to = Math.min(area.w, snap(xOf(span.to, now, area.w)));
  if (to - from < 1) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(from, area.y, to - from, area.h);
  ctx.clip();
  ctx.strokeStyle = colour;
  ctx.lineWidth = 1;
  ctx.beginPath();
  // The pattern stays put on the strip while its edges travel: no shimmer.
  for (let x = Math.floor(from / 5) * 5 - area.h; x < to; x += 5) {
    ctx.moveTo(x, area.y + area.h);
    ctx.lineTo(x + area.h, area.y);
  }
  ctx.stroke();
  ctx.fillStyle = colour;
  ctx.fillRect(from, area.y, 1, area.h);
  ctx.restore();
}

function sliceOf(width: number): number {
  return (PITCH * WINDOW_MS) / Math.max(1, width);
}

/** Half pixels are whole pixels on the screens this runs on; anything finer would blur. */
function snap(value: number): number {
  return Math.round(value * 2) / 2;
}
