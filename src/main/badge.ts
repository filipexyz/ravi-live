import type { CallBadge, Language } from "../shared/shell.js";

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
    approvalDue: typeof raw.approvalDue === "number" && Number.isFinite(raw.approvalDue) ? raw.approvalDue : undefined,
    working: raw.working === true,
  };
}

const TITLE_WORDS = {
  "pt-BR": { approve: "aprovar", muted: "mudo", reconnecting: "reconectando", connecting: "conectando" },
  en: { approve: "approve", muted: "muted", reconnecting: "reconnecting", connecting: "connecting" },
} as const;

/**
 * What the menu-bar item says beside its glyph. A word first whenever the call needs the person or
 * is not what it seems: a request waiting for a tap (with the time it has left), a link being put
 * back, a muted microphone. Otherwise the call's clock, and nothing when there is no call.
 */
export function trayTitle(badge: CallBadge, now: number, language: Language): string {
  const words = TITLE_WORDS[language] ?? TITLE_WORDS["pt-BR"];
  if (badge.phase === "starting") return words.connecting;
  if (!callLive(badge)) return "";
  if (badge.approvals > 0) {
    const left = badge.approvalDue === undefined ? "" : ` ${minutes((badge.approvalDue - now) / 1000)}`;
    return `${words.approve}${left}`;
  }
  if (badge.phase === "reconnecting") return words.reconnecting;
  const clock = badge.startedAt === undefined ? "" : minutes((now - badge.startedAt) / 1000);
  return badge.muted ? `${words.muted} ${clock}`.trim() : clock;
}

function minutes(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}
