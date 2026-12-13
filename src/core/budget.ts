import type { CallView } from "./view.js";

/**
 * The daemon's own defaults. A stand-in for the arithmetic while the server has not said this call's
 * limits; never shown as if it had (`limitsKnown`).
 */
export const DEFAULT_LIMITS = { maxCallMinutes: 30, maxCallCostUsd: 2, maxDailyCostUsd: 10 } as const;

/** Warn this long before the time cap cuts the call. */
export const TIME_WARNING_SECONDS = 120;
/** Warn when this share of the cost cap is spent. */
export const COST_WARNING_RATIO = 0.85;

export interface Budget {
  elapsedSeconds: number;
  /** Seconds until the time cap, never below zero. */
  remainingSeconds: number;
  limitSeconds: number;
  costUsd: number;
  costLimitUsd: number;
  /**
   * The server said where it cuts this call. Until then the caps above are a guess: the screen shows
   * no countdown and no cap, and nothing warns.
   */
  limitsKnown: boolean;
  /** Which cap is close, if any. The server cuts the call with no warning of its own. */
  warning: "time" | "cost" | null;
}

/**
 * The call is cut by wall clock since it started (not by speaking time) and by estimated cost.
 * No event announces the cut, so the app keeps its own countdown.
 */
export function budgetOf(view: CallView, now: number): Budget {
  const limitsKnown = view.limits !== undefined;
  const limits = view.limits ?? DEFAULT_LIMITS;
  const limitSeconds = Math.max(0, limits.maxCallMinutes * 60);
  // A call that failed to open has a start and no end: its clock does not run.
  const running = view.phase === "starting" || view.phase === "live" || view.phase === "reconnecting";
  const end = view.endedAt ?? (running ? now : view.startedAt);
  const elapsedSeconds = view.startedAt && end ? Math.max(0, Math.floor((end - view.startedAt) / 1000)) : 0;
  const remainingSeconds = Math.max(0, limitSeconds - elapsedSeconds);
  const costUsd = view.usage.costUsd;
  const costLimitUsd = limits.maxCallCostUsd;
  let warning: Budget["warning"] = null;
  if (limitsKnown && view.startedAt && (view.phase === "live" || view.phase === "reconnecting")) {
    if (limitSeconds > 0 && remainingSeconds <= TIME_WARNING_SECONDS) warning = "time";
    else if (costLimitUsd > 0 && costUsd >= costLimitUsd * COST_WARNING_RATIO) warning = "cost";
  }
  return { elapsedSeconds, remainingSeconds, limitSeconds, costUsd, costLimitUsd, limitsKnown, warning };
}

/** `75` -> `1:15`, `3725` -> `1:02:05`. */
export function clock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}
