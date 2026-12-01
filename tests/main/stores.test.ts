import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkConnection, type Fetcher, findServer, localDaemonAddresses } from "../../src/main/gateway.js";
import { type Cipher, KeyStore } from "../../src/main/secret.js";
import { accelerator, SettingsStore, sanitize } from "../../src/main/settings.js";
import { DEFAULT_SETTINGS } from "../../src/shared/shell.js";

const temp = () => mkdtempSync(join(tmpdir(), "ravi-voice-"));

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

  it("treats a key it cannot decrypt as no key", async () => {
    const dir = temp();
    writeFileSync(
      join(dir, "device-key.json"),
      JSON.stringify({
        v: 1,
        serverUrl: "http://127.0.0.1:4211",
        savedAt: 1,
        hint: "abcd",
        cipher: Buffer.from("garbage").toString("base64"),
      }),
    );
    expect(await new KeyStore(dir, cipher).keyFor("http://127.0.0.1:4211")).toBeNull();
  });
});

function server(routes: Record<string, (init: RequestInit | undefined) => Response>): {
  fetcher: Fetcher;
  calls: string[];
} {
  const calls: string[] = [];
  const fetcher: Fetcher = async (url, init) => {
    calls.push(url);
    const path = new URL(url).pathname;
    const route = routes[path];
    if (!route) throw new TypeError("fetch failed");
    return route(init);
  };
  return { fetcher, calls };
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
    });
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

  it("says when the live voice is not set up, without naming what is missing", async () => {
    const { fetcher } = server({
      "/api/v1/_meta/version": version,
      "/api/v1/voice/targets/list": targets,
      "/api/v1/voice/engines/check": engines(false),
    });
    const check = await checkConnection(fetcher, "http://127.0.0.1:4211", "k");
    expect(check.code).toBe("LIVE_NOT_READY");
    expect(JSON.stringify(check)).not.toContain("VENDOR");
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
