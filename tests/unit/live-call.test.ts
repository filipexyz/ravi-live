import { afterEach, describe, expect, it } from "vitest";
import { type Cue, LiveCall, type LiveCallOptions } from "../../src/core/live-call.js";
import { currentTurn, openApprovals } from "../../src/core/view.js";
import { contractError, FakeCall, FakeMedia, FakeVoice, MIC_LABEL, named, tick, until, VOICE_LABEL } from "./fakes.js";

interface Rig {
  call: LiveCall;
  media: FakeMedia;
  voice: FakeVoice;
  cues: Cue[];
  phases: string[];
  clock: { now: number };
}

const rigs: Rig[] = [];

function rig(options: Partial<LiveCallOptions> = {}): Rig {
  const media = new FakeMedia();
  const voice = new FakeVoice();
  const cues: Cue[] = [];
  const clock = { now: 1_800_000_000_000 };
  const call = new LiveCall({
    voice: voice.api(),
    media: media.deps(),
    now: () => clock.now,
    onCue: (cue) => cues.push(cue),
    iceTimeoutMs: 50,
    mediaTimeoutMs: 60,
    micTimeoutMs: 60,
    unstableGraceMs: 30,
    reconnectDelaysMs: [0, 5, 5],
    ...options,
  });
  const phases: string[] = [];
  call.store.subscribe((view) => {
    const label = view.phase === "starting" ? `starting:${view.step}` : view.phase;
    if (phases[phases.length - 1] !== label) phases.push(label);
  });
  const built = { call, media, voice, cues, phases, clock };
  rigs.push(built);
  return built;
}

async function live(options: Partial<LiveCallOptions> = {}): Promise<Rig> {
  const built = rig(options);
  await built.call.start({ session: "main" });
  expect(built.call.view.phase).toBe("live");
  return built;
}

afterEach(() => {
  for (const built of rigs.splice(0)) built.call.dispose();
});

describe("opening a call", () => {
  it("asks for the microphone, sends one gathered offer in live mode and goes live", async () => {
    const { call, media, voice, cues, phases } = rig();
    await call.start({ session: "main", outputDeviceId: "rc505" });

    expect(phases).toEqual(["starting:mic", "starting:offer", "starting:server", "starting:media", "live"]);
    expect(media.micRequests).toHaveLength(1);
    expect(media.micRequests[0]?.audio).toMatchObject({ echoCancellation: true, noiseSuppression: true });
    // The offer leaves only after the candidates were gathered.
    expect(voice.starts).toEqual([{ session: "main", options: { mode: "live", offer: "offer-1+candidates" } }]);
    expect(media.peer.channels).toEqual(["oai-events"]);
    expect(media.peer.remoteDescription).toEqual({ type: "answer", sdp: "answer-1" });
    expect(voice.call.log).toContain("follow");
    expect(call.view).toMatchObject({ phase: "live", callId: "call_1", session: "main", link: "connected" });
    expect(cues).toEqual(["connected"]);
    await until(() => call.view.limits !== undefined);
    expect(call.view.limits).toEqual({ maxCallMinutes: 30, maxCallCostUsd: 2, maxDailyCostUsd: 10 });
  });

  it("can send an audio-only offer", async () => {
    const { media } = await live({ eventsChannel: null });
    expect(media.peer.channels).toEqual([]);
  });

  it("passes the profile and voice the person chose", async () => {
    const { call, voice } = rig();
    await call.start({ session: "casa", profile: "rapido", liveVoice: "cedar", language: "pt-BR" });
    expect(voice.starts[0]?.options).toMatchObject({
      mode: "live",
      profile: "rapido",
      liveVoice: "cedar",
      language: "pt-BR",
    });
  });

  it("plays Ravi's voice on the chosen output, from the track itself", async () => {
    const { call, media } = rig();
    await call.start({ session: "main", outputDeviceId: "rc505" });
    media.peer.emitTrack();
    await tick();
    expect(media.audio.autoplay).toBe(true);
    expect(media.audio.played).toBe(1);
    expect(media.audio.srcObject).toBeTruthy();
    expect(media.audio.sinkId).toBe("rc505");
  });

  it("says so when the microphone is denied, and opens nothing", async () => {
    const { call, media, voice } = rig();
    media.micResults.push(named("NotAllowedError"));
    await call.start({ session: "main" });
    expect(call.view.phase).toBe("failed");
    expect(call.view.failure?.code).toBe("MIC_DENIED");
    expect(voice.starts).toEqual([]);
    expect(media.peers).toEqual([]);
  });

  it("falls back to the default microphone when the remembered one is gone", async () => {
    const { call, media } = rig();
    media.micResults.push(named("OverconstrainedError"));
    await call.start({ session: "main", micDeviceId: "headset-that-left" });
    expect(call.view.phase).toBe("live");
    expect(media.micRequests).toHaveLength(2);
    expect(media.micRequests[0]!.audio).toMatchObject({ deviceId: { exact: "headset-that-left" } });
    expect(media.micRequests[1]!.audio).not.toHaveProperty("deviceId");
  });

  it("times out a microphone prompt nobody answers", async () => {
    const built = rig();
    const hanging = new LiveCall({
      voice: built.voice.api(),
      media: { ...built.media.deps(), getUserMedia: () => new Promise(() => undefined) },
      micTimeoutMs: 20,
    });
    await hanging.start({ session: "main" });
    expect(hanging.view.failure?.code).toBe("MIC_TIMEOUT");
    expect(built.voice.starts).toEqual([]);
  });

  it("ends a call this device left open and tries again", async () => {
    const { call, voice } = rig();
    voice.startResults.push(contractError("VOICE_CALL_ACTIVE"));
    voice.listed = [
      { id: "call_old", sessionName: "main", state: "active" },
      { id: "call_other", sessionName: "casa", state: "active" },
    ];
    await call.start({ session: "main" });
    expect(voice.ended).toEqual(["call_old"]);
    expect(voice.starts).toHaveLength(2);
    expect(call.view.phase).toBe("live");
  });

  it("reports CALL_ACTIVE when the open call is not one it can end", async () => {
    const { call, voice } = rig();
    voice.startResults.push(contractError("VOICE_CALL_ACTIVE"));
    voice.listed = [];
    await call.start({ session: "main" });
    expect(call.view.failure?.code).toBe("CALL_ACTIVE");
  });

  it("releases the microphone when the server refuses", async () => {
    const { call, media, voice } = rig();
    voice.startResults.push(contractError("VOICE_FAILED", "live session create failed (401): secret vendor words"));
    await call.start({ session: "main" });
    expect(call.view.phase).toBe("failed");
    expect(call.view.failure).toMatchObject({ code: "LIVE_REFUSED", detail: "401" });
    expect(media.mic.tracks[0]?.readyState).toBe("ended");
    expect(media.mic.tracks[0]?.copies.every((copy) => copy.readyState === "ended")).toBe(true);
    expect(media.peer.closed).toBe(true);
    expect(media.context.closed).toBe(true);
  });

  it("tells an expired key from a server that is not there", async () => {
    const expired = rig();
    expired.voice.startResults.push(contractError("CONTEXT_EXPIRED", "expired", 401));
    await expired.call.start({ session: "main" });
    expect(expired.call.view.failure?.code).toBe("KEY_EXPIRED");

    const down = rig();
    down.voice.startResults.push(named("TypeError", "fetch failed"));
    await down.call.start({ session: "main" });
    expect(down.call.view.failure?.code).toBe("SERVER_UNREACHABLE");
  });

  it("ends the call on the server when the audio never connects", async () => {
    const { call, media, voice } = rig();
    media.nextPeer = { afterAnswer: "hang" };
    await call.start({ session: "main" });
    expect(call.view.failure?.code).toBe("MEDIA_FAILED");
    expect(voice.call.log).toContain("end");
    expect(media.mic.tracks[0]?.readyState).toBe("ended");
  });

  it("fails when the server opens the call without an answer", async () => {
    const { call, voice } = rig();
    voice.startResults.push(new FakeCall("call_x", { sdpAnswer: null }));
    await call.start({ session: "main" });
    expect(call.view.failure?.code).toBe("LIVE_REFUSED");
    expect(voice.call.log).toContain("end");
  });

  it("lets the person give up while it connects, and ends the call that opens afterwards", async () => {
    const { call, media, voice, cues } = rig();
    let open: (value: FakeCall) => void = () => undefined;
    voice.startResults.push(new Promise<FakeCall>((resolve) => (open = resolve)));
    const starting = call.start({ session: "main" });
    await until(() => call.view.step === "server");
    await call.hangUp();
    expect(call.view.phase).toBe("idle");
    expect(media.mic.tracks[0]?.readyState).toBe("ended");
    const late = new FakeCall("call_late");
    open(late);
    await starting;
    await tick();
    expect(late.log).toContain("end");
    expect(call.view.phase).toBe("idle");
    expect(cues).toEqual([]);
  });

  it("ignores a second start while a call is open", async () => {
    const { call, voice } = await live();
    await call.start({ session: "casa" });
    expect(voice.starts).toHaveLength(1);
    expect(call.view.session).toBe("main");
  });
});

describe("during a call", () => {
  it("turns the stream into the two lanes and cues an approval and a result", async () => {
    const { call, voice, cues } = await live();
    const remote = voice.call;
    remote.emit("call.snapshot", { call: { usage: {} }, openApprovals: [] });
    remote.emit("user.transcript", { text: "E confirma com a Marina às três.", turnId: "t1" });
    remote.emit("work.state", { turnId: "t1", state: "running" });
    remote.emit("work.tool", { turnId: "t1", phase: "started", name: "mcp__whatsapp__search" });
    expect(currentTurn(call.view)?.tools[0]?.name).toBe("mcp__whatsapp__search");
    remote.emit("turn.approval_requested", { approvalId: "ap_1", version: 1, digest: "d1", text: "Enviar mensagem" });
    expect(openApprovals(call.view)).toHaveLength(1);
    remote.emit("turn.completed", { turnId: "t1", spokenText: "Feito.", fullText: "Feito, mandei." });
    expect(cues).toEqual(["connected", "approval", "result"]);
  });

  it("approves with a tap, sending the version and digest the card showed", async () => {
    const { call, voice } = await live();
    voice.call.emit("turn.approval_requested", {
      approvalId: "ap_1",
      version: 3,
      digest: "sha256:abc",
      text: "Rodar bun test",
    });
    await call.approve("ap_1");
    expect(voice.approvals).toEqual([
      { call: "call_1", approval: "ap_1", options: { execute: true, version: "3", digest: "sha256:abc" } },
    ]);
    expect(openApprovals(call.view)[0]).toMatchObject({ status: "sending", sending: "approve" });
    voice.call.emit("turn.approval_resolved", { approvalId: "ap_1", decision: "approved" });
    expect(call.view.approvals[0]?.status).toBe("approved");
    // A second tap does nothing.
    await call.approve("ap_1");
    expect(voice.approvals).toHaveLength(1);
  });

  it("offers the request again and explains when approving fails", async () => {
    const { call, voice } = await live();
    voice.call.emit("turn.approval_requested", { approvalId: "ap_1", version: 1, digest: "d", text: "x" });
    voice.approveError = contractError("VOICE_APPROVAL_MISMATCH");
    await call.approve("ap_1");
    expect(openApprovals(call.view)[0]?.status).toBe("open");
    expect(call.view.notice?.code).toBe("APPROVAL_CHANGED");
  });

  it("names every way the server refuses an answer", async () => {
    const cases: Array<[string, string]> = [
      ["VOICE_APPROVAL_NOT_OPEN", "APPROVAL_GONE"],
      ["VOICE_NOT_AN_APPROVAL", "APPROVAL_GONE"],
      ["VOICE_CALL_NOT_ACTIVE", "APPROVAL_GONE"],
      ["VOICE_CALL_ENDED", "APPROVAL_GONE"],
      ["VOICE_APPROVER_FORBIDDEN", "APPROVAL_FORBIDDEN"],
      ["VOICE_CALL_FORBIDDEN", "APPROVAL_FORBIDDEN"],
      ["VOICE_FAILED", "APPROVAL_FAILED"],
    ];
    for (const [code, notice] of cases) {
      const { call, voice } = await live();
      voice.call.emit("turn.approval_requested", { approvalId: "ap_1", version: 1, digest: "d", text: "x" });
      voice.approveError = contractError(code);
      await call.approve("ap_1");
      expect(call.view.notice?.code, code).toBe(notice);
      expect(openApprovals(call.view)[0]?.status, code).toBe("open");
    }
  });

  it("denies through the call", async () => {
    const { call, voice } = await live();
    voice.call.emit("turn.approval_requested", { approvalId: "ap_1", version: 1, digest: "d", text: "x" });
    await call.deny("ap_1");
    expect(voice.call.log).toContain("deny:ap_1");
    expect(openApprovals(call.view)[0]).toMatchObject({ status: "sending", sending: "deny" });
  });

  it("cancels the running work by its id", async () => {
    const { call, voice } = await live();
    voice.call.emit("work.state", { turnId: "t1", state: "queued" });
    voice.call.emit("work.state", { turnId: "t2", state: "running" });
    await call.cancelWork();
    expect(voice.call.log).toContain("cancel:t2");
    voice.call.cancelError = contractError("VOICE_TURN_NOT_FOUND");
    await call.cancelWork("t1");
    expect(call.view.notice).toBeUndefined();
    voice.call.cancelError = contractError("SOMETHING");
    await call.cancelWork("t1");
    expect(call.view.notice?.code).toBe("CANCEL_FAILED");
  });

  it("mutes what is sent but keeps hearing, so it can say you are speaking while muted", async () => {
    const { call, media } = await live();
    const sent = media.mic.tracks[0]!;
    const metered = sent.copies[0]!;
    call.setMuted(true);
    expect(call.view.muted).toBe(true);
    expect(sent.enabled).toBe(false);
    expect(metered.enabled).toBe(true);
    const levels = () => call.levels();
    expect(levels().youSpeaking).toBe(false);
    setLoudness(media, "you", 0.3);
    expect(levels().you).toBeGreaterThan(0.3);
    expect(levels().youSpeaking).toBe(true);
    call.setMuted(false);
    expect(sent.enabled).toBe(true);
  });

  it("hushes Ravi locally, tells the server, and lets the voice back when it goes quiet", async () => {
    const { call, media, voice, clock } = await live();
    media.peer.emitTrack();
    setLoudness(media, "ravi", 0.4);
    expect(call.levels().raviSpeaking).toBe(true);
    call.hush();
    expect(call.view.hushed).toBe(true);
    expect(media.audio.muted).toBe(true);
    expect(voice.call.log).toContain("silence");
    expect(call.levels().ravi).toBe(0);
    expect(call.levels().raviSpeaking).toBe(false);
    // Still talking: stays hushed.
    clock.now += 1000;
    await tick(150);
    expect(call.view.hushed).toBe(true);
    // The sentence ended.
    setLoudness(media, "ravi", 0);
    clock.now += 1000;
    await until(() => !call.view.hushed);
    expect(media.audio.muted).toBe(false);
  });

  it("switches the microphone without dropping the call, keeping mute", async () => {
    const { call, media } = await live();
    call.setMuted(true);
    const before = media.mic;
    await call.setMicrophone("airpods");
    const after = media.mic;
    expect(after).not.toBe(before);
    expect(before.tracks[0]?.readyState).toBe("ended");
    expect(media.peer.getSenders()[0]?.track).toBe(after.tracks[0]);
    expect(after.tracks[0]?.enabled).toBe(false);
    expect(after.tracks[0]?.copies[0]?.enabled).toBe(true);
    expect(call.view.phase).toBe("live");
  });

  it("moves to the default microphone when the one in use is unplugged", async () => {
    const { call, media } = await live();
    media.mic.tracks[0]!.unplug();
    await until(() => media.streams.length === 2);
    await until(() => media.peer.getSenders()[0]?.track === media.mic.tracks[0]);
    expect(call.view.phase).toBe("live");
    expect(call.view.notice).toBeUndefined();
  });

  it("says so when no microphone is left", async () => {
    const { call, media } = await live();
    media.micResults.push(named("NotFoundError"));
    media.mic.tracks[0]!.unplug();
    await until(() => call.view.notice?.code === "MIC_LOST");
  });

  it("routes Ravi's voice to another output, and says so when that fails", async () => {
    const { call, media } = await live();
    media.peer.emitTrack();
    await call.setOutput("airpods");
    expect(media.audio.sinkId).toBe("airpods");
    await call.setOutput("missing");
    expect(call.view.notice?.code).toBe("OUTPUT_FAILED");
  });

  it("warns once when playback is blocked", async () => {
    const built = rig();
    const audio = built.media.deps().createAudio() as unknown as { playError: Error | null };
    audio.playError = named("NotAllowedError");
    const blocked = new LiveCall({
      voice: built.voice.api(),
      media: { ...built.media.deps(), createAudio: () => audio as unknown as HTMLAudioElement },
    });
    await blocked.start({ session: "main" });
    built.media.peer.emitTrack();
    await until(() => blocked.view.notice?.code === "AUDIO_BLOCKED");
    blocked.dispose();
  });
});

describe("when the connection drops", () => {
  it("waits out a short drop that recovers by itself", async () => {
    const { call, media, voice } = await live({ unstableGraceMs: 40 });
    media.peer.setState("disconnected");
    expect(call.view.link).toBe("unstable");
    expect(call.view.phase).toBe("live");
    media.peer.setState("connected");
    await tick(70);
    expect(call.view.link).toBe("connected");
    expect(voice.call.log.filter((entry) => entry.startsWith("connect:"))).toEqual([]);
  });

  it("re-offers on the same call and comes back live", async () => {
    const { call, media, voice, phases } = await live();
    const first = media.peer;
    first.setState("failed");
    await until(() => call.view.phase === "live" && media.peers.length === 2);
    expect(phases).toContain("reconnecting");
    expect(voice.call.log).toContain("connect:offer-2+candidates");
    expect(first.closed).toBe(true);
    expect(call.view.link).toBe("connected");
    // The same microphone is still in use.
    expect(media.streams).toHaveLength(1);
    expect(media.mic.tracks[0]?.readyState).toBe("live");
  });

  it("re-offers after the grace period when a drop does not recover", async () => {
    const { call, media, voice } = await live({ unstableGraceMs: 15 });
    media.peer.setState("disconnected");
    await until(() => voice.call.log.some((entry) => entry.startsWith("connect:")));
    await until(() => call.view.phase === "live");
  });

  it("keeps trying, then ends the call as lost", async () => {
    const { call, media, voice, cues } = await live();
    voice.call.connectResults.push(
      named("TypeError", "fetch failed"),
      named("TypeError", "fetch failed"),
      named("TypeError", "fetch failed"),
    );
    media.peer.setState("failed");
    await until(() => call.view.phase === "ended");
    expect(call.view.endReason).toBe("connection_lost");
    expect(voice.call.log.filter((entry) => entry.startsWith("connect:"))).toHaveLength(3);
    expect(cues).toContain("ended");
    expect(media.mic.tracks[0]?.readyState).toBe("ended");
  });

  it("stops at once when the server says the call is over", async () => {
    const { call, media, voice } = await live();
    voice.call.connectResults.push(contractError("VOICE_CALL_ENDED"));
    media.peer.setState("failed");
    await until(() => call.view.phase === "ended");
    expect(call.view.endReason).toBe("connection_lost");
    expect(voice.call.log.filter((entry) => entry.startsWith("connect:"))).toHaveLength(1);
  });

  it("ends with the key's problem when the key stopped working", async () => {
    const { call, media, voice } = await live();
    voice.call.connectResults.push(contractError("CONTEXT_EXPIRED", "expired", 401));
    media.peer.setState("failed");
    await until(() => call.view.phase === "ended");
    expect(call.view.endReason).toBe("key_expired");
  });

  it("asks the server what happened when the event stream keeps dropping", async () => {
    const { call, voice } = await live();
    voice.shown.push(contractError("AUTH_REQUIRED", "revoked", 401));
    voice.call.emitLocalError("STREAM_DROPPED");
    expect(call.view.streamUp).toBe(false);
    expect(call.view.phase).toBe("live");
    voice.call.emitLocalError("STREAM_DROPPED");
    await until(() => call.view.phase === "ended");
    expect(call.view.endReason).toBe("key_invalid");
  });

  it("keeps the call when the stream drops but the server still has it", async () => {
    const { call, voice } = await live();
    voice.call.emitLocalError("STREAM_DROPPED");
    voice.call.emitLocalError("STREAM_DROPPED");
    await tick(10);
    expect(call.view.phase).toBe("live");
    voice.call.emit("usage", { engineSeconds: 5, estimatedCostUsd: 0.004 });
    expect(call.view.streamUp).toBe(true);
  });

  it("learns the reason when the stream closes without saying why", async () => {
    const { call, voice } = await live();
    voice.shown.push({ state: "ended", endedReason: "daemon_restart" });
    voice.call.streamEnds();
    await until(() => call.view.phase === "ended");
    expect(call.view.endReason).toBe("daemon_restart");
  });
});

describe("ending", () => {
  it("hangs up: ends on the server, releases everything, keeps the work on screen", async () => {
    const { call, media, voice, cues, clock } = await live();
    voice.call.emit("work.state", { turnId: "t1", state: "running" });
    media.peer.emitTrack();
    clock.now += 12 * 60 * 1000;
    await call.hangUp();
    expect(call.view.phase).toBe("ended");
    expect(call.view.endReason).toBe("ended");
    expect(call.view.endedAt).toBe(clock.now);
    expect(voice.call.log).toContain("end");
    expect(media.mic.tracks[0]?.readyState).toBe("ended");
    expect(media.peer.closed).toBe(true);
    expect(media.audio.paused).toBe(true);
    expect(media.audio.srcObject).toBeNull();
    expect(currentTurn(call.view)?.state).toBe("running");
    expect(cues).toEqual(["connected", "ended"]);
    call.dismiss();
    expect(call.view.phase).toBe("idle");
    expect(call.view.session).toBe("main");
  });

  it("ends when the server ends it, with the reason", async () => {
    const { call, media, voice, cues } = await live();
    voice.call.emit("error", { code: "VOICE_LIMIT_REACHED", limit: "call_minutes" });
    voice.call.emit("call.ended", { reason: "limit", usage: { engineSeconds: 1800, estimatedCostUsd: 1.5 } });
    expect(call.view).toMatchObject({ phase: "ended", endReason: "limit" });
    expect(call.view.usage.costUsd).toBe(1.5);
    expect(media.mic.tracks[0]?.readyState).toBe("ended");
    expect(cues).toEqual(["connected", "ended"]);
    // Nothing after the end changes the picture.
    voice.call.emit("user.transcript", { text: "alô?" });
    expect(call.view.captions).toEqual([]);
  });

  it("does not answer approvals after the call ended", async () => {
    const { call, voice } = await live();
    voice.call.emit("turn.approval_requested", { approvalId: "ap_1", version: 1, digest: "d", text: "x" });
    await call.hangUp();
    await call.approve("ap_1");
    await call.deny("ap_1");
    expect(voice.approvals).toEqual([]);
    expect(voice.call.log).not.toContain("deny:ap_1");
  });

  it("starts a fresh call after one ended", async () => {
    const { call, media, voice } = await live();
    await call.hangUp();
    await call.start({ session: "casa" });
    expect(call.view).toMatchObject({ phase: "live", session: "casa", callId: "call_2" });
    expect(call.view.endReason).toBeUndefined();
    expect(media.streams).toHaveLength(2);
    // Events from the old call no longer reach the screen.
    voice.calls[0]!.emit("user.transcript", { text: "fantasma" });
    expect(call.view.captions).toEqual([]);
  });

  it("cues the limit warning once", async () => {
    const { call, cues } = await live();
    call.warnOnce();
    call.warnOnce();
    expect(cues.filter((cue) => cue === "warning")).toHaveLength(1);
  });
});

/** Sets how loud the microphone or Ravi's voice "sounds" to the meters. */
function setLoudness(media: FakeMedia, who: "you" | "ravi", amplitude: number): void {
  media.context.loudness.set(who === "you" ? MIC_LABEL : VOICE_LABEL, amplitude);
}
