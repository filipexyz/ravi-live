import { useEffect, useReducer, useRef, useState } from "preact/hooks";
import type { App } from "../lib/app.js";
import type { Language, Words } from "../lib/words.js";
import type { Meter } from "./meter.js";

/** What every part of the panel is handed: the app, its words, the clock and the meter. */
export interface Env {
  app: App;
  words: Words;
  language: Language;
  /** The clock. Timers that must be exact read it; the app's `now` signal only ticks each second. */
  now: () => number;
  meter: Meter;
}

export const FOLDED_KEY = "ravi-live.folded.v1";

/** A choice storage could not keep: it holds for as long as the window does. */
let unkept: boolean | null = null;

export function readFolded(): boolean {
  if (unkept !== null) return unkept;
  try {
    return localStorage.getItem(FOLDED_KEY) === "true";
  } catch {
    return false;
  }
}

export function writeFolded(folded: boolean): void {
  try {
    localStorage.setItem(FOLDED_KEY, String(folded));
    unkept = null;
  } catch {
    // No storage here: remembering across launches is a convenience, the choice itself is not.
    unkept = folded;
  }
}

/** Renders the caller again when the clock reaches `at`: a timer aimed at that instant. */
export function useAt(at: number | undefined, now: () => number): void {
  const [, again] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    if (at === undefined) return;
    const wait = at - now();
    if (wait <= 0) return;
    const timer = setTimeout(() => again(0), wait + 4);
    return () => clearTimeout(timer);
  }, [at]);
}

/**
 * For a box that scrolls: `more` is true while there is text below its cut edge. The edge then
 * fades (`data-more`), so a cut line is not taken for the end.
 */
export function useMore<T extends HTMLElement>(...deps: unknown[]) {
  const ref = useRef<T>(null);
  const [more, setMore] = useState(false);
  const measure = () => {
    const box = ref.current;
    if (box) setMore(box.scrollHeight - box.scrollTop - box.clientHeight > 2);
  };
  useEffect(() => {
    measure();
    const box = ref.current;
    if (!box || typeof ResizeObserver !== "function") return;
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    return () => watch.disconnect();
  }, deps);
  return { ref, more, measure };
}
