/**
 * Every way a call can fail to open or break, as one stable code plus an optional detail. The UI
 * owns the words. Nothing here quotes a vendor: a provider refusal is `LIVE_REFUSED`.
 */

export type FailureCode =
  /** The person, or macOS, said no to the microphone. */
  | "MIC_DENIED"
  | "MIC_NOT_FOUND"
  /** Another app holds the device, or it failed to open. */
  | "MIC_BUSY"
  | "MIC_TIMEOUT"
  /** No address or key saved yet. */
  | "NOT_PAIRED"
  /** The Ravi server did not answer. */
  | "SERVER_UNREACHABLE"
  /** The Ravi server restarted while the call was opening. */
  | "SERVER_RESTARTED"
  /** The device key ran out (keys last 30 days). */
  | "KEY_EXPIRED"
  /** The key was revoked or is not a key of this server. */
  | "KEY_INVALID"
  | "SESSION_FORBIDDEN"
  | "SESSION_NOT_FOUND"
  /** The server has no live voice configured. */
  | "ENGINE_NOT_READY"
  /** Today's spending cap was already reached. */
  | "LIMIT_REACHED"
  /** Another call is already open on this session from this device. */
  | "CALL_ACTIVE"
  | "PROFILE_FORBIDDEN"
  /** The live voice refused to open the call. */
  | "LIVE_REFUSED"
  /** The server opened the call but audio never connected. */
  | "MEDIA_FAILED"
  /** Someone, or the server, ended the call while it was still opening. */
  | "CALL_DROPPED"
  | "UNKNOWN";

export interface Failure {
  code: FailureCode;
  detail?: string;
}

interface ErrorLike {
  name?: unknown;
  message?: unknown;
  code?: unknown;
  status?: unknown;
  reason?: unknown;
  cause?: unknown;
}

const CONTRACT_CODES: Record<string, FailureCode> = {
  // Answered by the app's own shell, before anything reaches the server.
  NOT_PAIRED: "NOT_PAIRED",
  SERVER_UNREACHABLE: "SERVER_UNREACHABLE",
  CONTEXT_EXPIRED: "KEY_EXPIRED",
  AUTH_REQUIRED: "KEY_INVALID",
  VOICE_DEVICE_REVOKED: "KEY_INVALID",
  VOICE_SESSION_FORBIDDEN: "SESSION_FORBIDDEN",
  VOICE_SESSION_NOT_FOUND: "SESSION_NOT_FOUND",
  VOICE_SESSION_NOT_CALLABLE: "SESSION_NOT_FOUND",
  VOICE_ENGINE_NOT_READY: "ENGINE_NOT_READY",
  VOICE_LIMIT_REACHED: "LIMIT_REACHED",
  VOICE_CALL_ACTIVE: "CALL_ACTIVE",
  VOICE_CALL_ENDED: "CALL_DROPPED",
  VOICE_CALL_NOT_FOUND: "CALL_DROPPED",
  VOICE_PROFILE_FORBIDDEN: "PROFILE_FORBIDDEN",
  VOICE_PROFILE_NOT_FOUND: "PROFILE_FORBIDDEN",
  VOICE_OVERRIDE_FORBIDDEN: "PROFILE_FORBIDDEN",
  VOICE_FAILED: "LIVE_REFUSED",
  VOICE_LIVE_ERROR: "LIVE_REFUSED",
};

/** `getUserMedia` rejections, by `DOMException.name`. */
export function microphoneFailure(error: unknown): Failure {
  const name = String((error as ErrorLike | null)?.name ?? "");
  if (name === "NotAllowedError" || name === "SecurityError") return { code: "MIC_DENIED" };
  if (name === "NotFoundError" || name === "OverconstrainedError") return { code: "MIC_NOT_FOUND" };
  if (name === "NotReadableError" || name === "AbortError") return { code: "MIC_BUSY" };
  if (name === "TimeoutError") return { code: "MIC_TIMEOUT" };
  return { code: "MIC_BUSY", detail: message(error) };
}

/** Errors thrown by `@ravi-os/sdk` calls (duck-typed, so a second copy of the SDK still maps). */
export function serverFailure(error: unknown): Failure {
  const like = (error ?? {}) as ErrorLike;
  const code = typeof like.code === "string" ? like.code : "";
  const mapped = CONTRACT_CODES[code];
  if (mapped) return { code: mapped, detail: statusDetail(message(error)) };
  const name = String(like.name ?? "");
  const status = typeof like.status === "number" ? like.status : 0;
  if (name === "RaviAuthError" || status === 401) {
    return { code: like.reason === "expired" ? "KEY_EXPIRED" : "KEY_INVALID" };
  }
  if (name === "RaviTransportError" || name === "TypeError" || name === "AbortError" || name === "TimeoutError") {
    return { code: "SERVER_UNREACHABLE", detail: message(error) };
  }
  if (status === 0 && /fetch|network|ECONNREFUSED|ENOTFOUND|ERR_/i.test(message(error))) {
    return { code: "SERVER_UNREACHABLE", detail: message(error) };
  }
  return { code: "UNKNOWN", detail: code ? `${code}: ${message(error)}` : message(error) };
}

/** A call the server ended before the voice connected never opened: say why it did not. */
export function failureForEndReason(reason: string): FailureCode {
  switch (reason) {
    case "engine_not_ready":
      return "ENGINE_NOT_READY";
    case "limit":
      return "LIMIT_REACHED";
    case "device_revoked":
    case "key_invalid":
      return "KEY_INVALID";
    case "key_expired":
      return "KEY_EXPIRED";
    case "daemon_restart":
      return "SERVER_RESTARTED";
    case "connect_failed":
    case "provider_closed":
    case "sideband_closed":
      return "LIVE_REFUSED";
    case "connection_lost":
    case "stream_closed":
      return "SERVER_UNREACHABLE";
    case "ended":
      return "CALL_DROPPED";
    default:
      return "UNKNOWN";
  }
}

export function contractCode(error: unknown): string {
  const code = (error as ErrorLike | null)?.code;
  return typeof code === "string" ? code : "";
}

/**
 * Nothing came back from the server: it could not be reached, or its answer was lost on the way.
 * In the app the shell answers in its place, with a code shaped like the server's own, so this is
 * not told by the error having a code. What was sent may have arrived all the same.
 *
 * A 5xx with no code is not the server's word either. Its own failures carry one, so this is
 * something between here and the server (a proxy in front of it) saying that it got no reply.
 */
export function isNoAnswer(error: unknown): boolean {
  if (serverFailure(error).code === "SERVER_UNREACHABLE") return true;
  const status = (error as ErrorLike | null)?.status;
  return !contractCode(error) && typeof status === "number" && status >= 500;
}

/** Failures the same key will keep hitting: retrying the stream or the call is pointless. */
export function isAuthFailure(error: unknown): boolean {
  const failure = serverFailure(error);
  return failure.code === "KEY_EXPIRED" || failure.code === "KEY_INVALID";
}

/**
 * A refused live call says "... failed (401): ..." with the body redacted. The status is the only
 * clue worth keeping; the rest names the provider and is not shown.
 */
function statusDetail(text: string): string | undefined {
  const status = /\((\d{3})\)/.exec(text)?.[1];
  return status ?? undefined;
}

function message(error: unknown): string {
  if (error instanceof Error) return error.message;
  const text = (error as ErrorLike | null)?.message;
  return typeof text === "string" ? text : String(error ?? "");
}
