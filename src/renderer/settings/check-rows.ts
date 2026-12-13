import type { ConnectionCheck } from "../../shared/shell.js";

/**
 * A test of the connection, read back as rows: one per fact the check returned, then the one
 * thing that stopped it. Nothing here is a step the check did not take.
 */

export type CheckStep = "server" | "key" | "sessions" | "live";

export interface PassedRow {
  step: CheckStep;
  version?: string;
  sessions?: string[];
}

/** `check.<outcome>` and `fix.<outcome>` are its words. */
export type CheckOutcome = ConnectionCheck["code"] | "DROPPED" | "NOT_SAVED";

export interface CheckReading {
  passed: PassedRow[];
  /** Why it stopped, when it did not reach the end. */
  stopped?: { step: CheckStep; outcome: CheckOutcome; detail?: string };
  /** Plain http to another machine: not a failure, a choice the person has to make first. */
  asksInsecure: boolean;
  ok: boolean;
  /** It passed, but the server did not say whether its live voice is ready. */
  unconfirmed: boolean;
}

export function readCheck(check: ConnectionCheck): CheckReading {
  const passed: PassedRow[] = [];
  // Something answering that is not a Ravi is the server step failing, not passing.
  const server = check.reached && check.code !== "NOT_RAVI";
  if (server) passed.push({ step: "server", version: check.serverVersion });
  if (server && check.authorized) passed.push({ step: "key" });
  if (server && check.authorized && check.sessions.length) passed.push({ step: "sessions", sessions: check.sessions });
  if (check.code === "OK") {
    // A tick only for what the server said: a pairing can pass without a word about the live voice.
    const live = check.live === true;
    if (live) passed.push({ step: "live" });
    return { passed, asksInsecure: false, ok: true, unconfirmed: !live };
  }
  if (check.code === "INSECURE_ADDRESS") return { passed, asksInsecure: true, ok: false, unconfirmed: false };

  let outcome: CheckOutcome = check.code;
  // The first request was answered and a later one was not.
  if (check.code === "SERVER_UNREACHABLE" && check.reached) outcome = "DROPPED";
  // The key was good and this Mac could not keep it. The shell says so outright: nothing is guessed.
  if (check.keyNotSaved) outcome = "NOT_SAVED";
  // The server's own code adds something only when this app has no sentence for what happened.
  const detail = outcome === "UNKNOWN" && check.detail ? check.detail : undefined;
  return {
    passed,
    stopped: { step: nextStep(passed), outcome, detail },
    asksInsecure: false,
    ok: false,
    unconfirmed: false,
  };
}

const ORDER: CheckStep[] = ["server", "key", "sessions", "live"];

function nextStep(passed: PassedRow[]): CheckStep {
  return ORDER[passed.length] ?? "live";
}

/** Whole days since the key was saved, for "salva há 3 dias". */
export function daysSince(savedAt: number | undefined, now: number): number | null {
  if (!savedAt || !Number.isFinite(savedAt)) return null;
  return Math.max(0, Math.floor((now - savedAt) / 86_400_000));
}

/** Keys last 30 days from when they were issued, so one saved that long ago cannot still work. */
export const KEY_DAYS = 30;

/** The same address over TLS, for "Usar https". Nothing when the address is not plain http. */
export function withHttps(address: string): string | null {
  const text = address.trim();
  if (!/^http:\/\//i.test(text)) return null;
  return `https://${text.slice("http://".length)}`;
}
