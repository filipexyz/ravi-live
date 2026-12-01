import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createAppHandler, type RelayFetch } from "../../src/main/relay.js";

interface Seen {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
  signal?: AbortSignal;
}

function rig(options: { key?: string | null; upstream?: (seen: Seen) => Response | Promise<Response> } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ravi-voice-relay-"));
  writeFileSync(join(dir, "panel.html"), "<!doctype html><title>painel</title>");
  writeFileSync(join(dir, "app.js"), "console.log('oi')");
  const seen: Seen[] = [];
  const fetch: RelayFetch = async (url, init) => {
    // Electron's `net.fetch` reads `file:` addresses; Node's does not, so the test reads the disk.
    if (url.startsWith("file://")) {
      try {
        return new Response(readFileSync(fileURLToPath(url)));
      } catch {
        return new Response(null, { status: 404 });
      }
    }
    const record: Seen = {
      url,
      method: init?.method ?? "GET",
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: init?.body ? Buffer.from(init.body as ArrayBuffer).toString("utf8") : "",
      signal: init?.signal ?? undefined,
    };
    seen.push(record);
    return options.upstream ? options.upstream(record) : Response.json({ ok: true });
  };
  const handler = createAppHandler({
    rendererDir: dir,
    serverUrl: () => "http://127.0.0.1:4211",
    keyFor: async (serverUrl) =>
      serverUrl === "http://127.0.0.1:4211" ? (options.key === undefined ? "rctx_secret" : options.key) : null,
    fetch,
  });
  return { handler, seen };
}

function post(path: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`app://ravi${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer relay", origin: "app://ravi", ...headers },
    body: JSON.stringify(body),
  });
}

describe("relaying to the server", () => {
  it("adds the device key in place of whatever the window sent", async () => {
    const { handler, seen } = rig();
    const response = await handler(
      post("/api/v1/voice/calls/start", { session: "main", mode: "live" }, { "x-ravi-sdk-version": "0.1" }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ url: "http://127.0.0.1:4211/api/v1/voice/calls/start", method: "POST" });
    expect(seen[0]?.headers.authorization).toBe("Bearer rctx_secret");
    expect(seen[0]?.headers["x-ravi-sdk-version"]).toBe("0.1");
    expect(seen[0]?.headers.origin).toBeUndefined();
    expect(JSON.parse(seen[0]?.body ?? "{}")).toEqual({ session: "main", mode: "live" });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("passes the server's own errors through untouched", async () => {
    const body = {
      success: false,
      op: "voice.calls.start",
      exitCode: 1,
      outcome: "failed",
      error: { code: "VOICE_CALL_ACTIVE", message: "x", retryable: false },
    };
    const { handler } = rig({ upstream: () => Response.json(body, { status: 409 }) });
    const response = await handler(post("/api/v1/voice/calls/start", {}));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual(body);
  });

  it("refuses anything that is not a voice command, without calling the server", async () => {
    const { handler, seen } = rig();
    for (const path of [
      "/api/v1/sessions/send",
      "/api/v1/voice/devices/pair",
      "/api/v1/voice/devices/revoke",
      "/api/v1/voice/profiles/update",
    ]) {
      const response = await handler(post(path, {}));
      expect(response.status).toBe(403);
      expect((await response.json()).error.code).toBe("RELAY_REFUSED");
    }
    const get = await handler(new Request("app://ravi/api/v1/voice/calls/list"));
    expect(get.status).toBe(403);
    expect(seen).toEqual([]);
  });

  it("refuses another origin", async () => {
    const { handler, seen } = rig();
    const response = await handler(post("/api/v1/voice/calls/end", { call: "c1" }, { origin: "https://example.com" }));
    expect(response.status).toBe(403);
    expect(seen).toEqual([]);
  });

  it("answers NOT_PAIRED in the server's error shape when no key is saved", async () => {
    const { handler, seen } = rig({ key: null });
    const response = await handler(post("/api/v1/voice/targets/list", {}));
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({
      success: false,
      exitCode: 1,
      outcome: "failed",
      error: { code: "NOT_PAIRED", retryable: false },
    });
    expect(seen).toEqual([]);
  });

  it("answers SERVER_UNREACHABLE when the server is not there", async () => {
    const { handler } = rig({
      upstream: () => {
        throw new TypeError("fetch failed");
      },
    });
    const response = await handler(post("/api/v1/voice/targets/list", {}));
    expect(response.status).toBe(502);
    expect((await response.json()).error).toMatchObject({ code: "SERVER_UNREACHABLE", retryable: true });
  });

  it("streams the call's events as they arrive and lets go of the server when the window stops reading", async () => {
    let push: (text: string) => void = () => undefined;
    let cancelled = false;
    const { handler, seen } = rig({
      upstream: () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              push = (text) => controller.enqueue(new TextEncoder().encode(text));
            },
            cancel() {
              cancelled = true;
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        ),
    });
    const response = await handler(
      new Request("app://ravi/api/v1/_stream/voice/vcall_1?after=3", { headers: { accept: "text/event-stream" } }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    expect(seen[0]?.url).toBe("http://127.0.0.1:4211/api/v1/_stream/voice/vcall_1?after=3");
    expect(seen[0]?.headers.authorization).toBe("Bearer rctx_secret");
    const reader = response.body!.getReader();
    push("event: call.snapshot\ndata: {}\n\n");
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain("call.snapshot");
    push(": ping\n\n");
    expect(new TextDecoder().decode((await reader.read()).value)).toContain("ping");
    await reader.cancel();
    expect(cancelled).toBe(true);
    expect(seen[0]?.signal?.aborted).toBe(true);
  });
});

describe("serving the windows", () => {
  it("serves the built files with a strict content policy on pages", async () => {
    const { handler } = rig();
    const page = await handler(new Request("app://ravi/panel.html"));
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("painel");
    const policy = page.headers.get("content-security-policy") ?? "";
    expect(policy).toContain("default-src 'self'");
    expect(policy).toContain("connect-src 'self'");
    expect(policy).not.toContain("unsafe-eval");
    const script = await handler(new Request("app://ravi/app.js"));
    expect(script.status).toBe(200);
    expect(script.headers.get("x-content-type-options")).toBe("nosniff");
    expect((await handler(new Request("app://ravi/"))).status).toBe(200);
  });

  it("serves nothing outside its folder", async () => {
    const { handler } = rig();
    expect((await handler(new Request("app://ravi/missing.js"))).status).toBe(404);
    expect((await handler(new Request("app://ravi/%2e%2e/%2e%2e/etc/passwd"))).status).toBe(404);
    expect((await handler(new Request("app://ravi/..%2f..%2fetc%2fpasswd"))).status).toBe(404);
    expect((await handler(new Request("app://other/panel.html"))).status).toBe(404);
    expect((await handler(new Request("app://ravi/panel.html", { method: "POST" }))).status).toBe(405);
  });
});
