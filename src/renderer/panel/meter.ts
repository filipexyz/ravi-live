import { type Signal, signal } from "@preact/signals";
import type { App } from "../lib/app.js";
import { type Lane, type Paint, paintLane, readPaint } from "./strips.js";
import type { Timeline } from "./timeline.js";

/**
 * The one loop that looks at the call in real time. Once per frame it reads the two levels (the
 * readers smooth per read: nothing else may read them), feeds the timeline, says who is speaking
 * and repaints the strips.
 */
export class Meter {
  /** Who the levels say is speaking. It changes only when the answer does. */
  readonly speaking: Signal<"you" | "ravi" | null> = signal(null);

  private readonly canvases = new Map<HTMLCanvasElement, Lane>();
  private paint: Paint | null = null;
  private frame = 0;
  private running = false;
  private drawnAt = 0;
  private readonly calm = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;

  constructor(
    private readonly app: App,
    private readonly now: () => number,
    readonly timeline: Timeline,
    /** A still frame: look once, draw once. */
    private readonly still: boolean,
  ) {
    timeline.note(now(), app.call.value);
  }

  attach(lane: Lane, canvas: HTMLCanvasElement): () => void {
    this.canvases.set(canvas, lane);
    this.draw();
    return () => {
      this.canvases.delete(canvas);
    };
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    if (this.still) {
      this.look();
      this.draw();
      return;
    }
    const loop = () => {
      if (!this.running) return;
      this.look();
      // Twenty pictures a second are enough for a strip that moves 7 px in one; two when motion is unwelcome.
      const every = this.calm?.matches ? 500 : 50;
      const at = performance.now();
      if (at - this.drawnAt >= every) {
        this.drawnAt = at;
        this.draw();
      }
      this.frame = requestAnimationFrame(loop);
    };
    this.frame = requestAnimationFrame(loop);
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.frame);
    if (this.speaking.peek() !== null) this.speaking.value = null;
  }

  /**
   * The call changed. The timeline learns of it at that moment, not at the next frame; a still
   * frame, which has no next frame, is drawn again.
   */
  note(): void {
    this.timeline.note(this.now(), this.app.call.peek());
    if (this.still) this.draw();
  }

  /** The theme changed: the colours are read again. */
  repaint(): void {
    this.paint = null;
    this.draw();
  }

  private look(): void {
    const view = this.app.call.peek();
    const now = this.now();
    let speaking: "you" | "ravi" | null = null;
    if (view.phase === "live" || view.phase === "reconnecting") {
      const levels = this.app.controller.levels();
      this.timeline.frame(now, levels, view);
      speaking = levels.raviSpeaking ? "ravi" : levels.youSpeaking ? "you" : null;
    } else this.timeline.note(now, view);
    if (speaking !== this.speaking.peek()) this.speaking.value = speaking;
  }

  private draw(): void {
    const now = this.now();
    const ratio = window.devicePixelRatio || 1;
    for (const [canvas, lane] of this.canvases) {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (!width || !height) continue;
      if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) continue;
      this.paint ??= readPaint(canvas);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      paintLane(ctx, lane, this.timeline, now, width, height, this.paint);
    }
  }
}
