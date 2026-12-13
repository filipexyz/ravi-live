import { describe, expect, it } from "vitest";
import { daysSince, readCheck, withHttps } from "../../src/renderer/settings/check-rows.js";
import type { ConnectionCheck } from "../../src/shared/shell.js";

const nothing: ConnectionCheck = { code: "UNKNOWN", reached: false, authorized: false, sessions: [] };
const check = (patch: Partial<ConnectionCheck>): ConnectionCheck => ({ ...nothing, ...patch });
const steps = (value: ConnectionCheck) => readCheck(value).passed.map((row) => row.step);

describe("reading a test back as rows", () => {
  it("shows every fact of a test that passed", () => {
    const reading = readCheck(
      check({
        code: "OK",
        reached: true,
        serverVersion: "0.1.0",
        authorized: true,
        sessions: ["main", "luis-dm"],
        live: true,
      }),
    );
    expect(reading.ok).toBe(true);
    expect(reading.unconfirmed).toBe(false);
    expect(reading.stopped).toBeUndefined();
    expect(reading.passed).toEqual([
      { step: "server", version: "0.1.0" },
      { step: "key" },
      { step: "sessions", sessions: ["main", "luis-dm"] },
      { step: "live" },
    ]);
  });

  it("stops at the address when nothing answered, with no row before it", () => {
    for (const code of ["BAD_ADDRESS", "SERVER_UNREACHABLE"] as const) {
      const reading = readCheck(check({ code }));
      expect(reading.passed).toEqual([]);
      expect(reading.stopped).toEqual({ step: "server", outcome: code, detail: undefined });
    }
  });

  it("does not call a server that is not a Ravi a server that answered", () => {
    const reading = readCheck(check({ code: "NOT_RAVI", reached: true }));
    expect(reading.passed).toEqual([]);
    expect(reading.stopped?.step).toBe("server");
  });

  it("stops at the key when it is missing, expired or refused", () => {
    for (const code of ["NO_KEY", "KEY_EXPIRED", "KEY_INVALID"] as const) {
      const value = check({ code, reached: true, serverVersion: "0.1.0", detail: "CONTEXT_EXPIRED" });
      expect(steps(value)).toEqual(["server"]);
      // The app has its own sentence for these: the server's code adds nothing.
      expect(readCheck(value).stopped).toEqual({ step: "key", outcome: code, detail: undefined });
    }
  });

  it("stops at the sessions, then at the live voice, with the key already accepted", () => {
    const none = check({ code: "NO_SESSIONS", reached: true, authorized: true });
    expect(steps(none)).toEqual(["server", "key"]);
    expect(readCheck(none).stopped?.step).toBe("sessions");
    const live = check({ code: "LIVE_NOT_READY", reached: true, authorized: true, sessions: ["main"] });
    expect(steps(live)).toEqual(["server", "key", "sessions"]);
    expect(readCheck(live).stopped?.step).toBe("live");
  });

  it("ticks the live voice only when the server said it is ready", () => {
    const passedOn: Partial<ConnectionCheck> = { code: "OK", reached: true, authorized: true, sessions: ["main"] };
    // Said so.
    const ready = readCheck(check({ ...passedOn, live: true }));
    expect(ready.passed.map((row) => row.step)).toEqual(["server", "key", "sessions", "live"]);
    expect(ready).toMatchObject({ ok: true, unconfirmed: false });
    // Did not say: the check of the voice failed, or it listed no live voice. Paired, and no tick.
    for (const silent of [check(passedOn), check({ ...passedOn, live: false })]) {
      const reading = readCheck(silent);
      expect(steps(silent)).toEqual(["server", "key", "sessions"]);
      expect(reading).toMatchObject({ ok: true, unconfirmed: true });
      expect(reading.stopped).toBeUndefined();
    }
    // Said it is not: that is a stop, not a doubt.
    const notReady = readCheck(check({ ...passedOn, code: "LIVE_NOT_READY" }));
    expect(notReady).toMatchObject({ ok: false, unconfirmed: false, stopped: { step: "live" } });
    expect(notReady.passed.map((row) => row.step)).not.toContain("live");
  });

  it("never shows a step the check did not return", () => {
    // No test call, no timings: only the four facts, and "live" only on an OK that confirmed it.
    const all = new Set<string>();
    for (const code of ["OK", "NO_SESSIONS", "LIVE_NOT_READY", "KEY_INVALID", "INSECURE_ADDRESS"] as const) {
      for (const row of readCheck(
        check({ code, reached: true, authorized: code !== "KEY_INVALID", sessions: ["main"], live: code === "OK" }),
      ).passed)
        all.add(row.step);
    }
    expect([...all].sort()).toEqual(["key", "live", "server", "sessions"]);
    expect(steps(check({ code: "LIVE_NOT_READY", reached: true, authorized: true, sessions: ["main"] }))).not.toContain(
      "live",
    );
  });

  it("treats plain http to another machine as a question, not a failure", () => {
    const reading = readCheck(check({ code: "INSECURE_ADDRESS", reached: true, serverVersion: "0.1.0" }));
    expect(reading.asksInsecure).toBe(true);
    expect(reading.stopped).toBeUndefined();
    expect(reading.ok).toBe(false);
    expect(reading.passed).toEqual([{ step: "server", version: "0.1.0" }]);
  });

  it("tells a server that went quiet mid-test from one that never answered", () => {
    const reading = readCheck(check({ code: "SERVER_UNREACHABLE", reached: true, serverVersion: "0.1.0" }));
    expect(reading.passed).toEqual([{ step: "server", version: "0.1.0" }]);
    expect(reading.stopped).toMatchObject({ step: "key", outcome: "DROPPED" });
  });

  it("says when the key was accepted and could not be stored, whatever the key allows", () => {
    for (const sessions of [["main"], []]) {
      const reading = readCheck(
        check({ code: "UNKNOWN", reached: true, authorized: false, sessions, keyNotSaved: true }),
      );
      expect(reading.passed.map((row) => row.step)).toEqual(["server"]);
      // What went wrong on this Mac is never shown as the server's word.
      expect(reading.stopped).toEqual({ step: "key", outcome: "NOT_SAVED", detail: undefined });
    }
  });

  it("does not guess a failure to store from the sessions alone", () => {
    const reading = readCheck(
      check({ code: "UNKNOWN", reached: true, authorized: false, sessions: ["main"], detail: "RATE_LIMITED" }),
    );
    expect(reading.stopped).toMatchObject({ outcome: "UNKNOWN", detail: "RATE_LIMITED" });
  });

  it("passes the server's own word along only when the app has no sentence of its own", () => {
    expect(readCheck(check({ code: "UNKNOWN", reached: true, detail: "RATE_LIMITED" })).stopped).toEqual({
      step: "key",
      outcome: "UNKNOWN",
      detail: "RATE_LIMITED",
    });
  });
});

describe("how long ago the key was saved", () => {
  const day = 86_400_000;
  it("counts whole days", () => {
    expect(daysSince(1000, 1000 + 3 * day + 5)).toBe(3);
    expect(daysSince(1000, 1000 + day - 1)).toBe(0);
    expect(daysSince(5000, 1000)).toBe(0);
  });
  it("says nothing when it does not know", () => {
    expect(daysSince(undefined, 1000)).toBeNull();
    expect(daysSince(0, 1000)).toBeNull();
  });
});

describe("the same address over TLS", () => {
  it("swaps the scheme and keeps the rest", () => {
    expect(withHttps("http://192.168.0.12:4211")).toBe("https://192.168.0.12:4211");
    expect(withHttps("  HTTP://casa.exemplo.com.br/ravi ")).toBe("https://casa.exemplo.com.br/ravi");
  });
  it("has nothing to offer for an address that is not plain http", () => {
    expect(withHttps("https://ravi.exemplo.com.br")).toBeNull();
    expect(withHttps("ravi.exemplo.com.br")).toBeNull();
  });
});
