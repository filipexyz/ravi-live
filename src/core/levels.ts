/**
 * Audio levels are the only real-time signal a live call has: no event says who is speaking. One
 * meter reads the microphone and another reads Ravi's voice, both from the audio the app already holds.
 */

export interface LevelReader {
  /** 0 (silence) to 1 (loud), smoothed for display. Call it once per frame. */
  read(): number;
  /** True while the level says someone is speaking; holds through short pauses between words. */
  speaking(): boolean;
  /** Milliseconds since the level was last above the speaking threshold. */
  quietFor(): number;
  close(): void;
}

export interface LevelOptions {
  /** Level that counts as speech. */
  threshold?: number;
  /** How long speech is held after the level drops, so pauses between words do not flicker. */
  holdMs?: number;
  now?: () => number;
}

const FLOOR_DB = -60;

/** Root mean square of a time-domain frame, mapped from decibels to 0..1. */
export function levelFromSamples(samples: Float32Array | number[]): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const value = samples[i]!;
    sum += value * value;
  }
  const rms = Math.sqrt(sum / Math.max(1, samples.length));
  if (rms <= 0) return 0;
  const db = 20 * Math.log10(rms);
  return Math.min(1, Math.max(0, (db - FLOOR_DB) / -FLOOR_DB));
}

/** Fast up, slow down: the eye reads attack and forgives release. */
export function smoothLevel(previous: number, target: number): number {
  const rate = target > previous ? 0.55 : 0.12;
  return previous + (target - previous) * rate;
}

/** Tracks "speaking" from a stream of levels with a threshold and a hold time. */
export class SpeechGate {
  private lastLoudAt = Number.NEGATIVE_INFINITY;
  private readonly threshold: number;
  private readonly holdMs: number;
  private readonly now: () => number;

  constructor(options: LevelOptions = {}) {
    this.threshold = options.threshold ?? 0.42;
    this.holdMs = options.holdMs ?? 450;
    this.now = options.now ?? (() => Date.now());
  }

  feed(level: number): void {
    if (level >= this.threshold) this.lastLoudAt = this.now();
  }

  speaking(): boolean {
    return this.now() - this.lastLoudAt <= this.holdMs;
  }

  quietFor(): number {
    return this.lastLoudAt === Number.NEGATIVE_INFINITY ? Number.POSITIVE_INFINITY : this.now() - this.lastLoudAt;
  }
}

/** Reads a `MediaStream` through an `AnalyserNode`. The context plays nothing: it only listens. */
export function meterStream(context: AudioContext, stream: MediaStream, options: LevelOptions = {}): LevelReader {
  const source = context.createMediaStreamSource(stream);
  const analyser = context.createAnalyser();
  analyser.fftSize = 1024;
  analyser.smoothingTimeConstant = 0;
  source.connect(analyser);
  const frame = new Float32Array(analyser.fftSize);
  const gate = new SpeechGate(options);
  let shown = 0;
  let closed = false;
  return {
    read() {
      if (closed) return 0;
      analyser.getFloatTimeDomainData(frame);
      const level = levelFromSamples(frame);
      gate.feed(level);
      shown = smoothLevel(shown, level);
      return shown;
    },
    speaking: () => !closed && gate.speaking(),
    quietFor: () => gate.quietFor(),
    close() {
      if (closed) return;
      closed = true;
      try {
        source.disconnect();
        analyser.disconnect();
      } catch {
        // Already disconnected with its context.
      }
    },
  };
}

/** A reader for when there is nothing to read. */
export const silentLevel: LevelReader = {
  read: () => 0,
  speaking: () => false,
  quietFor: () => Number.POSITIVE_INFINITY,
  close: () => undefined,
};
