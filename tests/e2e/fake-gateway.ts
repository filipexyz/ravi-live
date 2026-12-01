import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A stand-in for the Ravi gateway's voice door: the same paths, bodies, error shape and event
 * stream the real one has, with the "live voice" answered by whatever `answer` is set to (the
 * tests use a real browser peer, so the media path is real WebRTC).
 */

export interface GatewayEvent {
  callId: string;
  seq: number;
  type: string;
  data: Record<string, unknown>;
  createdAt: number;
}

interface CallRecord {
  id: string;
  sessionName: string;
  state: "active" | "ended";
  endedReason?: string;
  events: GatewayEvent[];
  listeners: Set<(event: GatewayEvent | null) => void>;
  approvals: Map<string, { approvalId: string; version: number; digest: string; text: string }>;
  offers: string[];
}

export interface SeenRequest {
  method: string;
  path: string;
  authorization: string;
  origin: string;
  body: Record<string, unknown>;
}

export class FakeGateway {
  readonly key = "rctx_test_device_key_9f3a";
  readonly expiredKey = "rctx_test_expired_key_0000";
  readonly sessions = ["main", "luis-dm", "casa", "convit-omie"];
  readonly requests: SeenRequest[] = [];
  readonly calls = new Map<string, CallRecord>();
  /** Answers an SDP offer. Tests plug in a real peer. */
  answer: (offer: string, callId: string) => Promise<string> = async () => {
    throw new Error("no answerer");
  };
  /** Refuse the next `calls/start` with this contract error. */
  failNextStart: { status: number; code: string; message: string } | null = null;
  liveReady = true;
  private server: Server | null = null;
  private counter = 0;
  url = "";

  async listen(): Promise<string> {
    this.server = createServer((request, response) => void this.handle(request, response));
    await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this.url;
  }

  async close(): Promise<void> {
    for (const call of this.calls.values()) for (const listener of call.listeners) listener(null);
    this.server?.closeAllConnections();
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
  }

  /** The newest call. */
  get call(): CallRecord {
    const call = [...this.calls.values()].pop();
    if (!call) throw new Error("no call was opened");
    return call;
  }

  emit(type: string, data: Record<string, unknown> = {}, call: CallRecord = this.call): GatewayEvent {
    const event: GatewayEvent = { callId: call.id, seq: call.events.length + 1, type, data, createdAt: Date.now() };
    call.events.push(event);
    if (type === "turn.approval_requested") {
      call.approvals.set(String(data.approvalId), {
        approvalId: String(data.approvalId),
        version: Number(data.version ?? 1),
        digest: String(data.digest ?? ""),
        text: String(data.text ?? ""),
      });
    }
    if (type === "turn.approval_resolved") call.approvals.delete(String(data.approvalId));
    for (const listener of [...call.listeners]) listener(event);
    return event;
  }

  /** A call this device has open with nobody on it: what an app killed mid-call leaves behind. */
  openCall(session: string): string {
    const id = `vcall_${++this.counter}`;
    this.calls.set(id, {
      id,
      sessionName: session,
      state: "active",
      events: [],
      listeners: new Set(),
      approvals: new Map(),
      offers: [],
    });
    return id;
  }

  /** The server ends the call (a cap, a restart, the provider hanging up). */
  endCall(reason: string, call: CallRecord = this.call): void {
    if (call.state === "ended") return;
    call.state = "ended";
    call.endedReason = reason;
    this.emit("call.ended", { reason, usage: { engineSeconds: 12, estimatedCostUsd: 0.01 } }, call);
    for (const listener of [...call.listeners]) listener(null);
  }

  /** Cuts every open event stream without ending anything, like a network blip. */
  dropStreams(): void {
    for (const call of this.calls.values()) for (const listener of [...call.listeners]) listener(null);
  }

  requestsTo(path: string): SeenRequest[] {
    return this.requests.filter((request) => request.path === path);
  }

  // -------------------------------------------------------------------------

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", this.url);
    const path = url.pathname;
    try {
      if (request.method === "GET" && path === "/api/v1/_meta/version") {
        return json(response, 200, { gateway: "0.1.0", registryHash: "test" });
      }
      if (request.method === "GET" && path === "/provider.html") {
        response.writeHead(200, { "content-type": "text/html" });
        response.end("<!doctype html><title>provider</title>");
        return;
      }
      const authorization = String(request.headers.authorization ?? "");
      if (request.method === "GET" && path.startsWith("/api/v1/_stream/voice/")) {
        this.requests.push({
          method: "GET",
          path,
          authorization,
          origin: String(request.headers.origin ?? ""),
          body: {},
        });
        const denied = this.authorize(authorization, "sdk.stream");
        if (denied) return json(response, denied.status, denied.body);
        return this.stream(
          response,
          decodeURIComponent(path.split("/").pop() ?? ""),
          Number(url.searchParams.get("after") ?? 0),
        );
      }
      if (request.method !== "POST" || !path.startsWith("/api/v1/voice/")) {
        return json(response, 404, fail("gateway", "NOT_FOUND", "no such route"));
      }
      const body = await readBody(request);
      this.requests.push({ method: "POST", path, authorization, origin: String(request.headers.origin ?? ""), body });
      const op = path.replace("/api/v1/", "").replace(/\//g, ".");
      const denied = this.authorize(authorization, op);
      if (denied) return json(response, denied.status, denied.body);
      const result = await this.command(op, body);
      return json(response, result.status, result.body);
    } catch (error) {
      json(response, 500, fail("gateway", "INTERNAL", String(error)));
    }
  }

  private authorize(authorization: string, op: string): { status: number; body: unknown } | null {
    if (authorization === `Bearer ${this.key}`) return null;
    if (authorization === `Bearer ${this.expiredKey}`)
      return { status: 401, body: fail(op, "CONTEXT_EXPIRED", "The context key expired.") };
    return { status: 401, body: fail(op, "AUTH_REQUIRED", "A valid context key is required.") };
  }

  private async command(op: string, body: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
    const ok = (value: unknown) => ({ status: 200, body: value });
    const callOf = () => this.calls.get(String(body.call ?? ""));
    switch (op) {
      case "voice.targets.list":
        return ok({
          targets: this.sessions.map((sessionName) => ({
            sessionName,
            agentId: sessionName === "casa" ? "casa" : "main",
            activeCalls: [...this.calls.values()].filter(
              (call) => call.sessionName === sessionName && call.state === "active",
            ).length,
          })),
          total: this.sessions.length,
          pagination: { limit: 200, offset: 0, returned: this.sessions.length, total: this.sessions.length },
        });
      case "voice.profiles.list":
        return ok({
          profiles: [
            {
              id: "default",
              label: "Default",
              mode: "push",
              language: "pt",
              delivery: "speak",
              allowGuests: false,
              maxCallMinutes: 30,
              maxCallCostUsd: 2,
              maxDailyCostUsd: 10,
              createdAt: 1,
              updatedAt: 1,
            },
          ],
          total: 1,
          pagination: { limit: 50, offset: 0, returned: 1, total: 1 },
        });
      case "voice.engines.check":
        return ok({
          checks: [
            { engine: "push", ready: true, missing: [], notes: [] },
            { engine: "live", ready: this.liveReady, missing: this.liveReady ? [] : ["VENDOR_KEY"], notes: [] },
          ],
        });
      case "voice.calls.start": {
        const session = String(body.session ?? "");
        if (!this.sessions.includes(session))
          return { status: 403, body: fail(op, "VOICE_SESSION_FORBIDDEN", "This device may not call that session.") };
        if (body.mode !== "live")
          return { status: 400, body: fail(op, "USAGE_ERROR", "the test gateway only opens live calls") };
        if (this.failNextStart) {
          const failure = this.failNextStart;
          this.failNextStart = null;
          return { status: failure.status, body: fail(op, failure.code, failure.message) };
        }
        const open = [...this.calls.values()].find((call) => call.sessionName === session && call.state === "active");
        if (open) return { status: 409, body: fail(op, "VOICE_CALL_ACTIVE", `A call is already open on ${session}.`) };
        const id = `vcall_${++this.counter}`;
        const call: CallRecord = {
          id,
          sessionName: session,
          state: "active",
          events: [],
          listeners: new Set(),
          approvals: new Map(),
          offers: [],
        };
        const offer = String(body.offer ?? "");
        call.offers.push(offer);
        let sdpAnswer: string;
        try {
          sdpAnswer = await this.answer(offer, id);
        } catch (error) {
          return {
            status: 502,
            body: fail(op, "VOICE_FAILED", `live session create failed (500): ${String(error).slice(0, 40)}`),
          };
        }
        this.calls.set(id, call);
        return ok({
          callId: id,
          sessionName: session,
          mode: "live",
          profileId: "default",
          state: "active",
          connectionKind: "webrtc",
          sdpAnswer,
          roomUrl: null,
          roomToken: null,
          lastSeq: 0,
          capabilities: { bargeIn: true, streamingAudio: true, exactSpeech: false, serverAudio: false, needs: [] },
        });
      }
      case "voice.calls.connect": {
        const call = callOf();
        if (!call) return { status: 404, body: fail(op, "VOICE_CALL_NOT_FOUND", "No such call.") };
        if (call.state === "ended") return { status: 409, body: fail(op, "VOICE_CALL_ENDED", "The call has ended.") };
        const offer = String(body.offer ?? "");
        call.offers.push(offer);
        return ok({
          callId: call.id,
          connectionKind: "webrtc",
          sdpAnswer: await this.answer(offer, call.id),
          roomUrl: null,
          roomToken: null,
          lastSeq: call.events.length,
        });
      }
      case "voice.calls.end": {
        const call = callOf();
        if (!call) return { status: 404, body: fail(op, "VOICE_CALL_NOT_FOUND", "No such call.") };
        this.endCall("ended", call);
        return ok({ callId: call.id, ended: true });
      }
      case "voice.calls.list":
        return ok({
          calls: [...this.calls.values()]
            .filter((call) => !body.active || call.state === "active")
            .map((call) => callSummary(call)),
          total: this.calls.size,
          pagination: { limit: 50, offset: 0, returned: this.calls.size, total: this.calls.size },
        });
      case "voice.calls.show": {
        const call = callOf();
        if (!call) return { status: 404, body: fail(op, "VOICE_CALL_NOT_FOUND", "No such call.") };
        return ok({
          call: callSummary(call),
          lastSeq: call.events.length,
          openApprovals: [...call.approvals.values()],
          turns: [],
        });
      }
      case "voice.calls.silence":
        return ok({ callId: String(body.call), silenced: true });
      case "voice.calls.cancel-turn": {
        const call = callOf();
        if (!call) return { status: 404, body: fail(op, "VOICE_CALL_NOT_FOUND", "No such call.") };
        this.emit("work.state", { turnId: String(body.turn), state: "cancelled" }, call);
        return ok({ callId: call.id, turnId: String(body.turn), cancelRequested: true });
      }
      case "voice.calls.approve":
      case "voice.calls.deny": {
        const call = callOf();
        const approval = call?.approvals.get(String(body.approval ?? ""));
        if (!call || !approval)
          return { status: 409, body: fail(op, "VOICE_APPROVAL_NOT_OPEN", "That request is no longer open.") };
        if (op === "voice.calls.approve") {
          if (body.execute !== true)
            return { status: 200, body: { ...fail(op, "DRY_RUN", "dry run"), exitCode: 3, outcome: "blocked" } };
          if (String(body.version) !== String(approval.version) || body.digest !== approval.digest) {
            return { status: 409, body: fail(op, "VOICE_APPROVAL_MISMATCH", "The request changed.") };
          }
        }
        const decision = op === "voice.calls.approve" ? "approved" : "rejected";
        this.emit("turn.approval_resolved", { approvalId: approval.approvalId, decision }, call);
        return ok({ callId: call.id, approvalId: approval.approvalId, decision });
      }
      default:
        return { status: 404, body: fail(op, "NOT_FOUND", "no such command") };
    }
  }

  private stream(response: ServerResponse, callId: string, after: number): void {
    response.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    const write = (event: string, data: unknown) =>
      response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    const call = this.calls.get(callId);
    if (!call) {
      write("end", { type: "stream.end", reason: "not_found", callId });
      response.end();
      return;
    }
    write("message", {
      callId,
      seq: 0,
      type: "call.snapshot",
      data: { call: callSummary(call), lastSeq: call.events.length, openApprovals: [...call.approvals.values()] },
      createdAt: Date.now(),
    });
    for (const event of call.events) if (event.seq > after) write("message", event);
    if (call.state === "ended") {
      response.end();
      return;
    }
    const ping = setInterval(() => response.write(": ping\n\n"), 15_000);
    const listener = (event: GatewayEvent | null) => {
      if (event) return void write("message", event);
      clearInterval(ping);
      call.listeners.delete(listener);
      response.end();
    };
    call.listeners.add(listener);
    response.on("close", () => {
      clearInterval(ping);
      call.listeners.delete(listener);
    });
  }
}

function callSummary(call: CallRecord) {
  return {
    id: call.id,
    sessionName: call.sessionName,
    state: call.state,
    ...(call.endedReason ? { endedReason: call.endedReason } : {}),
    mode: "live",
    engine: "live",
    connectionKind: "webrtc",
    profileId: "default",
    agentState: "listening",
    speaker: { id: "device_test", kind: "device", label: "Mac" },
    usage: { audioInSeconds: 0, audioOutSeconds: 0, charactersSpoken: 0, engineSeconds: 0, estimatedCostUsd: 0 },
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
  };
}

function fail(op: string, code: string, message: string) {
  return { success: false, op, exitCode: 1, outcome: "failed", error: { code, message, retryable: false } };
}

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  try {
    return text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
