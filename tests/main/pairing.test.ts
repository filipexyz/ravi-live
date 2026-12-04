import { describe, expect, it } from "vitest";
import type { Fetcher } from "../../src/main/gateway.js";
import { checkPairing, forgetDevice, type PairingDeps, pairDevice } from "../../src/main/pairing.js";
import { type AppSettings, DEFAULT_SETTINGS, type Pairing } from "../../src/shared/shell.js";

const GOOD = "rctx_good_9f3a";

interface Rig {
  deps: PairingDeps;
  /** What happened, in order. */
  log: string[];
  stored: { serverUrl: string; key: string } | null;
  settings: AppSettings;
  /** Keys seen by the server, by request path. */
  seen: Array<{ url: string; key: string }>;
}

function rig(options: { stored?: { serverUrl: string; key: string }; saveFails?: boolean } = {}): Rig {
  const built: Rig = {
    log: [],
    stored: options.stored ?? null,
    settings: { ...DEFAULT_SETTINGS },
    seen: [],
    deps: undefined as unknown as PairingDeps,
  };
  const fetcher: Fetcher = async (url, init) => {
    const path = new URL(url).pathname;
    const key = (new Headers(init?.headers).get("authorization") ?? "").replace(/^Bearer /, "");
    built.seen.push({ url, key });
    if (path === "/api/v1/_meta/version") return Response.json({ gateway: "0.1.0" });
    if (key !== GOOD) {
      return Response.json({ error: { code: "AUTH_REQUIRED", message: "no", retryable: false } }, { status: 401 });
    }
    if (path === "/api/v1/voice/targets/list") {
      return Response.json({ targets: [{ sessionName: "main" }, { sessionName: "casa" }], total: 2 });
    }
    if (path === "/api/v1/voice/engines/check") return Response.json({ checks: [{ engine: "live", ready: true }] });
    throw new TypeError("fetch failed");
  };
  built.deps = {
    fetcher,
    keys: {
      save: async (serverUrl, key) => {
        if (options.saveFails) throw new Error("ENCRYPTION_UNAVAILABLE");
        built.log.push(`save:${serverUrl}`);
        built.stored = { serverUrl, key };
      },
      keyFor: async (serverUrl) => (built.stored?.serverUrl === serverUrl ? built.stored.key : null),
      pairing: (serverUrl): Pairing => ({ paired: built.stored?.serverUrl === serverUrl }),
      clear: () => {
        built.log.push("clear");
        built.stored = null;
      },
    },
    settings: {
      get: () => built.settings,
      save: (patch) => {
        built.log.push(`settings:${JSON.stringify(patch)}`);
        built.settings = { ...built.settings, ...patch };
        return built.settings;
      },
    },
    endOpenCalls: async () => {
      // Whatever is open is ended with the key that opened it.
      built.log.push(`end-calls:${built.stored?.key ?? "no key"}`);
    },
  };
  return built;
}

describe("pairing", () => {
  it("keeps the address, the key and a session once the server accepted the key", async () => {
    const built = rig();
    built.settings.session = "casa";
    const check = await pairDevice(built.deps, { serverUrl: " 127.0.0.1:4211/ ", key: ` ${GOOD} ` });
    expect(check).toMatchObject({ code: "OK", authorized: true, sessions: ["main", "casa"] });
    expect(built.stored).toEqual({ serverUrl: "http://127.0.0.1:4211", key: GOOD });
    // The session chosen before is kept when this key may still call it.
    expect(built.settings).toMatchObject({ serverUrl: "http://127.0.0.1:4211", session: "casa" });
  });

  it("falls back to the first session the key may call", async () => {
    const built = rig();
    built.settings.session = "outra";
    await pairDevice(built.deps, { serverUrl: "http://127.0.0.1:4211", key: GOOD });
    expect(built.settings.session).toBe("main");
  });

  it("never lets a refused key replace a pairing that works", async () => {
    const before = { serverUrl: "http://127.0.0.1:4211", key: GOOD };
    const built = rig({ stored: before });
    const check = await pairDevice(built.deps, { serverUrl: "http://127.0.0.1:4211", key: "rctx_typo" });
    expect(check).toMatchObject({ code: "KEY_INVALID", authorized: false });
    expect(built.stored).toEqual(before);
    expect(built.log).toEqual([]);
  });

  it("answers bad input without calling anyone", async () => {
    const built = rig();
    expect((await pairDevice(built.deps, { serverUrl: "file:///etc/passwd", key: GOOD })).code).toBe("BAD_ADDRESS");
    expect((await pairDevice(built.deps, { serverUrl: "http://127.0.0.1:4211", key: "  " })).code).toBe("NO_KEY");
    expect((await pairDevice(built.deps, { serverUrl: "http://127.0.0.1:4211", key: "k".repeat(5000) })).code).toBe(
      "NO_KEY",
    );
    expect((await pairDevice(built.deps, null)).code).toBe("BAD_ADDRESS");
    expect(built.seen).toEqual([]);
  });

  it("takes the key out of the quotes and the unseen marks a chat or a note left around it", async () => {
    const pasted = [
      `\u201c${GOOD}\u201d`,
      `"${GOOD}"`,
      ` '${GOOD}' `,
      `\u2018${GOOD}\u2019\u200b`,
      `\ufeff${GOOD}\u200b\n`,
      `${GOOD.slice(0, 6)}\u200b${GOOD.slice(6)}\u2060`,
    ];
    for (const key of pasted) {
      const built = rig();
      const check = await pairDevice(built.deps, { serverUrl: "http://127.0.0.1:4211", key });
      expect(check.code, JSON.stringify(key)).toBe("OK");
      // What is kept, and what the server was sent, is the key and nothing else.
      expect(built.stored?.key, JSON.stringify(key)).toBe(GOOD);
      expect(built.seen.map((request) => request.key).filter(Boolean)).toEqual([GOOD, GOOD]);
      built.seen.length = 0;
      expect((await checkPairing(built.deps, { serverUrl: "http://127.0.0.1:4211", key })).code).toBe("OK");
    }
    // A quote on one side only is not a wrapping: it is part of what was pasted, and the key is wrong.
    const half = rig();
    expect((await pairDevice(half.deps, { serverUrl: "http://127.0.0.1:4211", key: `"${GOOD}` })).code).toBe(
      "KEY_INVALID",
    );
    expect(
      (await pairDevice(rig().deps, { serverUrl: "http://127.0.0.1:4211", key: "\u201c \u200b\u201d" })).code,
    ).toBe("NO_KEY");
  });

  it("says the key is what is wrong when it holds something no request can carry", async () => {
    const built = rig();
    const check = await pairDevice(built.deps, { serverUrl: "http://127.0.0.1:4211", key: "rctx_good\u2026" });
    // Not "the server stopped answering": the server was never asked about this key.
    expect(check).toMatchObject({ code: "KEY_INVALID", reached: true, authorized: false });
    expect(built.seen.map((request) => request.key)).toEqual([""]);
    expect(built.stored).toBeNull();
    expect(await checkPairing(built.deps, { serverUrl: "http://127.0.0.1:4211", key: "rctx_g\u00f4od" })).toMatchObject(
      {
        code: "KEY_INVALID",
        reached: true,
      },
    );
  });

  it("asks before sending the key in clear to another machine, and stores nothing until then", async () => {
    const built = rig();
    const asked = await pairDevice(built.deps, { serverUrl: "http://192.168.0.10:4211", key: GOOD });
    expect(asked).toMatchObject({ code: "INSECURE_ADDRESS", authorized: false });
    expect(built.seen.map((request) => request.key)).toEqual([""]);
    expect(built.stored).toBeNull();
    // "Yes" must be a real yes.
    await pairDevice(built.deps, { serverUrl: "http://192.168.0.10:4211", key: GOOD, allowInsecure: "true" });
    expect(built.stored).toBeNull();
    const accepted = await pairDevice(built.deps, {
      serverUrl: "http://192.168.0.10:4211",
      key: GOOD,
      allowInsecure: true,
    });
    expect(accepted.code).toBe("OK");
    expect(built.stored).toEqual({ serverUrl: "http://192.168.0.10:4211", key: GOOD });
  });

  it("ends what is open with the old key before the new one takes its place", async () => {
    const built = rig({ stored: { serverUrl: "http://127.0.0.1:4211", key: "rctx_old" } });
    await pairDevice(built.deps, { serverUrl: "http://localhost:4211", key: GOOD });
    expect(built.log).toEqual([
      "end-calls:rctx_old",
      "save:http://localhost:4211",
      'settings:{"serverUrl":"http://localhost:4211","session":"main"}',
    ]);
  });

  it("says so when the key could not be kept, and changes nothing", async () => {
    const built = rig({ saveFails: true });
    const check = await pairDevice(built.deps, { serverUrl: "http://127.0.0.1:4211", key: GOOD });
    expect(check).toMatchObject({ code: "UNKNOWN", authorized: false, keyNotSaved: true });
    // Why it could not be kept is this Mac's business: it does not travel as the server's word.
    expect(check.detail).toBeUndefined();
    expect(JSON.stringify(check)).not.toContain("ENCRYPTION_UNAVAILABLE");
    expect(built.settings).toEqual(DEFAULT_SETTINGS);
  });
});

describe("testing the connection", () => {
  it("uses the stored key for the address it was paired with, and only for that one", async () => {
    const built = rig({ stored: { serverUrl: "http://127.0.0.1:4211", key: GOOD } });
    expect((await checkPairing(built.deps, undefined)).code).toBe("OK");
    built.seen.length = 0;
    // Another address typed in the field: the stored key is not tried there.
    const other = await checkPairing(built.deps, { serverUrl: "https://outro.exemplo.com.br" });
    expect(other.code).toBe("NO_KEY");
    expect(built.seen.map((request) => request.key)).toEqual([""]);
  });

  it("tests a key being typed without storing it, and still asks about clear text", async () => {
    const built = rig();
    expect((await checkPairing(built.deps, { serverUrl: "http://127.0.0.1:4211", key: GOOD })).code).toBe("OK");
    expect((await checkPairing(built.deps, { serverUrl: "http://192.168.0.10:4211", key: GOOD })).code).toBe(
      "INSECURE_ADDRESS",
    );
    expect(built.stored).toBeNull();
    expect(built.log).toEqual([]);
  });

  it("does not ask again about an address the person already accepted when pairing", async () => {
    const built = rig({ stored: { serverUrl: "http://192.168.0.10:4211", key: GOOD } });
    built.settings.serverUrl = "http://192.168.0.10:4211";
    expect((await checkPairing(built.deps, {})).code).toBe("OK");
  });
});

describe("forgetting the key", () => {
  it("ends what is open first: afterwards nothing here could", async () => {
    const built = rig({ stored: { serverUrl: "http://127.0.0.1:4211", key: GOOD } });
    await forgetDevice(built.deps);
    expect(built.log).toEqual([`end-calls:${GOOD}`, "clear"]);
    expect(built.stored).toBeNull();
  });
});
