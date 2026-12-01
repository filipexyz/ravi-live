import type { CallBadge } from "../shared/shell.js";

export const IDLE_BADGE: CallBadge = { phase: "idle", session: "", muted: false, approvals: 0, working: false };

/** A call is open on the server, or about to be. */
export function callOpen(badge: CallBadge): boolean {
  return badge.phase === "starting" || badge.phase === "live" || badge.phase === "reconnecting";
}

/** There is a call to mute, and a clock to show. */
export function callLive(badge: CallBadge): boolean {
  return badge.phase === "live" || badge.phase === "reconnecting";
}

/** What a window reports about its call, made safe to act on: the menu bar and the shortcuts follow it. */
export function sanitizeBadge(input: unknown): CallBadge {
  const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const phases = ["idle", "starting", "live", "reconnecting", "ended", "failed"] as const;
  const phase = phases.find((item) => item === raw.phase) ?? "idle";
  return {
    phase,
    session: typeof raw.session === "string" ? raw.session.slice(0, 120) : "",
    startedAt: typeof raw.startedAt === "number" && Number.isFinite(raw.startedAt) ? raw.startedAt : undefined,
    muted: raw.muted === true,
    approvals: typeof raw.approvals === "number" ? Math.max(0, Math.min(99, Math.floor(raw.approvals))) : 0,
    working: raw.working === true,
  };
}
