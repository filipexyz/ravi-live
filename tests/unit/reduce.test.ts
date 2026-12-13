import { describe, expect, it } from "vitest";
import { type CallAction, reduce, type VoiceEventLike } from "../../src/core/reduce.js";
import {
  activeTurns,
  answersOut,
  approvalKey,
  type CallView,
  currentTurn,
  emptyCall,
  latestResult,
  olderFirst,
  openApprovals,
  runningTool,
  takenTurns,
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

  it("says when the server replaced what an open request asks, and not when it only repeated it", () => {
    const first = run([requested()], liveCall());
    const [before] = openApprovals(first);
    expect(before?.changedAt).toBeUndefined();
    // A snapshot after a reconnect repeats the same request: nothing changed for whoever is reading it.
    const repeated = reduce(first, {
      type: "event",
      at: T0 + 900,
      event: {
        seq: 0,
        type: "call.snapshot",
        data: { openApprovals: [{ approvalId: "ap_1", version: 1, digest: "sha256:abc", text: APPROVAL_TEXT }] },
      },
    });
    expect(openApprovals(repeated)[0]?.changedAt).toBeUndefined();
    expect(approvalKey(openApprovals(repeated)[0]!)).toBe(approvalKey(before!));

    // The session changed its mind about what it wants to send: same request, other words.
    const changed = reduce(repeated, {
      type: "event",
      at: T0 + 5000,
      event: {
        seq: 0,
        type: "call.snapshot",
        data: {
          openApprovals: [
            { approvalId: "ap_1", version: 2, digest: "sha256:def", text: "Enviar o contrato para todos@empresa.com" },
          ],
        },
      },
    });
    const [after] = openApprovals(changed);
    expect(after).toMatchObject({ version: 2, digest: "sha256:def", text: "Enviar o contrato para todos@empresa.com" });
    expect(after?.changedAt).toBe(T0 + 5000);
    // It is the same place in the queue, and another thing to read.
    expect(after?.receivedAt).toBe(before?.receivedAt);
    expect(approvalKey(after!)).not.toBe(approvalKey(before!));
  });

  it("counts a change of words alone, with the version and the digest as they were", () => {
    const first = run([requested()], liveCall());
    const changed = reduce(
      first,
      ev(
        "turn.approval_requested",
        { approvalId: "ap_1", version: 1, digest: "sha256:abc", text: "Apagar a pasta Documentos" },
        T0 + 7000,
      ),
    );
    expect(openApprovals(changed)[0]?.changedAt).toBe(T0 + 7000);
    expect(approvalKey(openApprovals(changed)[0]!)).not.toBe(approvalKey(openApprovals(first)[0]!));
  });

  it("keeps who asked when the request came through another agent", () => {
    const view = run(
      [
        ev("turn.approval_requested", {
          approvalId: "ap_2",
          version: 1,
          digest: "d",
          text: "📋 *Plano pendente* (de _dev_)\n\n1. Rodar a migração\n\n_Reaja com 👍 pra aprovar._",
        }),
      ],
      liveCall(),
    );
    expect(openApprovals(view)[0]).toMatchObject({ title: "Plano pendente", from: "dev", text: "1. Rodar a migração" });
  });

  it("takes the oldest of a snapshot's requests first, though the server lists the newest first", () => {
    const view = reduce(liveCall(), {
      type: "event",
      at: T0 + 50,
      event: {
        seq: 0,
        type: "call.snapshot",
        data: {
          openApprovals: [
            { approvalId: "ap_new", version: 1, digest: "n", text: "Rodar o deploy", expiresAt: T0 + 300_000 },
            { approvalId: "ap_old", version: 1, digest: "o", text: "Rodar os testes", expiresAt: T0 + 200_000 },
          ],
        },
      },
    });
    expect(view.approvals.map((item) => item.id)).toEqual(["ap_old", "ap_new"]);
    expect(
      openApprovals(view)
        .slice()
        .reverse()
        .sort(olderFirst)
        .map((item) => item.id),
    ).toEqual(["ap_old", "ap_new"]);
  });

  it("orders requests that arrived together by their place in the stream", () => {
    const at = T0 + 100;
    const a = { id: "a", version: 1, digest: "", title: "", text: "", receivedAt: at, status: "open" as const };
    expect(
      [
        { ...a, id: "late", requestedSeq: 9 },
        { ...a, id: "early", requestedSeq: 4 },
      ].sort(olderFirst)[0]?.id,
    ).toBe("early");
    expect(
      [
        { ...a, id: "new", receivedAt: at + 1 },
        { ...a, id: "old" },
      ].sort(olderFirst)[0]?.id,
    ).toBe("old");
  });

  it("calls an answer that was on its way when the call ended sent, neither answered nor unanswered", () => {
    const sending = run([requested(), { type: "approval-sending", approvalId: "ap_1", choice: "approve" }], liveCall());
    const ended = reduce(sending, { type: "ended-locally", reason: "ended", at: T0 + 9000, byYou: true });
    expect(ended.approvals[0]).toMatchObject({ status: "sent", sending: "approve" });
    expect(openApprovals(ended)).toEqual([]);
    // The timer of the call that is over cannot offer it again.
    expect(reduce(ended, { type: "approval-reopen", approvalId: "ap_1" }).approvals[0]?.status).toBe("sent");
  });

  it("takes the server's answer to a request also after the call ended", () => {
    const sending = run([requested(), { type: "approval-sending", approvalId: "ap_1", choice: "approve" }], liveCall());
    const ended = reduce(sending, { type: "ended-locally", reason: "ended", at: T0 + 9000, byYou: true });
    const answered = reduce(ended, {
      type: "approval-answered",
      callId: "call_1",
      approvalId: "ap_1",
      decision: "approved",
    });
    expect(answered.approvals[0]).toMatchObject({ status: "approved", sending: undefined });
    // During the call too, without waiting for the stream to say it.
    const live = reduce(sending, {
      type: "approval-answered",
      callId: "call_1",
      approvalId: "ap_1",
      decision: "rejected",
    });
    expect(live.approvals[0]?.status).toBe("rejected");
    // Never the answer of another call.
    const other = reduce(ended, {
      type: "approval-answered",
      callId: "call_0",
      approvalId: "ap_1",
      decision: "approved",
    });
    expect(other).toBe(ended);
  });

  it("puts a request back as unanswered when the server refused the answer after the call ended", () => {
    const sending = run([requested(), { type: "approval-sending", approvalId: "ap_1", choice: "deny" }], liveCall());
    const ended = reduce(sending, { type: "ended-locally", reason: "ended", at: T0 + 9000, byYou: true });
    const refused = reduce(ended, { type: "approval-reopen", approvalId: "ap_1", callId: "call_1" });
    expect(refused.approvals[0]).toMatchObject({ status: "open", sending: undefined });
    expect(reduce(ended, { type: "approval-reopen", approvalId: "ap_1", callId: "call_0" })).toBe(ended);
  });

  it("keeps that an answer is out when nothing came back about it, and calls it sent if the call ends first", () => {
    const sending = run([requested(), { type: "approval-sending", approvalId: "ap_1", choice: "approve" }], liveCall());
    // The server had not decided, or its reply was lost: the request is offered again.
    const again = reduce(sending, { type: "approval-reopen", approvalId: "ap_1" });
    expect(openApprovals(again)[0]).toMatchObject({ status: "open", sending: undefined, unconfirmed: "approve" });
    // Not "left unanswered": an approval went out and may have counted.
    const hungUp = reduce(again, { type: "ended-locally", reason: "ended", at: T0 + 20_000, byYou: true });
    expect(hungUp.approvals[0]).toMatchObject({ status: "sent", sending: "approve" });
    expect(openApprovals(hungUp)).toEqual([]);
    const cut = reduce(again, ev("call.ended", { reason: "limit" }, T0 + 20_000));
    expect(cut.approvals[0]).toMatchObject({ status: "sent", sending: "approve" });

    // A second answer the server refuses after the end does not undo the first, which is still out.
    const twice = reduce(again, { type: "approval-sending", approvalId: "ap_1", choice: "approve" });
    const over = reduce(twice, { type: "ended-locally", reason: "ended", at: T0 + 20_000, byYou: true });
    const refused = reduce(over, { type: "approval-reopen", approvalId: "ap_1", callId: "call_1" });
    expect(refused.approvals[0]).toMatchObject({ status: "sent", sending: "approve" });

    // An answer the server refused outright is not out: the request was left unanswered.
    const no = reduce(sending, { type: "approval-reopen", approvalId: "ap_1", callId: "call_1" });
    expect(openApprovals(no)[0]?.unconfirmed).toBeUndefined();
    expect(reduce(no, { type: "ended-locally", reason: "ended", at: T0 + 20_000 }).approvals[0]?.status).toBe("open");
  });

  it("forgets an answer that is out when the server replaces the words it answered", () => {
    const again = run(
      [
        requested(),
        { type: "approval-sending", approvalId: "ap_1", choice: "approve" },
        { type: "approval-reopen", approvalId: "ap_1" },
        ev("turn.approval_requested", {
          approvalId: "ap_1",
          version: 2,
          digest: "sha256:def",
          text: "Enviar mensagem no WhatsApp para Mariana Duarte",
          type: "permission",
          expiresAt: T0 + 300_000,
        }),
      ],
      liveCall(),
    );
    expect(openApprovals(again)[0]?.version).toBe(2);
    expect(openApprovals(again)[0]?.unconfirmed).toBeUndefined();
    // The yes was to what the request said before: these words nobody answered.
    const ended = reduce(again, { type: "ended-locally", reason: "ended", at: T0 + 20_000, byYou: true });
    expect(ended.approvals[0]?.status).toBe("open");
  });

  it("closes a request the server said was no longer open when the answer got there after the end", () => {
    const sending = run([requested(), { type: "approval-sending", approvalId: "ap_1", choice: "approve" }], liveCall());
    const ended = reduce(sending, { type: "ended-locally", reason: "ended", at: T0 + 9000, byYou: true });
    const gone = reduce(ended, { type: "approval-gone", approvalId: "ap_1", callId: "call_1" });
    // Neither waiting to expire nor possibly approved: the server said what it was.
    expect(gone.approvals[0]).toMatchObject({ status: "gone", sending: "approve" });
    expect(openApprovals(gone)).toEqual([]);
    expect(reduce(ended, { type: "approval-gone", approvalId: "ap_1", callId: "call_0" })).toBe(ended);
    // During the call the stream says what became of the request.
    expect(reduce(sending, { type: "approval-gone", approvalId: "ap_1", callId: "call_1" })).toBe(sending);
  });

  it("keeps what the server said of a request no longer open during the call, when the call ends before the stream says more", () => {
    const sending = run([requested(), { type: "approval-sending", approvalId: "ap_1", choice: "approve" }], liveCall());
    const refusal: CallAction = { type: "approval-reopen", approvalId: "ap_1", callId: "call_1", closed: true };
    // During the call the stream says what became of the request: until it does, it stays on screen.
    const told = reduce(sending, refusal);
    expect(openApprovals(told)[0]).toMatchObject({ status: "open", sending: undefined, closed: "approve" });
    expect(reduce(sending, { ...refusal, callId: "call_0" })).toBe(sending);
    // Any other refusal leaves the request as open as it was: left unanswered, it expires by itself.
    const refused = reduce(sending, { ...refusal, closed: false });
    expect(reduce(refused, { type: "ended-locally", reason: "ended", at: T0 + 20_000 }).approvals[0]?.status).toBe(
      "open",
    );
    // The stream was down and the call ends: not "left unanswered, it expires by itself".
    const hungUp = reduce(told, { type: "ended-locally", reason: "ended", at: T0 + 20_000, byYou: true });
    expect(hungUp.approvals[0]).toMatchObject({ status: "gone", sending: "approve" });
    expect(openApprovals(hungUp)).toEqual([]);
    const cut = reduce(told, ev("call.ended", { reason: "limit" }, T0 + 20_000));
    expect(cut.approvals[0]).toMatchObject({ status: "gone", sending: "approve" });
    // The stream did say: that is what became of it.
    const resolved = reduce(told, ev("turn.approval_resolved", { approvalId: "ap_1", decision: "expired" }));
    expect(reduce(resolved, { type: "ended-locally", reason: "ended", at: T0 + 20_000 }).approvals[0]?.status).toBe(
      "expired",
    );

    // Words the server replaced afterwards are another request, which nobody answered.
    const replaced = reduce(
      told,
      ev("turn.approval_requested", {
        approvalId: "ap_1",
        version: 2,
        digest: "sha256:def",
        text: "Enviar mensagem no WhatsApp para Mariana Duarte",
        expiresAt: T0 + 300_000,
      }),
    );
    expect(openApprovals(replaced)[0]?.closed).toBeUndefined();
    expect(reduce(replaced, { type: "ended-locally", reason: "ended", at: T0 + 20_000 }).approvals[0]?.status).toBe(
      "open",
    );
  });

  it("still says an earlier answer is out when a later one found the request no longer open", () => {
    const out = run(
      [
        requested(),
        { type: "approval-sending", approvalId: "ap_1", choice: "approve" },
        { type: "approval-reopen", approvalId: "ap_1" },
        { type: "approval-sending", approvalId: "ap_1", choice: "deny" },
      ],
      liveCall(),
    );
    // The yes got no word back and may be why the request was closed when the no got there.
    const during = reduce(out, { type: "approval-reopen", approvalId: "ap_1", callId: "call_1", closed: true });
    const hungUp = reduce(during, { type: "ended-locally", reason: "ended", at: T0 + 20_000, byYou: true });
    expect(hungUp.approvals[0]).toMatchObject({ status: "sent", sending: "approve" });
    const ended = reduce(out, { type: "ended-locally", reason: "ended", at: T0 + 20_000, byYou: true });
    const after = reduce(ended, { type: "approval-gone", approvalId: "ap_1", callId: "call_1" });
    expect(after.approvals[0]).toMatchObject({ status: "sent", sending: "approve" });
    expect(answersOut(after.approvals[0]!)).toBe("approve");
  });

  it("keeps both answers when a yes and a no left with no word back on either", () => {
    const open = run([requested()], liveCall());
    const hangUp: CallAction = { type: "ended-locally", reason: "ended", at: T0 + 20_000, byYou: true };
    const unanswered = (view: CallView, choice: "approve" | "deny") =>
      run(
        [
          { type: "approval-sending", approvalId: "ap_1", choice },
          { type: "approval-reopen", approvalId: "ap_1" },
        ],
        view,
      );

    for (const [first, second] of [
      ["approve", "deny"],
      ["deny", "approve"],
    ] as const) {
      const one = unanswered(open, first);
      // Both got no reply, then the end. The server keeps the first that reaches it, whichever that was.
      const two = unanswered(one, second);
      expect(openApprovals(two)[0]).toMatchObject({ status: "open", unconfirmed: "both" });
      const hungUp = reduce(two, hangUp);
      expect(hungUp.approvals[0]?.status).toBe("sent");
      expect(answersOut(hungUp.approvals[0]!)).toBe("both");

      // The second still on its way when the call drops.
      const flying = reduce(one, { type: "approval-sending", approvalId: "ap_1", choice: second });
      const cut = reduce(flying, { type: "ended-locally", reason: "connection_lost", at: T0 + 20_000 });
      expect(cut.approvals[0]?.status).toBe("sent");
      expect(answersOut(cut.approvals[0]!)).toBe("both");
      // The server refuses that one after the end: only the first is still out.
      const refused = reduce(cut, { type: "approval-reopen", approvalId: "ap_1", callId: "call_1" });
      expect(refused.approvals[0]?.status).toBe("sent");
      expect(answersOut(refused.approvals[0]!)).toBe(first);
      // Or it answers it: that is the answer.
      const answered = reduce(cut, {
        type: "approval-answered",
        callId: "call_1",
        approvalId: "ap_1",
        decision: "rejected",
      });
      expect(answered.approvals[0]?.status).toBe("rejected");

      // A third answer the server refuses after the end undoes neither of the two.
      const third = reduce(reduce(two, { type: "approval-sending", approvalId: "ap_1", choice: second }), hangUp);
      const stillBoth = reduce(third, { type: "approval-reopen", approvalId: "ap_1", callId: "call_1" });
      expect(stillBoth.approvals[0]?.status).toBe("sent");
      expect(answersOut(stillBoth.approvals[0]!)).toBe("both");
    }

    // The same answer twice is one answer.
    const same = reduce(unanswered(unanswered(open, "approve"), "approve"), hangUp);
    expect(same.approvals[0]).toMatchObject({ status: "sent", sending: "approve" });
    expect(answersOut(same.approvals[0]!)).toBe("approve");
  });

  it("takes back that no confirmation came once the request has its answer", () => {
    const out = run(
      [
        requested(),
        { type: "approval-sending", approvalId: "ap_1", choice: "approve" },
        { type: "approval-reopen", approvalId: "ap_1" },
        { type: "notice", code: "APPROVAL_UNCONFIRMED", detail: "ap_1", at: T0 },
      ],
      liveCall(),
    );
    expect(out.notice?.code).toBe("APPROVAL_UNCONFIRMED");
    const byStream = reduce(out, ev("turn.approval_resolved", { approvalId: "ap_1", decision: "approved" }));
    expect(byStream.approvals[0]?.status).toBe("approved");
    expect(byStream.notice).toBeUndefined();
    const byReply = reduce(out, {
      type: "approval-answered",
      callId: "call_1",
      approvalId: "ap_1",
      decision: "rejected",
    });
    expect(byReply.notice).toBeUndefined();

    // The answer of another request confirms nothing about this one.
    const other = reduce(out, ev("turn.approval_resolved", { approvalId: "ap_2", decision: "approved" }));
    expect(other.notice?.code).toBe("APPROVAL_UNCONFIRMED");
    // And another notice is still to be read.
    const blocked = reduce(out, { type: "notice", code: "AUDIO_BLOCKED", at: T0 });
    const stays = reduce(blocked, ev("turn.approval_resolved", { approvalId: "ap_1", decision: "approved" }));
    expect(stays.notice?.code).toBe("AUDIO_BLOCKED");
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

  it("does not believe one late event after a quiet half minute, and believes a difference that lasts", () => {
    const expires = T0 + 302_000;
    const asked = run(
      [
        stamped(
          "turn.approval_requested",
          { approvalId: "ap_1", version: 1, digest: "sha256:abc", text: "Enviar", expiresAt: expires - 2000 },
          T0 + 1000,
          2000,
        ),
      ],
      liveCall(),
    );
    expect(openApprovals(asked)[0]?.expiresAt).toBe(expires);
    const usage = { engineSeconds: 5, estimatedCostUsd: 0.01 };
    // Forty seconds with nothing, then one event held up for five: the request has no more time than it had.
    const late = run([stamped("usage", usage, T0 + 41_000, 2000, 5000)], asked);
    expect(late.clockSkew).toBe(2000);
    expect(openApprovals(late)[0]?.expiresAt).toBe(expires);
    // Nor a burst of them, as a replay brings after the stream comes back.
    const burst = run(
      [stamped("usage", usage, T0 + 41_500, 2000, 4500), stamped("usage", usage, T0 + 42_000, 2000, 4000)],
      late,
    );
    expect(burst.clockSkew).toBe(2000);
    expect(openApprovals(burst)[0]?.expiresAt).toBe(expires);

    // A clock that was set five seconds forward keeps saying so: readings seconds apart agree.
    const first = run([stamped("usage", usage, T0 + 41_000, 7000)], asked);
    expect(first.clockSkew).toBe(2000);
    const set = run([stamped("usage", usage, T0 + 44_000, 7000)], first);
    expect(set.clockSkew).toBe(7000);
    expect(openApprovals(set)[0]?.expiresAt).toBe(expires + 5000);
    // One set back is believed at once: showing less time than there is lets no late yes through.
    const back = run([stamped("usage", usage, T0 + 41_000, -3000)], asked);
    expect(back.clockSkew).toBe(-3000);
    expect(openApprovals(back)[0]?.expiresAt).toBe(expires - 5000);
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

  it("follows this Mac's clock when it is set forward in the middle of a call", () => {
    const before = run(
      [
        stamped("user.transcript", { text: "um" }, T0 + 1000, 2000),
        stamped("work.state", { turnId: "t1", state: "running" }, T0 + 2000, 2000),
      ],
      liveCall(),
    );
    expect(before.clockSkew).toBe(2000);
    // The clock was corrected by a minute: every moment from now on is a minute further from the server's.
    const step = 60_000;
    const after = run(
      [
        stamped("work.tool", { turnId: "t1", phase: "started", name: "Read" }, T0 + step + 10_000, 2000 + step),
        stamped("work.tool", { turnId: "t1", phase: "completed", name: "Read" }, T0 + step + 25_000, 2000 + step),
        stamped("work.tool", { turnId: "t1", phase: "started", name: "Bash" }, T0 + step + 41_000, 2000 + step),
        stamped("user.transcript", { text: "e agora?" }, T0 + step + 42_000, 2000 + step),
      ],
      before,
    );
    expect(after.clockSkew).toBe(2000 + step);
    // What happens now is placed now, not a minute ago.
    expect(after.captions.at(-1)?.at).toBe(T0 + step + 42_000);
    expect(after.turns[0]?.tools.at(-1)?.startedAt).toBe(T0 + step + 41_000);
  });

  it("follows this Mac's clock when it is set back", () => {
    const before = run([stamped("user.transcript", { text: "um" }, T0 + 50_000, 2000)], liveCall());
    const after = run([stamped("user.transcript", { text: "dois" }, T0 + 1000, -47_000)], before);
    expect(after.clockSkew).toBe(-47_000);
    expect(after.clockSamples).toHaveLength(1);
    expect(after.captions.at(-1)?.at).toBe(T0 + 1000);
  });

  it("learns nothing from a stamp that is not a moment", () => {
    for (const createdAt of [Number.NaN, Number.POSITIVE_INFINITY, -5, 0]) {
      seq += 1;
      const view = reduce(liveCall(), {
        type: "event",
        at: T0 + 1000,
        event: { callId: "call_1", seq, type: "user.transcript", data: { text: "oi" }, createdAt },
      });
      expect(view.clockSkew).toBeUndefined();
      expect(view.captions[0]?.at).toBe(T0 + 1000);
    }
  });

  it("moves an open request's deadline when a faster event shows the clocks closer", () => {
    const expires = T0 + 302_000;
    const asked = run(
      [
        // The first event of the call was held up for three seconds: the difference looks three seconds wider.
        stamped(
          "turn.approval_requested",
          { approvalId: "ap_1", version: 1, digest: "sha256:abc", text: "Enviar", expiresAt: expires - 10_000 },
          T0 + 5000,
          10_000,
          3000,
        ),
      ],
      liveCall(),
    );
    expect(asked.clockSkew).toBe(13_000);
    expect(openApprovals(asked)[0]?.expiresAt).toBe(expires + 3000);
    const learnt = run([stamped("usage", { engineSeconds: 5, estimatedCostUsd: 0.01 }, T0 + 6000, 10_000)], asked);
    expect(learnt.clockSkew).toBe(10_000);
    // Without this the countdown would let a hold begin three seconds after the server stopped waiting.
    expect(openApprovals(learnt)[0]?.expiresAt).toBe(expires);
    expect(openApprovals(learnt)[0]?.serverExpiresAt).toBe(expires - 10_000);
  });
});

describe("news from the stream", () => {
  it("remembers when the stream last brought anything", () => {
    const base = liveCall();
    expect(base.lastEventAt).toBe(T0);
    const heard = reduce(base, ev("usage", { engineSeconds: 1, estimatedCostUsd: 0 }, T0 + 4000));
    expect(heard.lastEventAt).toBe(T0 + 4000);
    // What the app does by itself is not news from the session.
    const local = run(
      [
        { type: "link", link: "unstable" },
        { type: "reconnecting" },
        { type: "muted", muted: true },
        {
          type: "event",
          at: T0 + 9000,
          event: { seq: heard.lastSeq, type: "error", data: { code: "STREAM_DROPPED" } },
        },
      ],
      heard,
    );
    expect(local.lastEventAt).toBe(T0 + 4000);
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

  it("drops what was only waiting when the server itself ends the call", () => {
    const view = run(
      [
        ev("work.state", { turnId: "t1", state: "queued" }, T0 + 1000),
        ev("call.ended", { reason: "limit" }, T0 + 5000),
      ],
      liveCall(),
    );
    expect(view.turns[0]).toMatchObject({ state: "cancelled", endedAt: T0 + 5000 });
  });

  it("does not say what happened to waiting work when the end has not reached the server", () => {
    const queued = run(
      [
        ev("work.state", { turnId: "t1", state: "queued" }, T0 + 1000),
        ev("turn.accepted", { turnId: "t1", text: "primeiro" }, T0 + 1010),
        ev("work.state", { turnId: "t2", state: "queued" }, T0 + 2000),
      ],
      liveCall(),
    );
    // The link was lost for good: the server still holds the call, and may hand the queue to the session.
    const ended = reduce(queued, {
      type: "ended-locally",
      reason: "connection_lost",
      at: T0 + 5000,
      unconfirmed: true,
    });
    expect(ended.phase).toBe("ended");
    expect(ended.turns.map((turn) => [turn.id, turn.state])).toEqual([
      ["t1", "queued"],
      ["t2", "queued"],
    ]);
    // Only what the session took is known to go on.
    expect(takenTurns(ended).map((turn) => turn.id)).toEqual(["t1"]);

    // The end reached the server after all: from then on it is a fact.
    const confirmed = reduce(ended, { type: "end-confirmed", callId: "call_1" });
    expect(confirmed.turns.map((turn) => [turn.id, turn.state])).toEqual([
      ["t1", "queued"],
      ["t2", "cancelled"],
    ]);
    expect(confirmed.turns[1]?.endedAt).toBe(T0 + 5000);
    expect(reduce(ended, { type: "end-confirmed", callId: "call_0" })).toBe(ended);
    expect(reduce(queued, { type: "end-confirmed", callId: "call_1" })).toBe(queued);
  });

  it("does not say waiting work was dropped when its news of the queue was old at the end", () => {
    const blind = run(
      [
        ev("work.state", { turnId: "t1", state: "queued" }, T0 + 1000),
        ev("turn.accepted", { turnId: "t1", text: "primeiro" }, T0 + 1010),
        ev("work.state", { turnId: "t2", state: "queued" }, T0 + 2000),
        // The stream goes down. From here the session may take the second request unseen.
        {
          type: "event",
          event: { seq: seq, type: "error", data: { code: "STREAM_DROPPED" } },
          at: T0 + 3000,
        },
      ],
      liveCall(),
    );
    expect(blind.streamUp).toBe(false);
    const queued = [
      ["t1", "queued"],
      ["t2", "queued"],
    ];
    // The server is found to have ended the call, a minute later.
    const found = reduce(blind, { type: "ended-locally", reason: "limit", at: T0 + 63_000 });
    expect(found.phase).toBe("ended");
    expect(found.turns.map((turn) => [turn.id, turn.state])).toEqual(queued);
    // A hang-up, and the end reaching the server: what it dropped is what it had then, not what was last seen.
    const hungUp = reduce(blind, {
      type: "ended-locally",
      reason: "ended",
      at: T0 + 63_000,
      byYou: true,
      unconfirmed: true,
    });
    const confirmed = reduce(hungUp, { type: "end-confirmed", callId: "call_1" });
    expect(confirmed.turns.map((turn) => [turn.id, turn.state])).toEqual(queued);

    // The end told on the stream itself comes after all the news before it: then it is a fact.
    const told = reduce(blind, ev("call.ended", { reason: "limit" }, T0 + 63_000));
    expect(told.turns.map((turn) => [turn.id, turn.state])).toEqual([
      ["t1", "queued"],
      ["t2", "cancelled"],
    ]);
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
