import { describe, expect, it } from "vitest";
import {
  DEMO_APPROVAL,
  DEMO_REQUEST_1,
  DEMO_REQUEST_2,
  DEMO_RESULT_2,
  DemoCall,
  roomTone,
  speech,
} from "../../src/core/demo.js";
import type { Cue } from "../../src/core/live-call.js";
import { currentTurn, latestResult, openApprovals } from "../../src/core/view.js";
import { until } from "./fakes.js";

function demo(options: ConstructorParameters<typeof DemoCall>[0] = {}) {
  const cues: Cue[] = [];
  const call = new DemoCall({ speed: 60, onCue: (cue) => cues.push(cue), ...options });
  const phases: string[] = [];
  call.store.subscribe((view) => {
    const label = view.phase === "starting" ? `starting:${view.step}` : view.phase;
    if (phases[phases.length - 1] !== label) phases.push(label);
  });
  return { call, cues, phases };
}

describe("the scripted call", () => {
  it("plays the whole story in the order a real call reports it", async () => {
    const { call, cues, phases } = demo({ autoApproveMs: 600, autoEnd: true });
    await call.start({ session: "main" });
    const view = call.view;
    expect(phases).toEqual(["starting:mic", "starting:offer", "starting:server", "starting:media", "live", "ended"]);
    expect(view.captions.map((line) => `${line.who}: ${line.text}`)).toEqual([
      `you: ${DEMO_REQUEST_1}`,
      "ravi: Deixa eu olhar tua agenda.",
      `you: ${DEMO_REQUEST_2}`,
      "ravi: Quinta tu tens três compromissos.",
      "ravi: Quinta tu tens três compromissos, e a Marina já está confirmada.",
    ]);
    expect(view.turns.map((turn) => [turn.id, turn.state])).toEqual([
      ["t1", "done"],
      ["t2", "done"],
    ]);
    expect(view.turns[0]?.tools.map((step) => step.name)).toEqual([
      "mcp__calendar__list_events",
      "Read",
      "mcp__whatsapp__search",
    ]);
    expect(view.turns.every((turn) => turn.tools.every((step) => step.endedAt !== undefined))).toBe(true);
    expect(latestResult(view)?.fullText).toBe(DEMO_RESULT_2);
    expect(view.approvals.map((item) => [item.text, item.status])).toEqual([[DEMO_APPROVAL, "approved"]]);
    expect(view.usage.costUsd).toBeGreaterThan(0);
    expect(cues).toEqual(["connected", "result", "approval", "result", "ended"]);
  });

  it("waits for a tap on the approval and follows a refusal", async () => {
    const { call } = demo({ autoApproveMs: null });
    const playing = call.start({ session: "main" });
    await until(() => openApprovals(call.view).length === 1, 4000);
    expect(currentTurn(call.view)?.id).toBe("t2");
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(openApprovals(call.view)[0]?.status).toBe("open");
    await call.deny("ap_demo");
    expect(openApprovals(call.view)[0]).toMatchObject({ status: "sending", sending: "deny" });
    await until(() => call.view.approvals[0]?.status === "rejected");
    await until(() => call.view.turns[1]?.state === "done");
    expect(latestResult(call.view)?.spokenText).toBe("Tudo bem, não mandei nada para a Marina.");
    await call.hangUp();
    await playing;
    expect(call.view.phase).toBe("ended");
  });

  it("cancels the running work and moves on", async () => {
    const { call } = demo({ autoApproveMs: 300 });
    const playing = call.start({ session: "main" });
    await until(() => currentTurn(call.view)?.state === "running", 4000);
    await call.cancelWork();
    await until(() => call.view.turns[0]?.state === "cancelled");
    expect(call.view.turns[0]?.fullText).toBeUndefined();
    await call.hangUp();
    await playing;
  });

  it("mutes, hushes and hangs up like a real call", async () => {
    const { call } = demo({ autoApproveMs: 300 });
    const playing = call.start({ session: "casa" });
    await until(() => call.view.phase === "live");
    call.setMuted(true);
    expect(call.view.muted).toBe(true);
    call.hush();
    expect(call.view.hushed).toBe(true);
    await until(() => !call.view.hushed);
    await call.hangUp();
    await playing;
    expect(call.view).toMatchObject({ phase: "ended", endReason: "ended", session: "casa" });
    call.dismiss();
    expect(call.view.phase).toBe("idle");
  });

  it("goes back to idle when the person gives up while connecting", async () => {
    const { call } = demo();
    const playing = call.start({ session: "main" });
    await call.hangUp();
    await playing;
    expect(call.view.phase).toBe("idle");
  });
});

describe("demo levels", () => {
  it("moves like speech and stays in range", () => {
    const values = Array.from({ length: 200 }, (_, i) => speech(1000 + i * 33, 0));
    expect(Math.min(...values)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...values)).toBeLessThanOrEqual(1);
    expect(Math.max(...values) - Math.min(...values)).toBeGreaterThan(0.3);
    expect(roomTone(1234, 0)).toBeLessThan(0.2);
  });
});
