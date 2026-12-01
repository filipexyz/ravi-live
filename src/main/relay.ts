import { extname, join, normalize, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { APP_HOST, APP_ORIGIN, isRelayedPath } from "../shared/shell.js";

/**
 * Everything the app's windows load comes from one private origin, `app://ravi`, answered here:
 *
 * - the windows' own files, and
 * - `/api/v1/...`, relayed to the person's Ravi server with the device key added on the way.
 *
 * The windows never see the key and never talk to the server directly, so the server needs no
 * cross-origin setup and a window can reach only the handful of voice commands listed in
 * `isRelayedPath`.
 */

export type RelayFetch = (
  url: string,
  init?: RequestInit & { duplex?: "half"; bypassCustomProtocolHandlers?: boolean },
) => Promise<Response>;

export interface RelayDeps {
  /** Folder with the built windows. */
  rendererDir: string;
  /** In development the windows come from the Vite server instead. */
  devServerUrl?: string;
  serverUrl(): string;
  keyFor(serverUrl: string): Promise<string | null>;
  fetch: RelayFetch;
  log?(message: string, detail?: unknown): void;
}

/** A command may wait on the live voice being opened; a stream stays open for the whole call. */
const COMMAND_TIMEOUT_MS = 60_000;

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "media-src 'self' blob: mediastream:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

export function createAppHandler(deps: RelayDeps): (request: Request) => Promise<Response> {
  return async (request) => {
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return new Response("Bad request", { status: 400 });
    }
    if (url.host !== APP_HOST) return new Response("Not found", { status: 404 });
    if (url.pathname.startsWith("/api/")) return relay(deps, request, url);
    if (request.method !== "GET" && request.method !== "HEAD")
      return new Response("Method not allowed", { status: 405 });
    return deps.devServerUrl ? fromDevServer(deps, url) : fromDisk(deps, url);
  };
}

async function relay(deps: RelayDeps, request: Request, url: URL): Promise<Response> {
  const op = url.pathname;
  if (!isRelayedPath(request.method, url.pathname)) {
    return refusal(403, op, "RELAY_REFUSED", "This app does not relay that request.");
  }
  // Only the app's own windows may use the relay.
  const origin = request.headers.get("origin");
  if (origin && origin !== APP_ORIGIN) return refusal(403, op, "RELAY_REFUSED", "Unknown origin.");

  const serverUrl = deps.serverUrl();
  const key = await deps.keyFor(serverUrl);
  if (!key) return refusal(401, op, "NOT_PAIRED", "No device key is saved for this server.");

  const headers = new Headers({ authorization: `Bearer ${key}` });
  for (const name of ["accept", "content-type", "last-event-id", "x-ravi-sdk-version", "x-ravi-registry-hash"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }

  const stream = request.method === "GET" && url.pathname.includes("/_stream/");
  const abort = new AbortController();
  const timer = stream ? null : setTimeout(() => abort.abort(new Error("timeout")), COMMAND_TIMEOUT_MS);
  let upstream: Response;
  try {
    upstream = await deps.fetch(`${serverUrl}${url.pathname}${url.search}`, {
      method: request.method,
      headers,
      ...(request.method === "POST" ? { body: await request.arrayBuffer() } : {}),
      signal: abort.signal,
      redirect: "error",
      // Never loop back into this handler, whatever the address is.
      bypassCustomProtocolHandlers: true,
    });
  } catch (error) {
    if (timer) clearTimeout(timer);
    deps.log?.("relay: the server did not answer", String(error));
    return refusal(502, op, "SERVER_UNREACHABLE", "The Ravi server did not answer.", true);
  }

  const responseHeaders = new Headers({ "cache-control": "no-store" });
  const type = upstream.headers.get("content-type");
  if (type) responseHeaders.set("content-type", type);
  if (!upstream.body) {
    if (timer) clearTimeout(timer);
    return new Response(null, { status: upstream.status, headers: responseHeaders });
  }

  // When the window stops reading (it closed the stream, or went away), let go of the server too.
  const reader = upstream.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          if (timer) clearTimeout(timer);
          controller.close();
        } else {
          controller.enqueue(value);
        }
      } catch (error) {
        if (timer) clearTimeout(timer);
        controller.error(error);
      }
    },
    cancel(reason) {
      if (timer) clearTimeout(timer);
      abort.abort(reason);
      void reader.cancel(reason).catch(() => undefined);
    },
  });
  return new Response(body, { status: upstream.status, headers: responseHeaders });
}

/** Shaped like the server's own errors, so the SDK reports it with its code. */
function refusal(status: number, op: string, code: string, message: string, retryable = false): Response {
  return Response.json(
    { success: false, op, exitCode: 1, outcome: "failed", error: { code, message, retryable } },
    { status, headers: { "cache-control": "no-store" } },
  );
}

async function fromDisk(deps: RelayDeps, url: URL): Promise<Response> {
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return new Response("Bad request", { status: 400 });
  }
  if (pathname === "/" || pathname === "") pathname = "/panel.html";
  const root = normalize(deps.rendererDir);
  const file = normalize(join(root, pathname));
  if (file !== root && !file.startsWith(root + sep)) return new Response("Not found", { status: 404 });
  try {
    const found = await deps.fetch(pathToFileURL(file).toString(), { bypassCustomProtocolHandlers: true });
    if (!found.ok) return new Response("Not found", { status: 404 });
    const headers = new Headers(found.headers);
    headers.set("x-content-type-options", "nosniff");
    if (extname(file) === ".html") {
      headers.set("content-security-policy", CONTENT_SECURITY_POLICY);
      headers.set("cache-control", "no-store");
    }
    return new Response(found.body, { status: 200, headers });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}

async function fromDevServer(deps: RelayDeps, url: URL): Promise<Response> {
  const pathname = url.pathname === "/" ? "/panel.html" : url.pathname;
  try {
    return await deps.fetch(`${deps.devServerUrl}${pathname}${url.search}`, { bypassCustomProtocolHandlers: true });
  } catch (error) {
    return new Response(`The development server is not running: ${String(error)}`, { status: 502 });
  }
}
