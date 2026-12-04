import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type ConnectionCheck, isInsecure, normalizeServerUrl } from "../shared/shell.js";

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

const PROBE_TIMEOUT_MS = 3000;
const COMMAND_TIMEOUT_MS = 8000;
/** What a bearer header can carry: printable ASCII with no space. No key the server issues has anything else. */
const SENDABLE_KEY = /^[\x21-\x7e]+$/;

/** Is a Ravi server answering at this address? Needs no key. */
export async function probeServer(
  fetcher: Fetcher,
  serverUrl: string,
): Promise<{ ok: boolean; version?: string; reached: boolean }> {
  try {
    const response = await fetcher(`${serverUrl}/api/v1/_meta/version`, {
      method: "GET",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      // An address that sends the app elsewhere is not the address the person typed.
      redirect: "error",
    });
    if (!response.ok) return { ok: false, reached: true };
    const body = (await response.json().catch(() => null)) as { gateway?: unknown } | null;
    if (!body || typeof body.gateway !== "string") return { ok: false, reached: true };
    return { ok: true, reached: true, version: body.gateway };
  } catch {
    return { ok: false, reached: false };
  }
}

/**
 * "Testar": the address answers, it is a Ravi server, the key is accepted, it may call at least
 * one session, and the server has the live voice ready. Stops at the first step that fails. When
 * the server does not say whether the live voice is ready, the test passes without `live`.
 *
 * The key is sent only after the address answered as a Ravi server, and never over plain http to
 * another machine unless the person said yes to that (`allowInsecure`).
 */
export async function checkConnection(
  fetcher: Fetcher,
  serverUrlInput: string,
  key: string | null,
  options: { allowInsecure?: boolean } = {},
): Promise<ConnectionCheck> {
  const result: ConnectionCheck = { code: "UNKNOWN", reached: false, authorized: false, sessions: [] };
  const serverUrl = normalizeServerUrl(serverUrlInput);
  if (!serverUrl) return { ...result, code: "BAD_ADDRESS" };

  const probe = await probeServer(fetcher, serverUrl);
  if (!probe.reached) return { ...result, code: "SERVER_UNREACHABLE" };
  if (!probe.ok) return { ...result, reached: true, code: "NOT_RAVI" };
  result.reached = true;
  result.serverVersion = probe.version;
  if (!key) return { ...result, code: "NO_KEY" };
  // A request cannot carry such a key at all: it is the key that is wrong, and the server is not asked.
  if (!SENDABLE_KEY.test(key)) return { ...result, code: "KEY_INVALID" };
  if (isInsecure(serverUrl) && !options.allowInsecure) return { ...result, code: "INSECURE_ADDRESS" };

  const targets = await command(fetcher, serverUrl, key, "voice/targets/list", { limit: "200" });
  if (!targets.ok) return { ...result, code: authCode(targets), detail: targets.code };
  result.authorized = true;
  const list = Array.isArray(targets.body.targets) ? targets.body.targets : [];
  result.sessions = list
    .map((item) => (item && typeof item === "object" ? (item as { sessionName?: unknown }).sessionName : undefined))
    .filter((name): name is string => typeof name === "string");
  if (!result.sessions.length) return { ...result, code: "NO_SESSIONS" };

  const engines = await command(fetcher, serverUrl, key, "voice/engines/check", {});
  if (engines.ok) {
    const checks = Array.isArray(engines.body.checks) ? engines.body.checks : [];
    const live = checks.find((item) => (item as { engine?: unknown } | null)?.engine === "live") as
      | { ready?: unknown }
      | undefined;
    // What is missing names the provider; the server's own `ravi voice engines check` shows it.
    if (live && live.ready !== true) return { ...result, code: "LIVE_NOT_READY" };
    // Ready only on the server's word. A check that failed, or one that lists no live voice, says nothing.
    if (live) result.live = true;
  }
  return { ...result, code: "OK" };
}

interface CommandResult {
  ok: boolean;
  status: number;
  code: string;
  body: Record<string, unknown>;
}

async function command(
  fetcher: Fetcher,
  serverUrl: string,
  key: string,
  path: string,
  body: Record<string, unknown>,
  timeoutMs = COMMAND_TIMEOUT_MS,
): Promise<CommandResult> {
  try {
    const response = await fetcher(`${serverUrl}/api/v1/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
      // The key goes to the address it was paired with and nowhere a redirect points.
      redirect: "error",
    });
    const parsed = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    const error = parsed.error as { code?: unknown } | undefined;
    return {
      ok: response.ok,
      status: response.status,
      code: typeof error?.code === "string" ? error.code : "",
      body: parsed,
    };
  } catch {
    return { ok: false, status: 0, code: "", body: {} };
  }
}

function authCode(result: CommandResult): ConnectionCheck["code"] {
  if (result.status === 0) return "SERVER_UNREACHABLE";
  if (result.code === "CONTEXT_EXPIRED") return "KEY_EXPIRED";
  if (result.status === 401 || result.status === 403) return "KEY_INVALID";
  return "UNKNOWN";
}

export interface EndedCalls {
  /** The server answered. */
  reached: boolean;
  /** How many calls this look ended. */
  ended: number;
  /**
   * The server showed this device's calls and none of them is left open: each one was ended, or was
   * over already when the end got there. False when it would not show them, or refused an end.
   */
  clear: boolean;
}

/** The server's word that a call is not there to end any more. */
const CALL_OVER = new Set(["VOICE_CALL_ENDED", "VOICE_CALL_NOT_FOUND"]);

/**
 * Ends every call this device has open on the server. The windows normally end their own call;
 * this is for when they cannot: the app is quitting, the panel's page died, or the key is about to
 * be replaced. An open call is counted by the minute until something ends it.
 */
export async function endDeviceCalls(
  fetcher: Fetcher,
  serverUrl: string,
  key: string,
  timeoutMs = 2000,
): Promise<EndedCalls> {
  const listed = await command(fetcher, serverUrl, key, "voice/calls/list", { active: true }, timeoutMs);
  if (!listed.ok) return { reached: listed.status !== 0, ended: 0, clear: false };
  const calls = Array.isArray(listed.body.calls) ? listed.body.calls : [];
  const open: string[] = [];
  for (const item of calls) {
    const call = (item && typeof item === "object" ? item : {}) as { id?: unknown; state?: unknown };
    if (typeof call.id === "string" && call.state !== "ended" && call.state !== "ending") open.push(call.id);
  }
  const results = await Promise.all(
    open.map((call) => command(fetcher, serverUrl, key, "voice/calls/end", { call }, timeoutMs)),
  );
  return {
    reached: true,
    ended: results.filter((result) => result.ok).length,
    clear: results.every((result) => result.ok || CALL_OVER.has(result.code)),
  };
}

/**
 * Looks for a Ravi server on this machine: the address in use, the port the local daemon was told
 * to listen on, then the two ports the docs use.
 */
export async function findServer(
  fetcher: Fetcher,
  current: string,
  home = homedir(),
): Promise<{ url: string; version?: string } | null> {
  const candidates = [current, ...localDaemonAddresses(home), "http://127.0.0.1:4211", "http://127.0.0.1:7777"];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const url = normalizeServerUrl(candidate);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const probe = await probeServer(fetcher, url);
    if (probe.ok) return { url, version: probe.version };
  }
  return null;
}

/**
 * The local daemon keeps its port in `~/.ravi/.env`. Only the port and host lines are read; the
 * rest of that file is none of this app's business and is never kept.
 */
export function localDaemonAddresses(home: string): string[] {
  let text: string;
  try {
    text = readFileSync(join(home, ".ravi", ".env"), "utf8");
  } catch {
    return [];
  }
  const value = (name: string) => {
    const match = new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=\\s*["']?([^"'\\s#]+)`, "m").exec(text);
    return match?.[1];
  };
  const port = value("RAVI_HTTP_PORT");
  if (!port || !/^\d{2,5}$/.test(port)) return [];
  const host = value("RAVI_HTTP_HOST");
  const reachable = !host || host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
  return [`http://${reachable.includes(":") ? `[${reachable}]` : reachable}:${port}`];
}
