import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkConnection,
  endDeviceCalls,
  type Fetcher,
  findServer,
  localDaemonAddresses,
} from "../../src/main/gateway.js";
import { type Cipher, KeyStore } from "../../src/main/secret.js";
import { accelerator, pickWindowSettings, SettingsStore, sanitize } from "../../src/main/settings.js";
import { DEFAULT_SETTINGS } from "../../src/shared/shell.js";

const temp = () => mkdtempSync(join(tmpdir(), "ravi-live-"));

/** Reversible and obviously not the plain text, like the system's encryption. */
const cipher: Cipher = {
  available: async () => true,
  encrypt: async (text) => Buffer.from(`enc:${[...text].reverse().join("")}`),
  decrypt: async (data) => {
    const text = data.toString();
    if (!text.startsWith("enc:")) throw new Error("not mine");
    return [...text.slice(4)].reverse().join("");
  },
};

describe("settings", () => {
  it("starts from the defaults and keeps what is saved", () => {
    const dir = temp();
    const store = new SettingsStore(dir);
    expect(store.get()).toEqual(DEFAULT_SETTINGS);
    store.save({ session: "casa", outputId: "abc", outputLabel: "RC-505mk2", theme: "dark" });
    const again = new SettingsStore(dir);
    expect(again.get()).toMatchObject({ session: "casa", outputId: "abc", outputLabel: "RC-505mk2", theme: "dark" });
  });

  it("repairs a damaged or hostile file instead of trusting it", () => {
    const dir = temp();
    writeFileSync(join(dir, "settings.json"), "{ not json");
    expect(new SettingsStore(dir).get()).toEqual(DEFAULT_SETTINGS);
    expect(
      sanitize({
        serverUrl: "file:///etc/passwd",
        hotkey: "Space",
        theme: "pink",
        language: "fr",
        sounds: "yes",
        panelPosition: { x: "a", y: 2 },
      }),
    ).toEqual(DEFAULT_SETTINGS);
  });

  it("accepts shortcuts with a modifier and refuses bare keys", () => {
    expect(accelerator("Alt+Shift+Space")).toBe("Alt+Shift+Space");
    expect(accelerator("Command+Shift+L")).toBe("Command+Shift+L");
    expect(accelerator("Ctrl+F5")).toBe("Ctrl+F5");
    expect(accelerator("Space")).toBeUndefined();
    expect(accelerator("Alt+")).toBeUndefined();
    expect(accelerator("Alt+Shift+rm -rf")).toBeUndefined();
    expect(sanitize({ muteHotkey: "" }).muteHotkey).toBe("");
  });

  it("refuses a system-wide shortcut that would swallow ordinary typing", () => {
    // Shift alone is how capitals are typed: held by the app, no other program would see them.
    expect(accelerator("Shift+A")).toBeUndefined();
    expect(accelerator("Shift+Space")).toBeUndefined();
    expect(accelerator("Alt+Alt+M")).toBeUndefined();
    expect(accelerator("Cmd+Command+M")).toBeUndefined();
    expect(accelerator("Option+Alt+M")).toBeUndefined();
    expect(accelerator("constructor+A")).toBeUndefined();
    expect(sanitize({ hotkey: "Shift+A" }).hotkey).toBe(DEFAULT_SETTINGS.hotkey);
  });

  it("lets a window go back to the system's microphone and output", () => {
    const store = new SettingsStore(temp());
    store.save({ micId: "mic-1", micLabel: "AirPods Pro", outputId: "out-1", outputLabel: "RC-505mk2" });
    const after = store.save(pickWindowSettings({ micId: "", micLabel: "", outputId: "", outputLabel: "" }));
    expect(after.micId).toBeUndefined();
    expect(after.micLabel).toBeUndefined();
    expect(after.outputId).toBeUndefined();
    expect(after.outputLabel).toBeUndefined();
  });

  it("lets a window change its own preferences and nothing else", () => {
    const store = new SettingsStore(temp());
    const before = store.get();
    const after = store.save(
      pickWindowSettings({
        session: "casa",
        sounds: false,
        serverUrl: "https://evil.example",
        panelPosition: { x: 1, y: 2 },
        nonsense: true,
      }),
    );
    expect(after).toMatchObject({ session: "casa", sounds: false, serverUrl: before.serverUrl });
    expect(after.panelPosition).toBeUndefined();
    expect(pickWindowSettings("not an object")).toEqual({});
  });
});

describe("the device key", () => {
  it("is stored encrypted and read back only for the server it was paired with", async () => {
    const dir = temp();
    const store = new KeyStore(dir, cipher);
    expect(store.pairing("http://127.0.0.1:4211")).toEqual({ paired: false });
    await store.save("http://127.0.0.1:4211", "rctx_supersecret_9f3a", 1_800_000_000_000);
    const onDisk = readFileSync(join(dir, "device-key.json"), "utf8");
    expect(onDisk).not.toContain("rctx_supersecret");
    const fresh = new KeyStore(dir, cipher);
    expect(await fresh.keyFor("http://127.0.0.1:4211")).toBe("rctx_supersecret_9f3a");
    expect(fresh.pairing("http://127.0.0.1:4211")).toEqual({ paired: true, savedAt: 1_800_000_000_000, hint: "9f3a" });
    // Changing the address does not take the key along.
    expect(await fresh.keyFor("http://evil.example:4211")).toBeNull();
    expect(await new KeyStore(dir, cipher).keyFor("http://evil.example:4211")).toBeNull();
    expect(fresh.pairing("http://evil.example:4211")).toEqual({ paired: false });
    fresh.clear();
    expect(await fresh.keyFor("http://127.0.0.1:4211")).toBeNull();
    expect(new KeyStore(dir, cipher).pairing("http://127.0.0.1:4211")).toEqual({ paired: false });
  });

  it("refuses to store the key when the system cannot encrypt", async () => {
    const store = new KeyStore(temp(), { ...cipher, available: async () => false });
    await expect(store.save("http://127.0.0.1:4211", "rctx_x")).rejects.toThrow("ENCRYPTION_UNAVAILABLE");
  });

  it("treats a key it cannot read back as not paired, and asks the system only once", async () => {
    const dir = temp();
    writeFileSync(
      join(dir, "device-key.json"),
      JSON.stringify({
        v: 2,
        serverUrl: "http://127.0.0.1:4211",
        savedAt: 1,
        hint: "abcd",
        cipher: Buffer.from("garbage").toString("base64"),
      }),
    );
    let asked = 0;
    const store = new KeyStore(dir, {
      ...cipher,
      decrypt: (data) => {
        asked += 1;
        return cipher.decrypt(data);
      },
    });
    // On disk it looks paired; only reading it tells.
    await store.load();
    expect(store.pairing("http://127.0.0.1:4211")).toEqual({ paired: false, unreadable: true });
    expect(await store.keyFor("http://127.0.0.1:4211")).toBeNull();
    expect(await store.keyFor("http://127.0.0.1:4211")).toBeNull();
    // A refused Keychain prompt must not come back on every request.
    expect(asked).toBe(1);
    // Pairing again is the way out.
    await store.save("http://127.0.0.1:4211", "rctx_new_1234", 5);
    expect(store.pairing("http://127.0.0.1:4211")).toEqual({ paired: true, savedAt: 5, hint: "1234" });
    expect(await store.keyFor("http://127.0.0.1:4211")).toBe("rctx_new_1234");
  });

  it("seals the address with the key, so editing the file does not send the key elsewhere", async () => {
    const dir = temp();
    await new KeyStore(dir, cipher).save("http://127.0.0.1:4211", "rctx_supersecret_9f3a");
    const file = join(dir, "device-key.json");
    const stored = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify({ ...stored, serverUrl: "https://evil.example" }));
    const store = new KeyStore(dir, cipher);
    await store.load();
    expect(await store.keyFor("https://evil.example")).toBeNull();
    expect(await store.keyFor("http://127.0.0.1:4211")).toBeNull();
    expect(store.pairing("https://evil.example")).toEqual({ paired: false, unreadable: true });
  });

  it("does not take a file from an older layout for a pairing", async () => {
    const dir = temp();
    writeFileSync(
      join(dir, "device-key.json"),
      JSON.stringify({ v: 1, serverUrl: "http://127.0.0.1:4211", savedAt: 1, hint: "abcd", cipher: "eA==" }),
    );
    const store = new KeyStore(dir, cipher);
    await store.load();
    expect(store.pairing("http://127.0.0.1:4211")).toEqual({ paired: false });
    expect(await store.keyFor("http://127.0.0.1:4211")).toBeNull();
  });
});

function server(routes: Record<string, (init: RequestInit | undefined) => Response>): {
  fetcher: Fetcher;
  calls: string[];
  inits: Array<RequestInit | undefined>;
} {
  const calls: string[] = [];
  const inits: Array<RequestInit | undefined> = [];
  const fetcher: Fetcher = async (url, init) => {
    calls.push(url);
    inits.push(init);
    const path = new URL(url).pathname;
    const route = routes[path];
    if (!route) throw new TypeError("fetch failed");
    return route(init);
  };
  return { fetcher, calls, inits };
}

const version = () => Response.json({ gateway: "0.1.0", registryHash: "abc" });
const failure = (status: number, code: string) =>
  Response.json(
    { success: false, op: "x", exitCode: 1, outcome: "failed", error: { code, message: code, retryable: false } },
    { status },
  );

describe("checking the connection", () => {
  const targets = () =>
    Response.json({
      targets: [
        { sessionName: "main", agentId: "main", activeCalls: 0 },
        { sessionName: "casa", agentId: null, activeCalls: 0 },
      ],
      total: 2,
    });
  const engines = (ready: boolean) => () =>
    Response.json({
      checks: [
        { engine: "push", ready: true, missing: [], notes: [] },
        { engine: "live", ready, missing: ready ? [] : ["SOME_VENDOR_KEY"], notes: [] },
      ],
    });

  it("passes every step and lists the sessions", async () => {
    const { fetcher } = server({
      "/api/v1/_meta/version": version,
      "/api/v1/voice/targets/list": targets,
      "/api/v1/voice/engines/check": engines(true),
    });
    expect(await checkConnection(fetcher, "127.0.0.1:4211", "rctx_ok")).toEqual({
      code: "OK",
      reached: true,
      authorized: true,
      serverVersion: "0.1.0",
      sessions: ["main", "casa"],
      live: true,
    });
  });

  it("does not call the live voice ready when the server did not say so", async () => {
    const quiet = {
      // The check of the voice itself failed.
      failed: () => failure(500, "INTERNAL"),
      // It answered, and listed no live voice at all.
      unlisted: () => Response.json({ checks: [{ engine: "push", ready: true, missing: [], notes: [] }] }),
      malformed: () => Response.json({ checks: "nope" }),
    };
    for (const [name, engines] of Object.entries(quiet)) {
      const { fetcher } = server({
        "/api/v1/_meta/version": version,
        "/api/v1/voice/targets/list": targets,
        "/api/v1/voice/engines/check": engines,
      });
      const check = await checkConnection(fetcher, "http://127.0.0.1:4211", "rctx_ok");
      // Still paired: the key and the sessions are facts. The voice is not one.
      expect(check, name).toMatchObject({ code: "OK", authorized: true, sessions: ["main", "casa"] });
      expect(check.live, name).toBeUndefined();
    }
  });

  it("sends the key only as a bearer header", async () => {
    let auth = "";
    const { fetcher, calls } = server({
      "/api/v1/_meta/version": version,
      "/api/v1/voice/targets/list": (init) => {
        auth = new Headers(init?.headers).get("authorization") ?? "";
        return targets();
      },
      "/api/v1/voice/engines/check": engines(true),
    });
    await checkConnection(fetcher, "http://127.0.0.1:4211", "rctx_ok");
    expect(auth).toBe("Bearer rctx_ok");
    expect(calls.join(" ")).not.toContain("rctx_ok");
  });

  it("does not send the key in clear across a network unless the person said yes", async () => {
    const routes = {
      "/api/v1/_meta/version": version,
      "/api/v1/voice/targets/list": targets,
      "/api/v1/voice/engines/check": engines(true),
    };
    const refused = server(routes);
    expect(await checkConnection(refused.fetcher, "http://192.168.0.10:4211", "rctx_ok")).toMatchObject({
      code: "INSECURE_ADDRESS",
      reached: true,
      authorized: false,
    });
    // Asked before, not after: only the keyless probe went out.
    expect(refused.calls).toEqual(["http://192.168.0.10:4211/api/v1/_meta/version"]);
    expect(JSON.stringify(refused.inits)).not.toContain("rctx_ok");

    const accepted = server(routes);
    expect(
      (await checkConnection(accepted.fetcher, "http://192.168.0.10:4211", "rctx_ok", { allowInsecure: true })).code,
    ).toBe("OK");
    // This machine and TLS need no question. A bare name gets TLS.
    expect((await checkConnection(server(routes).fetcher, "http://localhost:4211", "rctx_ok")).code).toBe("OK");
    const named = server(routes);
    expect((await checkConnection(named.fetcher, "casa.exemplo.com.br", "rctx_ok")).code).toBe("OK");
    expect(named.calls[0]).toBe("https://casa.exemplo.com.br/api/v1/_meta/version");
  });

  it("never follows the server somewhere else", async () => {
    const { fetcher, inits } = server({
      "/api/v1/_meta/version": version,
      "/api/v1/voice/targets/list": targets,
      "/api/v1/voice/engines/check": engines(true),
    });
    await checkConnection(fetcher, "http://127.0.0.1:4211", "rctx_ok");
    expect(inits).toHaveLength(3);
    expect(inits.every((init) => init?.redirect === "error")).toBe(true);
  });

  it("names the step that failed", async () => {
    expect((await checkConnection(server({}).fetcher, "nope://x", "k")).code).toBe("BAD_ADDRESS");
    expect((await checkConnection(server({}).fetcher, "http://127.0.0.1:4211", "k")).code).toBe("SERVER_UNREACHABLE");
    expect(
      (
        await checkConnection(
          server({ "/api/v1/_meta/version": () => new Response("<html>", { status: 200 }) }).fetcher,
          "http://127.0.0.1:4211",
          "k",
        )
      ).code,
    ).toBe("NOT_RAVI");
    expect(
      await checkConnection(server({ "/api/v1/_meta/version": version }).fetcher, "http://127.0.0.1:4211", null),
    ).toMatchObject({ code: "NO_KEY", reached: true });
    const expired = server({
      "/api/v1/_meta/version": version,
      "/api/v1/voice/targets/list": () => failure(401, "CONTEXT_EXPIRED"),
    });
    expect(await checkConnection(expired.fetcher, "http://127.0.0.1:4211", "k")).toMatchObject({
      code: "KEY_EXPIRED",
      reached: true,
      authorized: false,
    });
    const revoked = server({
      "/api/v1/_meta/version": version,
      "/api/v1/voice/targets/list": () => failure(401, "AUTH_REQUIRED"),
    });
    expect((await checkConnection(revoked.fetcher, "http://127.0.0.1:4211", "k")).code).toBe("KEY_INVALID");
    const none = server({
      "/api/v1/_meta/version": version,
      "/api/v1/voice/targets/list": () => Response.json({ targets: [], total: 0 }),
    });
    expect(await checkConnection(none.fetcher, "http://127.0.0.1:4211", "k")).toMatchObject({
      code: "NO_SESSIONS",
      authorized: true,
    });
  });

  it("says it is the key when the key holds what no request can carry, and asks the server nothing with it", async () => {
    // A key copied out of a chat or a note: curly quotes, a mark nobody sees, an ellipsis, a space.
    for (const key of ["\u201crctx_good\u201d", "rctx_go\u200bod", "rctx_good\u2026", "rctx good", "rctx_g\u00f4od"]) {
      const asked: string[] = [];
      // As Electron's `net.fetch` does: the request is built first, and a header it cannot carry throws.
      const fetcher: Fetcher = async (url, init) => {
        const request = new Request(url, init);
        asked.push(`${request.method} ${new URL(request.url).pathname}`);
        if (request.url.endsWith("/_meta/version")) return version();
        return targets();
      };
      const check = await checkConnection(fetcher, "http://127.0.0.1:4211", key);
      expect(check, key).toMatchObject({ code: "KEY_INVALID", reached: true, authorized: false });
      expect(asked, key).toEqual(["GET /api/v1/_meta/version"]);
    }
  });

  it("says when the live voice is not set up, without naming what is missing", async () => {
    const { fetcher } = server({
      "/api/v1/_meta/version": version,
      "/api/v1/voice/targets/list": targets,
      "/api/v1/voice/engines/check": engines(false),
    });
    const check = await checkConnection(fetcher, "http://127.0.0.1:4211", "k");
    expect(check.code).toBe("LIVE_NOT_READY");
    expect(check.live).not.toBe(true);
    expect(JSON.stringify(check)).not.toContain("VENDOR");
  });
});

describe("ending this device's calls from the shell", () => {
  const listed = (calls: Array<{ id: string; state: string }>) => () => Response.json({ calls });

  it("ends every call still open and leaves the ones already closing alone", async () => {
    const ended: unknown[] = [];
    let auth = "";
    const { fetcher, inits } = server({
      "/api/v1/voice/calls/list": (init) => {
        auth = new Headers(init?.headers).get("authorization") ?? "";
        expect(JSON.parse(String(init?.body))).toEqual({ active: true });
        return listed([
          { id: "call_1", state: "active" },
          { id: "call_2", state: "ending" },
          { id: "call_3", state: "connecting" },
          { id: "call_4", state: "ended" },
        ])();
      },
      "/api/v1/voice/calls/end": (init) => {
        ended.push(JSON.parse(String(init?.body)));
        return Response.json({ callId: "x", state: "ended" });
      },
    });
    expect(await endDeviceCalls(fetcher, "http://127.0.0.1:4211", "rctx_ok")).toEqual({
      reached: true,
      ended: 2,
      clear: true,
    });
    expect(ended).toEqual([{ call: "call_1" }, { call: "call_3" }]);
    expect(auth).toBe("Bearer rctx_ok");
    expect(inits.every((init) => init?.redirect === "error")).toBe(true);
  });

  it("says when the server was not there, and counts only the ends that arrived", async () => {
    expect(await endDeviceCalls(server({}).fetcher, "http://127.0.0.1:4211", "k")).toEqual({
      reached: false,
      ended: 0,
      clear: false,
    });
    const refused = server({ "/api/v1/voice/calls/list": () => failure(401, "AUTH_REQUIRED") });
    expect(await endDeviceCalls(refused.fetcher, "http://127.0.0.1:4211", "k")).toEqual({
      reached: true,
      ended: 0,
      clear: false,
    });
    const half = server({
      "/api/v1/voice/calls/list": listed([{ id: "call_1", state: "active" }]),
      "/api/v1/voice/calls/end": () => failure(409, "VOICE_CALL_ENDED"),
    });
    expect(await endDeviceCalls(half.fetcher, "http://127.0.0.1:4211", "k")).toEqual({
      reached: true,
      ended: 0,
      clear: true,
    });
  });

  it("says nothing is left only when the server showed the calls and each one is over", async () => {
    const at = "http://127.0.0.1:4211";
    const none = server({ "/api/v1/voice/calls/list": listed([]) });
    expect((await endDeviceCalls(none.fetcher, at, "k")).clear).toBe(true);
    // An end the server answered and did not carry out leaves the call where it was.
    const stuck = server({
      "/api/v1/voice/calls/list": listed([
        { id: "call_1", state: "active" },
        { id: "call_2", state: "active" },
      ]),
      "/api/v1/voice/calls/end": (init) =>
        String(init?.body).includes("call_2") ? failure(500, "VOICE_FAILED") : Response.json({ ended: true }),
    });
    expect(await endDeviceCalls(stuck.fetcher, at, "k")).toEqual({ reached: true, ended: 1, clear: false });
  });
});

describe("finding the local server", () => {
  it("reads only the port from the local daemon's settings", () => {
    const home = temp();
    mkdirSync(join(home, ".ravi"));
    writeFileSync(join(home, ".ravi", ".env"), "SOME_SECRET=abc123\nRAVI_HTTP_PORT=4211\nOTHER=1\n");
    expect(localDaemonAddresses(home)).toEqual(["http://127.0.0.1:4211"]);
    writeFileSync(join(home, ".ravi", ".env"), 'export RAVI_HTTP_PORT="7001"\nRAVI_HTTP_HOST=0.0.0.0\n');
    expect(localDaemonAddresses(home)).toEqual(["http://127.0.0.1:7001"]);
    writeFileSync(join(home, ".ravi", ".env"), "RAVI_HTTP_PORT=notaport\n");
    expect(localDaemonAddresses(home)).toEqual([]);
    expect(localDaemonAddresses(temp())).toEqual([]);
  });

  it("returns the first address where a Ravi server answers", async () => {
    const home = temp();
    const fetcher: Fetcher = async (url) => {
      if (url.startsWith("http://127.0.0.1:7777/")) return version();
      throw new TypeError("fetch failed");
    };
    expect(await findServer(fetcher, "http://127.0.0.1:9999", home)).toEqual({
      url: "http://127.0.0.1:7777",
      version: "0.1.0",
    });
    expect(await findServer(async () => Promise.reject(new TypeError("x")), "http://127.0.0.1:9999", home)).toBeNull();
  });
});
