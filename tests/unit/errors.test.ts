import { describe, expect, it } from "vitest";
import {
  failureForEndReason,
  isAuthFailure,
  isNoAnswer,
  microphoneFailure,
  serverFailure,
} from "../../src/core/errors.js";

function named(name: string, message = ""): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}

function contract(code: string, message = "", status = 400): Error {
  return Object.assign(new Error(message), { name: "RaviContractError", code, status });
}

describe("microphoneFailure", () => {
  it.each([
    ["NotAllowedError", "MIC_DENIED"],
    ["SecurityError", "MIC_DENIED"],
    ["NotFoundError", "MIC_NOT_FOUND"],
    ["OverconstrainedError", "MIC_NOT_FOUND"],
    ["NotReadableError", "MIC_BUSY"],
    ["TimeoutError", "MIC_TIMEOUT"],
  ])("%s is %s", (name, code) => {
    expect(microphoneFailure(named(name)).code).toBe(code);
  });
});

describe("serverFailure", () => {
  it("tells an expired key from a revoked one", () => {
    expect(serverFailure(contract("CONTEXT_EXPIRED", "", 401)).code).toBe("KEY_EXPIRED");
    expect(serverFailure(contract("AUTH_REQUIRED", "", 401)).code).toBe("KEY_INVALID");
    expect(serverFailure(contract("VOICE_DEVICE_REVOKED", "", 403)).code).toBe("KEY_INVALID");
    expect(serverFailure({ name: "RaviAuthError", status: 401, reason: "expired" }).code).toBe("KEY_EXPIRED");
    expect(serverFailure({ status: 401 }).code).toBe("KEY_INVALID");
  });

  it("maps the voice door's refusals", () => {
    expect(serverFailure(contract("VOICE_ENGINE_NOT_READY")).code).toBe("ENGINE_NOT_READY");
    expect(serverFailure(contract("VOICE_LIMIT_REACHED")).code).toBe("LIMIT_REACHED");
    expect(serverFailure(contract("VOICE_CALL_ACTIVE")).code).toBe("CALL_ACTIVE");
    expect(serverFailure(contract("VOICE_SESSION_FORBIDDEN")).code).toBe("SESSION_FORBIDDEN");
    expect(serverFailure(contract("VOICE_SESSION_NOT_FOUND")).code).toBe("SESSION_NOT_FOUND");
  });

  it("says the call was dropped when it ended while it was opening", () => {
    expect(serverFailure(contract("VOICE_CALL_ENDED")).code).toBe("CALL_DROPPED");
    expect(serverFailure(contract("VOICE_CALL_NOT_FOUND")).code).toBe("CALL_DROPPED");
  });

  it("keeps only the status of a refused live call, never the provider's words", () => {
    const failure = serverFailure(
      contract("VOICE_FAILED", "live session create failed (401): [redacted] api.vendor.example"),
    );
    expect(failure).toEqual({ code: "LIVE_REFUSED", detail: "401" });
    expect(JSON.stringify(failure)).not.toMatch(/vendor/);
  });

  it("recognises an unreachable server", () => {
    expect(serverFailure(named("TypeError", "fetch failed")).code).toBe("SERVER_UNREACHABLE");
    expect(serverFailure(named("RaviTransportError", "ECONNREFUSED")).code).toBe("SERVER_UNREACHABLE");
    expect(serverFailure(named("AbortError")).code).toBe("SERVER_UNREACHABLE");
    expect(serverFailure(new Error("net::ERR_CONNECTION_REFUSED")).code).toBe("SERVER_UNREACHABLE");
  });

  it("falls back to UNKNOWN with the code for anything else", () => {
    expect(serverFailure(contract("SOMETHING_ELSE", "boom"))).toEqual({
      code: "UNKNOWN",
      detail: "SOMETHING_ELSE: boom",
    });
    expect(serverFailure(null).code).toBe("UNKNOWN");
  });
});

describe("isNoAnswer", () => {
  /** What the SDK makes of a 5xx whose body is not the server's own: a proxy answering in its place. */
  const proxy = (status: number) =>
    Object.assign(new Error(`Ravi gateway returned HTTP ${status}`), { name: "RaviInternalError", status });

  it("is true when nothing came back: no connection, a time limit, the shell answering for the server", () => {
    expect(isNoAnswer(named("TypeError", "fetch failed"))).toBe(true);
    expect(isNoAnswer(named("TimeoutError"))).toBe(true);
    expect(isNoAnswer(contract("SERVER_UNREACHABLE", "The Ravi server did not answer.", 502))).toBe(true);
  });

  it("is true for a reply something between here and the server gave in its place", () => {
    // The server reached through a proxy: a 502 or a 504 does not say the request never got there.
    for (const status of [500, 502, 503, 504, 530]) expect(isNoAnswer(proxy(status))).toBe(true);
  });

  it("is false for the server's own word, whatever its status", () => {
    expect(isNoAnswer(contract("VOICE_APPROVAL_NOT_OPEN", "", 422))).toBe(false);
    expect(isNoAnswer(contract("VOICE_APPROVAL_MISMATCH", "", 409))).toBe(false);
    // Its own failures carry a code too.
    expect(isNoAnswer(contract("VOICE_FAILED", "", 500))).toBe(false);
    expect(isNoAnswer(contract("CONTEXT_EXPIRED", "", 401))).toBe(false);
    expect(isNoAnswer(Object.assign(new Error("bad input"), { name: "RaviValidationError", status: 400 }))).toBe(false);
  });
});

describe("isAuthFailure", () => {
  it("is true only for key problems", () => {
    expect(isAuthFailure(contract("CONTEXT_EXPIRED", "", 401))).toBe(true);
    expect(isAuthFailure(contract("VOICE_LIMIT_REACHED"))).toBe(false);
    expect(isAuthFailure(named("TypeError", "fetch failed"))).toBe(false);
  });
});

describe("failureForEndReason", () => {
  it("names why a call that never connected ended", () => {
    expect(failureForEndReason("engine_not_ready")).toBe("ENGINE_NOT_READY");
    expect(failureForEndReason("limit")).toBe("LIMIT_REACHED");
    expect(failureForEndReason("device_revoked")).toBe("KEY_INVALID");
    expect(failureForEndReason("daemon_restart")).toBe("SERVER_RESTARTED");
    expect(failureForEndReason("connect_failed")).toBe("LIVE_REFUSED");
    expect(failureForEndReason("ended")).toBe("CALL_DROPPED");
    expect(failureForEndReason("whatever")).toBe("UNKNOWN");
  });
});
