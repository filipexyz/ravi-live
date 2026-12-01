import { describe, expect, it } from "vitest";
import { type CallAction, reduce, type VoiceEventLike } from "../../src/core/reduce.js";
import {
  activeTurns,
  type CallView,
  currentTurn,
  emptyCall,
  latestResult,
  openApprovals,
  runningTool,
} from "../../src/core/view.js";

const T0 = 1_800_000_000_000;

function run(actions: CallAction[], from: CallView = emptyCall()): CallView {
  return actions.reduce(reduce, from);
}

/** Never reset: every call in this file starts at seq 0 and only ever sees larger numbers. */
let seq = 0;
function ev(type: string, data: Record<string, unknown> = {}, at = T0): CallAction {
  seq += 1;
  const event: VoiceEventLike = { callId: "call_1", seq, type, data, createdAt: at };
  return { type: "event", event, at };
}

function liveCall(): CallView {
  return run([
    { type: "start", session: "main", at: T0 },
    { type: "step", step: "offer" },
    { type: "step", step: "server" },
    { type: "opened", callId: "call_1", profileId: "default", lastSeq: 0, at: T0 },
    {
      type: "event",
      event: { seq: 0, type: "call.snapshot", data: { call: { usage: {} }, openApprovals: [] } },
      at: T0,
    },
    { type: "step", step: "media" },
    { type: "live" },
  ]);
}

const APPROVAL_TEXT =
  "📋 *Permissão solicitada*\n\nEnviar mensagem no WhatsApp para Marina Duarte: 'Confirmado, quinta às 15h na sala 2. Levo o contrato revisado.'\n\n_Reaja com 👍 ou ❤️ pra aprovar, ou responda pra rejeitar._";

describe("opening a call", () => {
  it("walks the steps and goes live", () => {
    const starting = run([{ type: "start", session: "main", at: T0 }]);
    expect(starting.phase).toBe("starting");
    expect(starting.step).toBe("mic");
    const view = liveCall();
    expect(view.phase).toBe("live");
    expect(view.step).toBeUndefined();
    expect(view.callId).toBe("call_1");
    expect(view.startedAt).toBe(T0);
    expect(view.link).toBe("connected");
    expect(view.streamUp).toBe(true);
  });

  it("drops everything from the call before", () => {
    const old = run([ev("user.transcript", { text: "oi" })], liveCall());
    const fresh = reduce(old, { type: "start", session: "casa", at: T0 + 1 });
    expect(fresh.captions).toEqual([]);
    expect(fresh.session).toBe("casa");
    expect(fresh.lastSeq).toBe(0);
  });

  it("shows a failure with its code", () => {
    const view = run([
      { type: "start", session: "main", at: T0 },
      { type: "failed", code: "MIC_DENIED", at: T0 + 5 },
    ]);
    expect(view.phase).toBe("failed");
    expect(view.failure).toEqual({ code: "MIC_DENIED", detail: undefined, at: T0 + 5 });
  });

  it("treats a call the server ended before the voice connected as one that never opened", () => {
    const view = run([
      { type: "start", session: "main", at: T0 },
      { type: "opened", callId: "call_1", lastSeq: 0, at: T0 },
      ev("call.ended", { reason: "engine_not_ready" }, T0 + 900),
    ]);
    expect(view.phase).toBe("failed");
    expect(view.failure?.code).toBe("ENGINE_NOT_READY");
    expect(view.failure?.detail).toBe("engine_not_ready");
  });
});

describe("the two lanes", () => {
  it("keeps the conversation and the work apart through one delegated turn", () => {
    const view = run(
      [
        ev("user.transcript", { text: "Ravi, o que eu tenho na quinta?", turnId: "t1" }, T0 + 1000),
        ev("work.state", { turnId: "t1", state: "queued" }, T0 + 1010),
        ev("turn.accepted", { turnId: "t1", sessionName: "main", text: "O que eu tenho na quinta?" }, T0 + 1020),
        ev("agent.state", { state: "thinking" }, T0 + 1030),
        ev("agent.transcript", { text: "Deixa eu olhar tua agenda.", source: "live" }, T0 + 1500),
        ev("work.state", { turnId: "t1", state: "running" }, T0 + 2000),
        ev("work.tool", { turnId: "t1", phase: "started", name: "mcp__calendar__list_events" }, T0 + 2100),
        ev("work.tool", { turnId: "t1", phase: "completed", name: "mcp__calendar__list_events" }, T0 + 5100),
        ev("work.tool", { turnId: "t1", phase: "started", name: "Read" }, T0 + 5200),
        ev("work.tool", { turnId: "t1", phase: "completed", name: "Read" }, T0 + 6200),
        ev("work.tool", { turnId: "t1", phase: "started", name: "mcp__whatsapp__search" }, T0 + 6300),
      ],
      liveCall(),
    );

    expect(view.captions.map((line) => [line.who, line.text])).toEqual([
      ["you", "Ravi, o que eu tenho na quinta?"],
      ["ravi", "Deixa eu olhar tua agenda."],
    ]);
    expect(view.captions[0]?.turnId).toBe("t1");

    const turn = currentTurn(view)!;
    expect(turn.id).toBe("t1");
    expect(turn.state).toBe("running");
    expect(turn.request).toBe("O que eu tenho na quinta?");
    expect(turn.accepted).toBe(true);
    expect(turn.queuedAt).toBe(T0 + 1010);
    expect(turn.startedAt).toBe(T0 + 2000);
    expect(turn.tools.map((step) => [step.name, step.endedAt !== undefined])).toEqual([
      ["mcp__calendar__list_events", true],
      ["Read", true],
      ["mcp__whatsapp__search", false],
    ]);
    expect(runningTool(turn)?.name).toBe("mcp__whatsapp__search");
  });

  it("puts the result on the turn and only what was really said in the captions", () => {
    const view = run(
      [
        ev("work.state", { turnId: "t1", state: "running" }, T0 + 1000),
        ev("work.tool", { turnId: "t1", phase: "started", name: "Bash" }, T0 + 1100),
        ev("work.state", { turnId: "t1", state: "done" }, T0 + 9000),
        ev(
          "turn.completed",
          {
            turnId: "t1",
            spokenText: "Quinta tu tens três compromissos.",
            fullText: "Quinta, 3 de dezembro:\n• 10:00 Revisão",
          },
          T0 + 9010,
        ),
        ev("agent.transcript", { text: "Quinta tu tens três compromissos.", turnId: "t1" }, T0 + 9020),
        ev("agent.state", { state: "listening" }, T0 + 9030),
        ev(
          "agent.transcript",
          { text: "Quinta tu tens três compromissos, e a Marina já está confirmada.", source: "live" },
          T0 + 11000,
        ),
      ],
      liveCall(),
    );
    const turn = latestResult(view)!;
    expect(turn.state).toBe("done");
    expect(turn.endedAt).toBe(T0 + 9000);
    expect(turn.fullText).toContain("10:00 Revisão");
    expect(turn.spokenText).toBe("Quinta tu tens três compromissos.");
    // The tool left open by a turn that finished is closed with it.
    expect(turn.tools[0]?.endedAt).toBe(T0 + 9000);
    expect(activeTurns(view)).toEqual([]);
    expect(view.captions.map((line) => line.text)).toEqual([
      "Quinta tu tens três compromissos, e a Marina já está confirmada.",
    ]);
  });

  it("makes no work out of something that was only said", () => {
    // A spoken "cancela": the server sends the transcript with a turn id and never creates that turn.
    const view = run(
      [
        ev("work.state", { turnId: "t1", state: "running" }, T0 + 1000),
        ev("user.transcript", { text: "cancela", turnId: "t2" }, T0 + 4000),
        ev("work.state", { turnId: "t1", state: "cancelled", actor: "dev_1" }, T0 + 4010),
      ],
      liveCall(),
    );
    expect(view.turns.map((turn) => [turn.id, turn.state])).toEqual([["t1", "cancelled"]]);
    expect(view.captions.map((line) => line.text)).toEqual(["cancela"]);
    expect(activeTurns(view)).toEqual([]);
  });

  it("names waiting work by what was asked, before the session accepts it", () => {
    const view = run(
      [
        // Live speech arrives untagged; the tagged form only comes when it was not on screen yet.
        ev("user.transcript", { text: "E confirma com a Marina às três.", source: "live" }, T0 + 1000),
        ev("work.state", { turnId: "t1", state: "queued" }, T0 + 1300),
        ev("user.transcript", { text: "Depois me lembra do Rafa.", turnId: "t2" }, T0 + 9000),
        ev("work.state", { turnId: "t2", state: "queued" }, T0 + 9010),
        ev("user.transcript", { text: "alô?", source: "live" }, T0 + 90_000),
        ev("work.state", { turnId: "t3", state: "queued" }, T0 + 150_000),
      ],
      liveCall(),
    );
    expect(view.turns.map((turn) => turn.request)).toEqual([
      "E confirma com a Marina às três.",
      "Depois me lembra do Rafa.",
      "",
    ]);
    expect(view.turns.every((turn) => !turn.accepted)).toBe(true);
  });

  it("orders active work: running first, then queued", () => {
    const view = run(
      [
        ev("work.state", { turnId: "t1", state: "queued" }),
        ev("work.state", { turnId: "t2", state: "queued" }),
        ev("work.state", { turnId: "t2", state: "running" }),
      ],
      liveCall(),
    );
    expect(activeTurns(view).map((turn) => turn.id)).toEqual(["t2", "t1"]);
  });

  it("never reopens a finished turn on a late event", () => {
    const view = run(
      [
        ev("work.state", { turnId: "t1", state: "running" }),
        ev("work.state", { turnId: "t1", state: "cancelled" }),
        ev("work.state", { turnId: "t1", state: "running" }),
      ],
      liveCall(),
    );
    expect(view.turns[0]?.state).toBe("cancelled");
  });

  it("marks a turn that timed out", () => {
    const view = run(
      [
        ev("work.state", { turnId: "t1", state: "running" }),
        ev("error", { code: "VOICE_TURN_TIMEOUT", turnId: "t1" }),
        ev("work.state", { turnId: "t1", state: "failed" }),
      ],
      liveCall(),
    );
    expect(view.turns[0]).toMatchObject({ state: "failed", errorCode: "VOICE_TURN_TIMEOUT" });
    expect(view.notice).toBeUndefined();
  });

  it("closes overlapping tools by name", () => {
    const view = run(
      [
        ev("work.tool", { turnId: "t1", phase: "started", name: "Read" }, T0 + 1),
        ev("work.tool", { turnId: "t1", phase: "started", name: "Grep" }, T0 + 2),
        ev("work.tool", { turnId: "t1", phase: "completed", name: "Grep" }, T0 + 3),
      ],
      liveCall(),
    );
    expect(view.turns[0]?.tools.map((step) => step.endedAt)).toEqual([undefined, T0 + 3]);
  });

  it("does not repeat a caption that arrives twice in a row", () => {
    const view = run(
      [
        ev("agent.transcript", { text: "Pronto.", source: "live" }, T0 + 100),
        ev("agent.transcript", { text: "Pronto.", source: "live" }, T0 + 400),
        ev("agent.transcript", { text: "Pronto.", source: "live" }, T0 + 9000),
      ],
      liveCall(),
    );
    expect(view.captions).toHaveLength(2);
  });

  it("keeps a bounded number of captions", () => {
    let view = liveCall();
    for (let i = 0; i < 80; i++) view = reduce(view, ev("user.transcript", { text: `linha ${i}` }, T0 + i * 2000));
    expect(view.captions).toHaveLength(60);
    expect(view.captions[0]?.text).toBe("linha 20");
    expect(new Set(view.captions.map((line) => line.id)).size).toBe(60);
  });
});

describe("approvals", () => {
  const requested = () =>
    ev("turn.approval_requested", {
      approvalId: "ap_1",
      version: 1,
      digest: "sha256:abc",
      text: APPROVAL_TEXT,
      type: "permission",
      expiresAt: T0 + 300_000,
    });

  it("shows the request without the chat framing and keeps what the server checks", () => {
    const view = run([requested()], liveCall());
    const [approval] = openApprovals(view);
    expect(approval).toMatchObject({
      id: "ap_1",
      version: 1,
      digest: "sha256:abc",
      title: "Permissão solicitada",
      kind: "permission",
      expiresAt: T0 + 300_000,
      status: "open",
    });
    expect(approval?.text).toBe(
      "Enviar mensagem no WhatsApp para Marina Duarte: 'Confirmado, quinta às 15h na sala 2. Levo o contrato revisado.'",
    );
  });

  it("goes through sending to approved, and back to open when the request fails", () => {
    const sending = run([requested(), { type: "approval-sending", approvalId: "ap_1", choice: "approve" }], liveCall());
    expect(openApprovals(sending)[0]).toMatchObject({ status: "sending", sending: "approve" });
    const reopened = reduce(sending, { type: "approval-reopen", approvalId: "ap_1" });
    expect(openApprovals(reopened)[0]).toMatchObject({ status: "open", sending: undefined });
    const approved = reduce(sending, ev("turn.approval_resolved", { approvalId: "ap_1", decision: "approved" }));
    expect(openApprovals(approved)).toEqual([]);
    expect(approved.approvals[0]?.status).toBe("approved");
    // A late timer cannot reopen a resolved request.
    expect(reduce(approved, { type: "approval-reopen", approvalId: "ap_1" }).approvals[0]?.status).toBe("approved");
  });

  it.each([
    ["rejected", "rejected"],
    ["expired", "expired"],
  ])("resolves as %s", (decision, status) => {
    const view = run([requested(), ev("turn.approval_resolved", { approvalId: "ap_1", decision })], liveCall());
    expect(view.approvals[0]?.status).toBe(status);
  });

  it("restores open requests from a snapshot without duplicating them", () => {
    const snapshot: CallAction = {
      type: "event",
      at: T0 + 50,
      event: {
        seq: 0,
        type: "call.snapshot",
        data: {
          call: { usage: { engineSeconds: 12, estimatedCostUsd: 0.01 } },
          openApprovals: [{ approvalId: "ap_1", version: 2, digest: "sha256:def", text: "Rodar bun test" }],
        },
      },
    };
    const first = run([snapshot], liveCall());
    expect(openApprovals(first)).toHaveLength(1);
    expect(first.usage).toEqual({ engineSeconds: 12, costUsd: 0.01 });
    const again = run([snapshot], first);
    expect(openApprovals(again)).toHaveLength(1);
    expect(openApprovals(again)[0]).toMatchObject({ version: 2, digest: "sha256:def", text: "Rodar bun test" });
  });

  it("learns what a snapshot does not say when the request itself is replayed", () => {
    const snapshot: CallAction = {
      type: "event",
      at: T0 + 50,
      event: {
        seq: 0,
        type: "call.snapshot",
        data: { openApprovals: [{ approvalId: "ap_1", version: 1, digest: "d", text: "Rodar bun test" }] },
      },
    };
    const restored = run([snapshot], liveCall());
    expect(openApprovals(restored)[0]?.requestedSeq).toBeUndefined();
    const replayed = run(
      [ev("turn.approval_requested", { approvalId: "ap_1", version: 1, digest: "d", text: "x", type: "tool" })],
      restored,
    );
    expect(openApprovals(replayed)).toHaveLength(1);
    expect(openApprovals(replayed)[0]).toMatchObject({ kind: "tool", requestedSeq: replayed.lastSeq });
  });
});

describe("the stream", () => {
  it("drops events it already applied when the stream reconnects", () => {
    const base = run([ev("user.transcript", { text: "oi" }, T0 + 10)], liveCall());
    const replay: CallAction = {
      type: "event",
      at: T0 + 20,
      event: { seq: base.lastSeq, type: "user.transcript", data: { text: "oi de novo" } },
    };
    expect(reduce(base, replay)).toBe(base);
  });

  it("marks the stream down on the kit's own error and up again on the next event", () => {
    const base = liveCall();
    const dropped = reduce(base, {
      type: "event",
      at: T0,
      event: { seq: base.lastSeq, type: "error", data: { code: "STREAM_DROPPED" } },
    });
    expect(dropped.streamUp).toBe(false);
    expect(dropped.notice).toBeUndefined();
    const back = reduce(dropped, ev("usage", { engineSeconds: 30, estimatedCostUsd: 0.025 }));
    expect(back.streamUp).toBe(true);
    expect(back.usage).toEqual({ engineSeconds: 30, costUsd: 0.025 });
  });

  it("surfaces a problem the server reports as a notice with a stable code", () => {
    const view = run(
      [ev("error", { code: "VOICE_LIMIT_REACHED", limit: "call_minutes", message: "limit" })],
      liveCall(),
    );
    expect(view.notice).toMatchObject({ code: "VOICE_LIMIT_REACHED", detail: "call_minutes" });
  });

  it("never lets the live voice's own words into what the screen shows", () => {
    const warned = reduce(liveCall(), { type: "notice", code: "AUDIO_BLOCKED", at: T0 });
    const view = run(
      [
        ev("error", {
          code: "VOICE_LIVE_ERROR",
          message: "GPT-Live error: rate_limit_exceeded",
          providerCode: "rate_limit_exceeded",
          providerType: "invalid_request_error",
        }),
        ev("error", { code: "VOICE_GUEST_FORBIDDEN", message: "Guest speech ignored." }),
      ],
      warned,
    );
    expect(view.notice?.code).toBe("AUDIO_BLOCKED");
    expect(JSON.stringify(view)).not.toMatch(/GPT|rate_limit|Guest/);
  });
});

describe("two clocks", () => {
  /** An event the server stamped `skew` away from this Mac's clock, that took `late` ms to get here. */
  const stamped = (type: string, data: Record<string, unknown>, at: number, skew: number, late = 0): CallAction => {
    seq += 1;
    return { type: "event", event: { callId: "call_1", seq, type, data, createdAt: at - late - skew }, at };
  };

  for (const skew of [10_000, -10_000]) {
    it(`puts what happened on this clock when the server's is ${skew > 0 ? "behind" : "ahead"}`, () => {
      const view = run(
        [
          stamped("user.transcript", { text: "o que eu tenho na quinta?" }, T0 + 1000, skew),
          stamped("work.state", { turnId: "t1", state: "running" }, T0 + 2000, skew),
          stamped("work.tool", { turnId: "t1", phase: "started", name: "Read" }, T0 + 3000, skew),
          stamped("work.state", { turnId: "t1", state: "done" }, T0 + 9000, skew),
        ],
        liveCall(),
      );
      expect(view.clockSkew).toBe(skew);
      expect(view.captions[0]?.at).toBe(T0 + 1000);
      expect(view.turns[0]).toMatchObject({ startedAt: T0 + 2000, endedAt: T0 + 9000 });
      expect(view.turns[0]?.tools[0]).toMatchObject({ startedAt: T0 + 3000, endedAt: T0 + 9000 });
    });

    it(`counts a request's deadline and reading time on this clock, server ${skew > 0 ? "behind" : "ahead"}`, () => {
      const view = run(
        [
          stamped("user.transcript", { text: "manda" }, T0 + 1000, skew),
          stamped(
            "turn.approval_requested",
            { approvalId: "ap_1", version: 1, digest: "sha256:abc", text: "Enviar", expiresAt: T0 + 302_000 - skew },
            T0 + 2000,
            skew,
            400,
          ),
        ],
        liveCall(),
      );
      const [approval] = openApprovals(view);
      // Five minutes from when the server asked, which was 400 ms before it got here.
      expect(approval?.expiresAt).toBe(T0 + 302_000);
      // The time to read it starts when it reached this screen.
      expect(approval?.receivedAt).toBe(T0 + 2000);
    });
  }

  it("never lets a late event widen the difference, nor place itself in the future", () => {
    const view = run(
      [
        stamped("user.transcript", { text: "um" }, T0 + 1000, 6000),
        // Held up for three seconds on the way.
        stamped("agent.transcript", { text: "dois" }, T0 + 5000, 6000, 3000),
      ],
      liveCall(),
    );
    expect(view.clockSkew).toBe(6000);
    expect(view.captions.map((caption) => caption.at)).toEqual([T0 + 1000, T0 + 2000]);
  });

  it("learns the difference from a snapshot too, before it reads the deadlines in it", () => {
    const view = reduce(liveCall(), {
      type: "event",
      at: T0 + 500,
      event: {
        seq: 0,
        type: "call.snapshot",
        createdAt: T0 + 500 - 8000,
        data: {
          call: { usage: {} },
          openApprovals: [{ approvalId: "ap_9", version: 1, digest: "sha256:x", text: "Enviar", expiresAt: T0 }],
        },
      },
    });
    expect(openApprovals(view)[0]?.expiresAt).toBe(T0 + 8000);
  });
});

describe("the end", () => {
  it("ends with the server's reason and final usage, and leaves the work visible", () => {
    const view = run(
      [
        ev("work.state", { turnId: "t1", state: "running" }, T0 + 1000),
        ev("call.ended", { reason: "limit", usage: { engineSeconds: 1800, estimatedCostUsd: 1.5 } }, T0 + 1_800_000),
      ],
      liveCall(),
    );
    expect(view.phase).toBe("ended");
    expect(view.endReason).toBe("limit");
    expect(view.endedAt).toBe(T0 + 1_800_000);
    expect(view.usage.costUsd).toBe(1.5);
    expect(view.streamUp).toBe(false);
    // Hanging up is not the end of the work: the turn is still shown as running.
    expect(currentTurn(view)?.state).toBe("running");
  });

  it("keeps what the session took and drops what was only waiting when the call ends", () => {
    const view = run(
      [
        ev("work.state", { turnId: "t1", state: "queued" }, T0 + 1000),
        ev("turn.accepted", { turnId: "t1", text: "primeiro" }, T0 + 1010),
        ev("work.state", { turnId: "t2", state: "queued" }, T0 + 2000),
        ev("work.state", { turnId: "t3", state: "queued" }, T0 + 3000),
        ev("work.state", { turnId: "t1", state: "running" }, T0 + 3500),
        { type: "ended-locally", reason: "ended", at: T0 + 5000 },
      ],
      liveCall(),
    );
    expect(view.turns.map((turn) => [turn.id, turn.state])).toEqual([
      ["t1", "running"],
      ["t2", "cancelled"],
      ["t3", "cancelled"],
    ]);
    expect(view.turns[1]?.endedAt).toBe(T0 + 5000);
    expect(activeTurns(view).map((turn) => turn.id)).toEqual(["t1"]);
  });

  it("ends locally once and ignores a second ending", () => {
    const ended = reduce(liveCall(), { type: "ended-locally", reason: "ended", at: T0 + 5000 });
    expect(ended.phase).toBe("ended");
    const again = reduce(ended, { type: "ended-locally", reason: "connection_lost", at: T0 + 9000 });
    expect(again).toBe(ended);
  });

  it("reconnects only from a live call and comes back live", () => {
    const view = liveCall();
    const reconnecting = run([{ type: "reconnecting" }, { type: "link", link: "lost" }], view);
    expect(reconnecting.phase).toBe("reconnecting");
    expect(reduce(reconnecting, { type: "live" })).toMatchObject({ phase: "live", link: "connected" });
    const ended = reduce(view, { type: "ended-locally", reason: "ended", at: T0 });
    expect(reduce(ended, { type: "reconnecting" })).toBe(ended);
    expect(reduce(ended, { type: "live" })).toBe(ended);
  });

  it("resets to idle keeping the session", () => {
    const ended = reduce(liveCall(), { type: "ended-locally", reason: "ended", at: T0 });
    expect(reduce(ended, { type: "reset" })).toEqual(emptyCall("main"));
  });
});
