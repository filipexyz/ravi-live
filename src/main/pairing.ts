import { type AppSettings, type ConnectionCheck, normalizeServerUrl, type Pairing } from "../shared/shell.js";
import { checkConnection, type Fetcher } from "./gateway.js";

export interface PairingDeps {
  fetcher: Fetcher;
  keys: {
    save(serverUrl: string, key: string): Promise<void>;
    keyFor(serverUrl: string): Promise<string | null>;
    pairing(serverUrl: string): Pairing;
    clear(): void;
  };
  settings: {
    get(): AppSettings;
    save(patch: Partial<AppSettings>): AppSettings;
  };
  /**
   * Ends what this device has open, with the key in use now. Called before that key is replaced
   * or forgotten: afterwards nothing here could end those calls.
   */
  endOpenCalls(): Promise<void>;
}

const REFUSED: ConnectionCheck = { code: "UNKNOWN", reached: false, authorized: false, sessions: [] };

/**
 * Pairing: the address and the key are kept only when the server accepted the key. A typo never
 * replaces a pairing that works.
 */
export async function pairDevice(deps: PairingDeps, input: unknown): Promise<ConnectionCheck> {
  const { serverUrl, key, allowInsecure } = fields(input);
  const url = normalizeServerUrl(serverUrl);
  const secret = pastedKey(key);
  if (!url) return { ...REFUSED, code: "BAD_ADDRESS" };
  if (!secret || secret.length > 4096) return { ...REFUSED, code: "NO_KEY" };
  const check = await checkConnection(deps.fetcher, url, secret, { allowInsecure });
  if (!check.authorized) return check;
  await deps.endOpenCalls();
  try {
    await deps.keys.save(url, secret);
  } catch {
    // Why this Mac could not keep it is not the server's word, so it does not travel as `detail`.
    return { ...check, code: "UNKNOWN", authorized: false, keyNotSaved: true };
  }
  const current = deps.settings.get();
  const session = check.sessions.includes(current.session) ? current.session : (check.sessions[0] ?? "");
  deps.settings.save({ serverUrl: url, session });
  return check;
}

/** "Testar": the stored pairing, or an address and key the person is still typing. Stores nothing. */
export async function checkPairing(deps: PairingDeps, input: unknown): Promise<ConnectionCheck> {
  const { serverUrl, key, allowInsecure } = fields(input);
  const address = serverUrl || deps.settings.get().serverUrl;
  const url = normalizeServerUrl(address);
  const typed = pastedKey(key);
  if (typed) return checkConnection(deps.fetcher, address, typed, { allowInsecure });
  const stored = url ? await deps.keys.keyFor(url) : null;
  // The stored key goes only to the address it was paired with, which the person already accepted.
  return checkConnection(deps.fetcher, address, stored, { allowInsecure: true });
}

const UNSEEN = /[\u200b-\u200d\u2060\ufeff]/g;
const QUOTED = /^["'\u2018\u2019\u201c\u201d]([\s\S]*)["'\u2018\u2019\u201c\u201d]$/;

/**
 * The key out of what was pasted. A chat or a note often hands it over inside quotes, or with a
 * mark nobody can see: those are not part of the key, and no request could carry them.
 */
export function pastedKey(input: string): string {
  const bare = input.replace(UNSEEN, "").trim();
  const quoted = QUOTED.exec(bare);
  return quoted ? (quoted[1] ?? "").trim() : bare;
}

export async function forgetDevice(deps: PairingDeps): Promise<void> {
  await deps.endOpenCalls();
  deps.keys.clear();
}

function fields(input: unknown): { serverUrl: string; key: string; allowInsecure: boolean } {
  const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  return {
    serverUrl: typeof raw.serverUrl === "string" ? raw.serverUrl : "",
    key: typeof raw.key === "string" ? raw.key : "",
    allowInsecure: raw.allowInsecure === true,
  };
}
