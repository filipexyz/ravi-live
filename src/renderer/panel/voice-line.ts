import type { Caption } from "../../core/view.js";

/**
 * What the big line of the voice lane says right now. There is exactly one, and it is either
 * something that was said (a caption) or a stage direction about the voice itself.
 */

export type VoiceState = "listening" | "ravi" | "muted" | "reconnecting" | "pending";

export type LiveLine = { kind: "caption"; caption: Caption } | { kind: "state"; state: VoiceState };

export interface VoiceLine {
  live: LiveLine;
  /** The small line above: the caption before the live one. */
  settled: Caption | undefined;
  /** When the answer may change by itself, with nothing new happening. */
  until: number | undefined;
}

export interface VoiceInput {
  captions: Caption[];
  /** Who the two local levels say is speaking. */
  speaking: "you" | "ravi" | null;
  muted: boolean;
  /** The audio link is being put back. */
  linkDown: boolean;
  now: number;
}

/** Ravi's sentence stays up this long while his voice is still heard. */
export const RAVI_LINE_MS = 8000;
/** Any caption stays up this long after it arrived. */
export const CAPTION_LINE_MS = 5000;
/** Sentences longer than this are set one size smaller, so two lines hold them. */
export const LONG_LINE = 76;

export function voiceLine(input: VoiceInput): VoiceLine {
  const { captions, speaking, muted, linkDown, now } = input;
  const newest = captions[captions.length - 1];
  const before = captions[captions.length - 2];
  const age = newest ? now - newest.at : Number.POSITIVE_INFINITY;
  const state = (value: VoiceState, until?: number): VoiceLine => ({
    live: { kind: "state", state: value },
    settled: newest,
    until,
  });
  const caption = (until: number): VoiceLine => ({
    live: { kind: "caption", caption: newest! },
    settled: before,
    until,
  });

  if (linkDown) return state("reconnecting");
  if (speaking === "ravi") {
    if (newest?.who === "ravi" && age < RAVI_LINE_MS) return caption(newest.at + RAVI_LINE_MS);
    return state("ravi");
  }
  // Nothing of what the person is saying is known yet: the transcript comes later, whole.
  if (speaking === "you" && !muted) return state("pending");
  if (newest && age < CAPTION_LINE_MS) return caption(newest.at + CAPTION_LINE_MS);
  return state(muted ? "muted" : "listening");
}

export function isLongLine(text: string): boolean {
  return text.length > LONG_LINE;
}
