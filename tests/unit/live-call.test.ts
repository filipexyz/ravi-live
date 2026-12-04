import { afterEach, describe, expect, it } from "vitest";
import { type Cue, LiveCall, type LiveCallOptions } from "../../src/core/live-call.js";
import { answersOut, currentTurn, openApprovals, takenTurns } from "../../src/core/view.js";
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
    leftoverRetryDelaysMs: [1, 1, 1],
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

  it("says which devices it is on, not the ones it was told to open with when those were not there", async () => {
    const { call, media } = rig();
    media.micResults.push(named("NotFoundError"));
    await call.start({ session: "main", micDeviceId: "headset-that-left", outputDeviceId: "missing" });
    // The voice has not arrived: where it will play is still only what the call was told.
    expect(call.devicesInUse()).toEqual({ mic: undefined, output: "missing" });
    media.peer.emitTrack();
    await until(() => call.view.notice?.code === "OUTPUT_FAILED");
    expect(call.devicesInUse()).toEqual({ mic: undefined, output: undefined });
    // A switch that was made is where the call is from then on.
    expect(await call.setMicrophone("scarlett")).toBe(true);
    expect(await call.setOutput("airpods")).toBe(true);
    expect(call.devicesInUse()).toEqual({ mic: "scarlett", output: "airpods" });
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
    // The server took the answer and has not decided yet: the stream will say what it became.
    voice.approveDecision = "pending";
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

  it("says whether the voice moved, and stays on the output it had when it did not", async () => {
    const { call, media } = await live();
    // Before the voice arrives there is nothing to move: it plays there when it comes.
    expect(await call.setOutput("airpods")).toBe(true);
    media.peer.emitTrack();
    await until(() => media.audio.sinkId === "airpods");
    expect(await call.setOutput("missing")).toBe(false);
    expect(media.audio.sinkId).toBe("airpods");
    // The voice coming back later is put where it plays, not where it could not go.
    call.clearNotice();
    media.peer.emitTrack();
    await tick(10);
    expect(media.audio.sinkId).toBe("airpods");
    expect(call.view.notice).toBeUndefined();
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

  it("cues each limit warning once: the time, and later the cost", async () => {
    const { call, cues } = await live();
    call.warnOnce("cost");
    call.warnOnce("cost");
    expect(cues.filter((cue) => cue === "warning")).toHaveLength(1);
    // A second cap getting close is news of its own.
    call.warnOnce("time");
    call.warnOnce("time");
    expect(cues.filter((cue) => cue === "warning")).toHaveLength(2);
  });

  it("warns about nothing when there is no call", async () => {
    const { call, cues } = rig();
    call.warnOnce("time");
    expect(cues).toEqual([]);
  });

  it("tells a hang-up from an end the person did not ask for, even when the server calls both 'ended'", async () => {
    const mine = await live();
    await mine.call.hangUp();
    expect(mine.call.view).toMatchObject({ phase: "ended", endReason: "ended", endedByYou: true });

    // `ravi voice calls end` on the server: the same reason, but news to the person.
    const theirs = await live();
    theirs.voice.call.emit("call.ended", { reason: "ended" });
    expect(theirs.call.view).toMatchObject({ phase: "ended", endReason: "ended" });
    expect(theirs.call.view.endedByYou).toBeUndefined();

    // The next call starts clean.
    mine.call.dismiss();
    await mine.call.start({ session: "main" });
    expect(mine.call.view.endedByYou).toBeUndefined();
  });

  it("says so when a chosen microphone does not open, and stays on the one it had", async () => {
    const { call, media } = await live();
    const first = media.mic;
    media.micResults.push(named("NotReadableError"));
    await expect(call.setMicrophone("scarlett")).rejects.toThrow();
    expect(call.view.notice?.code).toBe("MIC_SWITCH_FAILED");
    expect(first.tracks[0]?.readyState).toBe("live");
    expect(media.peer.getSenders()[0]?.track).toBe(first.tracks[0]);
  });
});

/** Sets how loud the microphone or Ravi's voice "sounds" to the meters. */
function setLoudness(media: FakeMedia, who: "you" | "ravi", amplitude: number): void {
  media.context.loudness.set(who === "you" ? MIC_LABEL : VOICE_LABEL, amplitude);
}

function gate<T = void>(value?: T): { wait: Promise<T>; open: () => void } {
  let open: () => void = () => undefined;
  const wait = new Promise<T>((resolve) => {
    open = () => resolve(value as T);
  });
  return { wait, open };
}

const connects = (voice: FakeVoice) => voice.call.log.filter((entry) => entry.startsWith("connect:"));

describe("what the server must not be left holding", () => {
  it("ends the call on the server when it gives up putting the voice back", async () => {
    const { call, media, voice } = await live();
    voice.call.connectResults.push(named("TypeError", "x"), named("TypeError", "x"), named("TypeError", "x"));
    media.peer.setState("failed");
    await until(() => call.view.phase === "ended");
    expect(call.view.endReason).toBe("connection_lost");
    await until(() => voice.call.log.includes("end"));
  });

  it("does not end again a call the server already said is over", async () => {
    const { call, media, voice } = await live();
    voice.call.connectResults.push(contractError("VOICE_CALL_ENDED"));
    media.peer.setState("failed");
    await until(() => call.view.phase === "ended");
    await tick(5);
    expect(voice.call.log).toContain("close");
    expect(voice.call.log).not.toContain("end");
  });

  it("ends the call when the stream closes for good while the server still has it", async () => {
    const { call, voice } = await live();
    voice.shown.push({ state: "active" });
    voice.call.streamEnds();
    await until(() => call.view.phase === "ended");
    expect(call.view.endReason).toBe("stream_closed");
    await until(() => voice.call.log.includes("end"));
  });

  it("remembers an end that did not arrive, and ends the stray call later", async () => {
    const { call, voice } = await live();
    voice.call.endError = named("TypeError", "fetch failed");
    await call.hangUp();
    expect(call.view.phase).toBe("ended");
    voice.listed = [{ id: "call_1", sessionName: "main", state: "active" }];
    await call.endStrayCalls();
    expect(voice.ended).toEqual(["call_1"]);
    // Done: it does not go looking again by itself.
    voice.listed = [{ id: "call_9", sessionName: "casa", state: "active" }];
    await call.endStrayCalls();
    expect(voice.ended).toEqual(["call_1"]);
  });

  it("ends calls an earlier run left open, and never a call in progress", async () => {
    const idle = rig();
    idle.voice.listed = [
      { id: "call_old", sessionName: "casa", state: "active" },
      { id: "call_closing", sessionName: "main", state: "ending" },
    ];
    await idle.call.endStrayCalls(true);
    expect(idle.voice.ended).toEqual(["call_old"]);

    const busy = await live();
    busy.voice.listed = [{ id: "call_1", sessionName: "main", state: "active" }];
    await busy.call.endStrayCalls(true);
    expect(busy.voice.ended).toEqual([]);
  });

  it("keeps asking while the server lets go of the call it just ended", async () => {
    const { call, voice } = rig();
    voice.listed = [{ id: "call_left", sessionName: "main", state: "active" }];
    voice.startResults.push(
      contractError("VOICE_CALL_ACTIVE"),
      contractError("VOICE_CALL_ACTIVE"),
      contractError("VOICE_CALL_ACTIVE"),
    );
    await call.start({ session: "main" });
    expect(call.view.phase).toBe("live");
    expect(voice.ended).toEqual(["call_left"]);
    expect(voice.starts).toHaveLength(4);
  });

  it("closes a microphone that opens after everyone stopped waiting", async () => {
    const { call, media } = rig({ micTimeoutMs: 15 });
    const slow = gate();
    media.micWaits.push(slow.wait);
    await call.start({ session: "main" });
    expect(call.view.failure?.code).toBe("MIC_TIMEOUT");
    slow.open();
    await until(() => media.streams.length === 1);
    await tick(2);
    expect(media.mic.tracks[0]?.readyState).toBe("ended");
  });
});

describe("mute, whenever it is pressed", () => {
  it("stays muted when mute was pressed while the microphone was still opening", async () => {
    const { call, media } = rig();
    const slow = gate();
    media.micWaits.push(slow.wait);
    const started = call.start({ session: "main" });
    await until(() => call.view.phase === "starting");
    call.setMuted(true);
    slow.open();
    await started;
    expect(call.view.phase).toBe("live");
    expect(call.view.muted).toBe(true);
    expect(media.mic.tracks[0]?.enabled).toBe(false);
  });

  it("keeps the last microphone chosen when two switches overlap", async () => {
    const { call, media } = await live();
    const slow = gate();
    media.micWaits.push(slow.wait, null);
    const first = call.setMicrophone("airpods");
    const second = call.setMicrophone("builtin");
    await second;
    slow.open();
    await first;
    const sent = media.peer.getSenders()[0]?.track;
    expect(sent?.device).toBe("builtin");
    expect(sent?.readyState).toBe("live");
    const dropped = media.streams.find((stream) => stream.tracks[0]?.device === "airpods");
    expect(dropped?.tracks[0]?.readyState).toBe("ended");
  });

  it("says whether a switch was made: not before the call has a microphone, nor when another came after it", async () => {
    const { call, media } = rig();
    const opening = gate();
    media.micWaits.push(opening.wait);
    const started = call.start({ session: "main" });
    await until(() => media.micRequests.length === 1);
    // The call is still opening its own: there is nothing to move, and nothing is opened for it.
    expect(await call.setMicrophone("airpods")).toBe(false);
    expect(media.micRequests).toHaveLength(1);
    opening.open();
    await started;

    const slow = gate();
    media.micWaits.push(slow.wait, null);
    const first = call.setMicrophone("airpods");
    const second = call.setMicrophone("builtin");
    expect(await second).toBe(true);
    slow.open();
    expect(await first).toBe(false);
    expect(media.peer.getSenders()[0]?.track?.device).toBe("builtin");
  });

  it("gives up on a microphone that never answers a switch, and closes it if it opens later", async () => {
    const { call, media } = await live();
    const first = media.mic;
    const stuck = gate();
    media.micWaits.push(stuck.wait);
    await expect(call.setMicrophone("scarlett")).rejects.toThrow();
    expect(call.view.notice?.code).toBe("MIC_SWITCH_FAILED");
    expect(media.peer.getSenders()[0]?.track).toBe(first.tracks[0]);
    // The next pick is not held up by it.
    expect(await call.setMicrophone("airpods")).toBe(true);
    expect(media.peer.getSenders()[0]?.track?.device).toBe("airpods");
    stuck.open();
    const late = () => media.streams.find((stream) => stream.tracks[0]?.device === "scarlett");
    await until(() => late()?.tracks[0]?.readyState === "ended");
    expect(media.peer.getSenders()[0]?.track?.device).toBe("airpods");
  });

  it("says nothing when a pick fails after another microphone was picked in its place", async () => {
    const { call, media } = await live();
    media.micWaits.push(new Promise<void>(() => undefined));
    const first = call.setMicrophone("airpods");
    expect(await call.setMicrophone("scarlett")).toBe(true);
    // The first one's time limit passes over a call that is on the second, as asked.
    await expect(first).rejects.toThrow();
    expect(call.view.notice).toBeUndefined();
    expect(media.peer.getSenders()[0]?.track?.device).toBe("scarlett");
  });

  it("goes for the system's microphone again when a pick took the place of that move and did not open", async () => {
    const { call, media } = await live();
    const first = media.mic;
    // The microphone in use goes away, and the system's takes a moment to open.
    const fallback = gate();
    media.micWaits.push(fallback.wait);
    media.micResults.push(null, named("NotReadableError"));
    first.tracks[0]!.unplug();
    await until(() => media.micRequests.length === 2);
    // Meanwhile another one is asked for (the saved one, back in the list), and it does not open.
    await expect(call.setMicrophone("scarlett")).rejects.toThrow();
    expect(call.view.notice?.code).toBe("MIC_SWITCH_FAILED");
    fallback.open();
    // The move that was overtaken is made after all: the call is not left sending a dead track.
    await until(() => media.peer.getSenders()[0]?.track?.readyState === "live");
    expect(media.peer.getSenders()[0]?.track?.device).toBe("");
    await tick(10);
    const open = media.streams.flatMap((stream) => stream.tracks).filter((track) => track.readyState === "live");
    expect(open).toEqual([media.peer.getSenders()[0]?.track]);
  });

  it("sends the microphone in use now when it changed while the voice was being put back", async () => {
    const { call, media, voice } = await live();
    const held = gate({ sdpAnswer: "answer-again" });
    voice.call.connectResults.push(held.wait);
    media.peer.setState("failed");
    await until(() => call.view.phase === "reconnecting" && media.peers.length === 2);
    await call.setMicrophone("airpods");
    held.open();
    await until(() => call.view.phase === "live");
    await until(() => media.peer.getSenders()[0]?.track?.device === "airpods");
    expect(media.peer.getSenders()[0]?.track?.readyState).toBe("live");
  });

  it("does not offer twice when the old link flaps while the new one connects", async () => {
    const { call, media, voice } = await live({ unstableGraceMs: 15 });
    const held = gate({ sdpAnswer: "answer-again" });
    voice.call.connectResults.push(held.wait);
    const old = media.peer;
    old.setState("failed");
    await until(() => call.view.phase === "reconnecting" && media.peers.length === 2);
    old.setState("disconnected");
    held.open();
    await until(() => call.view.phase === "live");
    await tick(50);
    expect(connects(voice)).toHaveLength(1);
    expect(media.peers).toHaveLength(2);
    expect(call.view.phase).toBe("live");
  });
});

describe("requests the person did not see arrive", () => {
  it("announces a request it first learns of from a snapshot, once", async () => {
    const { voice, cues } = await live();
    voice.call.emitLocalError("STREAM_DROPPED");
    voice.call.emit("call.snapshot", {
      call: { usage: {} },
      openApprovals: [{ approvalId: "ap_1", version: 1, digest: "d", text: "x" }],
    });
    expect(cues.filter((cue) => cue === "approval")).toHaveLength(1);
    voice.call.emit("turn.approval_requested", { approvalId: "ap_1", version: 1, digest: "d", text: "x" });
    expect(cues.filter((cue) => cue === "approval")).toHaveLength(1);
  });

  it("refuses by voice the one request that was open when the person said no", async () => {
    const { call, voice } = await live();
    voice.call.emit("agent.state", { state: "listening", hint: "spoken_deny" });
    voice.call.emit("turn.approval_requested", { approvalId: "ap_1", version: 1, digest: "d", text: "x" });
    await tick(2);
    expect(voice.call.log.filter((entry) => entry.startsWith("deny:"))).toEqual([]);
    voice.call.emit("agent.state", { state: "listening", hint: "spoken_deny" });
    await until(() => voice.call.log.includes("deny:ap_1"));
    expect(voice.approvals).toEqual([]);
    expect(openApprovals(call.view)[0]?.status).toBe("sending");
  });

  it("does not refuse by voice a request it cannot place before the no, or one of two", async () => {
    const restored = await live();
    restored.voice.call.emit("call.snapshot", {
      call: { usage: {} },
      openApprovals: [{ approvalId: "ap_1", version: 1, digest: "d", text: "x" }],
    });
    restored.voice.call.emit("agent.state", { state: "listening", hint: "spoken_deny" });

    const two = await live();
    two.voice.call.emit("turn.approval_requested", { approvalId: "ap_1", version: 1, digest: "d", text: "x" });
    two.voice.call.emit("turn.approval_requested", { approvalId: "ap_2", version: 1, digest: "e", text: "y" });
    two.voice.call.emit("agent.state", { state: "listening", hint: "spoken_deny" });

    const stale = await live();
    stale.voice.call.emit("turn.approval_requested", { approvalId: "ap_1", version: 1, digest: "d", text: "x" });
    stale.voice.call.emit("agent.state", { state: "listening", hint: "spoken_deny" }, stale.clock.now - 120_000);

    await tick(5);
    for (const built of [restored, two, stale]) {
      expect(built.voice.call.log.filter((entry) => entry.startsWith("deny:"))).toEqual([]);
    }
  });
});

describe("what the server answers to a tap", () => {
  const ask = (voice: FakeVoice) =>
    voice.call.emit("turn.approval_requested", { approvalId: "ap_1", version: 1, digest: "d", text: "Rodar bun test" });

  it("takes the server's own answer as the answer, without waiting for the stream", async () => {
    const { call, voice } = await live({ approvalPendingMs: 15 });
    ask(voice);
    await call.approve("ap_1");
    expect(call.view.approvals[0]?.status).toBe("approved");
    // And nothing offers it again later.
    await tick(40);
    expect(call.view.approvals[0]?.status).toBe("approved");
    expect(call.view.notice).toBeUndefined();

    const denied = await live({ approvalPendingMs: 15 });
    ask(denied.voice);
    denied.voice.call.denyDecision = "rejected";
    await denied.call.deny("ap_1");
    expect(denied.call.view.approvals[0]?.status).toBe("rejected");
  });

  it("keeps the answer the server gave when the call ended while it was on its way", async () => {
    const { call, voice } = await live();
    ask(voice);
    const held = gate();
    voice.approveWait = held.wait;
    const approving = call.approve("ap_1");
    expect(call.view.approvals[0]?.status).toBe("sending");
    // The time cap, a hang-up, the link: the call is over before the answer is.
    voice.call.emit("call.ended", { reason: "limit" });
    expect(call.view.phase).toBe("ended");
    // Not unanswered: an approval is on its way.
    expect(call.view.approvals[0]).toMatchObject({ status: "sent", sending: "approve" });
    held.open();
    await approving;
    // The server approved it. Saying "left unanswered" here would be the opposite of what happened.
    expect(call.view.approvals[0]?.status).toBe("approved");
  });

  it("offers the request again, saying nothing confirmed the answer, when the session stays silent", async () => {
    const { call, voice } = await live({ approvalPendingMs: 15 });
    ask(voice);
    voice.approveDecision = "pending";
    await call.approve("ap_1");
    expect(call.view.approvals[0]?.status).toBe("sending");
    expect(call.view.notice).toBeUndefined();
    await until(() => call.view.approvals[0]?.status === "open");
    expect(call.view.notice?.code).toBe("APPROVAL_UNCONFIRMED");
  });

  it("says nothing when the stream confirms a pending answer in time", async () => {
    const { call, voice } = await live({ approvalPendingMs: 15 });
    ask(voice);
    voice.approveDecision = "pending";
    await call.approve("ap_1");
    voice.call.emit("turn.approval_resolved", { approvalId: "ap_1", decision: "approved" });
    await tick(40);
    expect(call.view.approvals[0]?.status).toBe("approved");
    expect(call.view.notice).toBeUndefined();
  });

  it("puts the request back as unanswered when the server refused the answer after the call was over", async () => {
    const { call, voice } = await live();
    ask(voice);
    const held = gate();
    voice.approveWait = held.wait;
    voice.approveError = contractError("VOICE_CALL_ENDED");
    const approving = call.approve("ap_1");
    await call.hangUp();
    expect(call.view.approvals[0]?.status).toBe("sent");
    held.open();
    await approving;
    expect(call.view.approvals[0]?.status).toBe("open");
  });

  it("leaves it as sent when the answer was lost on the way after the call was over", async () => {
    const { call, voice } = await live();
    ask(voice);
    const held = gate();
    voice.call.denyWait = held.wait;
    voice.call.denyError = named("TypeError", "fetch failed");
    const denying = call.deny("ap_1");
    await call.hangUp();
    held.open();
    await denying;
    // It may have arrived or not: neither "answered" nor "unanswered" is known.
    expect(call.view.approvals[0]).toMatchObject({ status: "sent", sending: "deny" });
  });

  // What the page gets in the app: the shell answers for a server it could not reach, with a code like the server's own.
  const noAnswer = () => contractError("SERVER_UNREACHABLE", "The Ravi server did not answer.", 502);

  it("leaves it as sent when it was the shell saying that the server did not answer", async () => {
    const { call, voice } = await live();
    ask(voice);
    const held = gate();
    voice.approveWait = held.wait;
    voice.approveError = noAnswer();
    const approving = call.approve("ap_1");
    await call.hangUp();
    held.open();
    await approving;
    // A code is not the server's word when the server was never heard: the yes may have got there.
    expect(call.view.approvals[0]).toMatchObject({ status: "sent", sending: "approve" });
  });

  it("offers the request again when no reply came during the call, and still calls it sent at the end", async () => {
    const { call, media, voice } = await live();
    ask(voice);
    // The network goes while the yes is on its way: the reply, the voice link and the end all fail alike.
    voice.approveError = noAnswer();
    await call.approve("ap_1");
    expect(openApprovals(call.view)[0]).toMatchObject({ status: "open", unconfirmed: "approve" });
    // Not "did not reach Ravi": nobody knows that.
    expect(call.view.notice?.code).toBe("APPROVAL_UNCONFIRMED");
    voice.call.connectResults.push(noAnswer(), noAnswer(), noAnswer());
    voice.call.endError = noAnswer();
    media.peer.setState("failed");
    await until(() => call.view.phase === "ended");
    expect(call.view.endReason).toBe("connection_lost");
    expect(call.view.approvals[0]).toMatchObject({ status: "sent", sending: "approve" });
  });

  // A server on another machine sits behind a proxy, which answers itself when the server does not.
  const proxyAnswer = () =>
    Object.assign(new Error("Ravi gateway returned HTTP 504"), { name: "RaviInternalError", status: 504 });

  it("does not take a proxy's reply in the server's place for the server's refusal", async () => {
    const during = await live();
    ask(during.voice);
    during.voice.approveError = proxyAnswer();
    await during.call.approve("ap_1");
    // The yes may have got there: not "did not reach Ravi", and not a request nobody answered.
    expect(openApprovals(during.call.view)[0]).toMatchObject({ status: "open", unconfirmed: "approve" });
    expect(during.call.view.notice?.code).toBe("APPROVAL_UNCONFIRMED");
    await during.call.hangUp();
    expect(during.call.view.approvals[0]).toMatchObject({ status: "sent", sending: "approve" });

    const after = await live();
    ask(after.voice);
    const held = gate();
    after.voice.approveWait = held.wait;
    after.voice.approveError = proxyAnswer();
    const approving = after.call.approve("ap_1");
    await after.call.hangUp();
    held.open();
    await approving;
    expect(after.call.view.approvals[0]).toMatchObject({ status: "sent", sending: "approve" });
  });

  it("calls an answer the server never decided sent, when the call ends after it was offered again", async () => {
    const { call, voice } = await live({ approvalPendingMs: 15 });
    ask(voice);
    voice.approveDecision = "pending";
    await call.approve("ap_1");
    await until(() => call.view.approvals[0]?.status === "open");
    await call.hangUp();
    // The server has that yes and may still count it: the request was not left unanswered.
    expect(call.view.approvals[0]).toMatchObject({ status: "sent", sending: "approve" });
  });

  it("closes the request when the server says, after the call was over, that it was no longer open", async () => {
    const { call, voice } = await live();
    ask(voice);
    const held = gate();
    voice.approveWait = held.wait;
    voice.approveError = contractError("VOICE_APPROVAL_NOT_OPEN");
    const approving = call.approve("ap_1");
    await call.hangUp();
    held.open();
    await approving;
    // Not "open": nothing is left there that could still expire unanswered.
    expect(call.view.approvals[0]).toMatchObject({ status: "gone", sending: "approve" });
    expect(openApprovals(call.view)).toEqual([]);
  });

  it("closes it too when the server said so during the call and the call ended before the stream said more", async () => {
    const { call, voice } = await live();
    ask(voice);
    // The stream is down: whatever became of the request on the server is not heard here.
    voice.call.emitLocalError("STREAM_DROPPED");
    voice.approveError = contractError("VOICE_APPROVAL_NOT_OPEN", "Approval ap_1 is not open in this call.", 422);
    await call.approve("ap_1");
    expect(call.view.notice?.code).toBe("APPROVAL_GONE");
    expect(openApprovals(call.view)[0]?.status).toBe("open");
    await call.hangUp();
    // The server said the same as it would have after the end: the request does not "expire by itself".
    expect(call.view.approvals[0]).toMatchObject({ status: "gone", sending: "approve" });

    // Any other refusal leaves a request that nobody answered.
    const other = await live();
    ask(other.voice);
    other.voice.approveError = contractError("VOICE_APPROVER_FORBIDDEN", "", 403);
    await other.call.approve("ap_1");
    await other.call.hangUp();
    expect(other.call.view.approvals[0]?.status).toBe("open");
  });

  it("stops saying that no confirmation came once it comes", async () => {
    const lost = await live();
    ask(lost.voice);
    lost.voice.approveError = noAnswer();
    await lost.call.approve("ap_1");
    expect(lost.call.view.notice?.code).toBe("APPROVAL_UNCONFIRMED");
    // The reply was lost, the yes was not: the stream brings what the server made of it.
    lost.voice.call.emit("turn.approval_resolved", { approvalId: "ap_1", decision: "approved" });
    expect(lost.call.view.approvals[0]?.status).toBe("approved");
    expect(lost.call.view.notice).toBeUndefined();

    const slow = await live({ approvalPendingMs: 15 });
    ask(slow.voice);
    slow.voice.approveDecision = "pending";
    await slow.call.approve("ap_1");
    await until(() => slow.call.view.notice?.code === "APPROVAL_UNCONFIRMED");
    // Answered again, and this time the server replies.
    slow.voice.approveDecision = "approved";
    await slow.call.approve("ap_1");
    expect(slow.call.view.approvals[0]?.status).toBe("approved");
    expect(slow.call.view.notice).toBeUndefined();
  });

  it("keeps that a yes is out when a no after it got no reply either", async () => {
    const { call, voice } = await live();
    ask(voice);
    voice.approveError = noAnswer();
    await call.approve("ap_1");
    voice.call.denyError = noAnswer();
    await call.deny("ap_1");
    expect(openApprovals(call.view)[0]).toMatchObject({ status: "open", unconfirmed: "both" });
    await call.hangUp();
    // The server keeps the first answer that reaches it: this is not a request the person refused.
    expect(call.view.approvals[0]?.status).toBe("sent");
    expect(answersOut(call.view.approvals[0]!)).toBe("both");
  });
});

describe("news that is news", () => {
  it("cues no result for a turn that finished with nothing to read", async () => {
    const { voice, cues } = await live();
    voice.call.emit("work.state", { turnId: "t1", state: "running" });
    voice.call.emit("work.state", { turnId: "t1", state: "done" });
    voice.call.emit("turn.completed", { turnId: "t1" });
    expect(cues).toEqual(["connected"]);
    // What the voice was asked to say counts as something to read.
    voice.call.emit("work.state", { turnId: "t2", state: "running" });
    voice.call.emit("agent.transcript", { turnId: "t2", text: "Feito." });
    voice.call.emit("turn.completed", { turnId: "t2" });
    expect(cues).toEqual(["connected", "result"]);
  });

  it("announces again a request whose words the server replaced", async () => {
    const { voice, cues } = await live();
    voice.call.emit("turn.approval_requested", {
      approvalId: "ap_1",
      version: 1,
      digest: "d1",
      text: "Enviar para Ana",
    });
    voice.call.emit("turn.approval_requested", {
      approvalId: "ap_1",
      version: 1,
      digest: "d1",
      text: "Enviar para Ana",
    });
    expect(cues.filter((cue) => cue === "approval")).toHaveLength(1);
    voice.call.emit("turn.approval_requested", {
      approvalId: "ap_1",
      version: 2,
      digest: "d2",
      text: "Enviar para todos",
    });
    expect(cues.filter((cue) => cue === "approval")).toHaveLength(2);
  });
});

describe("when the event stream goes quiet", () => {
  it("says so after a few seconds, and takes it back when news arrives", async () => {
    const { call, voice } = await live({ streamDownNoticeMs: 15 });
    voice.call.emitLocalError("STREAM_DROPPED");
    expect(call.view.notice).toBeUndefined();
    await until(() => call.view.notice?.code === "STREAM_DOWN");
    expect(call.view.phase).toBe("live");
    // The kit keeps trying and keeps failing: it is said once.
    voice.call.emitLocalError("STREAM_DROPPED");
    expect(call.view.notice?.code).toBe("STREAM_DOWN");
    voice.call.emit("call.snapshot", { call: { usage: {} }, openApprovals: [] });
    expect(call.view.streamUp).toBe(true);
    expect(call.view.notice).toBeUndefined();
  });

  it("says nothing about a drop that mends at once", async () => {
    const { call, voice } = await live({ streamDownNoticeMs: 15 });
    voice.call.emitLocalError("STREAM_DROPPED");
    voice.call.emit("usage", { engineSeconds: 5, estimatedCostUsd: 0.004 });
    await tick(40);
    expect(call.view.notice).toBeUndefined();
  });

  it("does not take back another notice when the stream returns", async () => {
    const { call, voice, media } = await live({ streamDownNoticeMs: 15 });
    voice.call.emitLocalError("STREAM_DROPPED");
    await until(() => call.view.notice?.code === "STREAM_DOWN");
    media.micResults.push(named("NotReadableError"));
    await expect(call.setMicrophone("scarlett")).rejects.toThrow();
    expect(call.view.notice?.code).toBe("MIC_SWITCH_FAILED");
    voice.call.emit("usage", { engineSeconds: 5, estimatedCostUsd: 0.004 });
    expect(call.view.notice?.code).toBe("MIC_SWITCH_FAILED");
  });

  it("stops watching when the call ends", async () => {
    const { call, voice } = await live({ streamDownNoticeMs: 15 });
    voice.call.emitLocalError("STREAM_DROPPED");
    await call.hangUp();
    await tick(40);
    expect(call.view.notice).toBeUndefined();
  });
});

describe("the limits of the call", () => {
  it("asks again when the limits could not be read, until it has them", async () => {
    const built = rig({ limitsRetryDelaysMs: [2, 2] });
    built.voice.profileList = [{ id: "default", maxCallMinutes: 10, maxCallCostUsd: 1, maxDailyCostUsd: 5 }];
    built.voice.profileErrors.push(named("TypeError", "fetch failed"), named("TypeError", "fetch failed"));
    await built.call.start({ session: "main" });
    await until(() => built.call.view.limits !== undefined);
    expect(built.voice.profileAsks).toBe(3);
    expect(built.call.view.limits).toEqual({ maxCallMinutes: 10, maxCallCostUsd: 1, maxDailyCostUsd: 5 });
    // Known: it does not keep asking.
    await tick(20);
    expect(built.voice.profileAsks).toBe(3);
  });

  it("stops asking when the call is over", async () => {
    const built = rig({ limitsRetryDelaysMs: [10] });
    for (let i = 0; i < 50; i++) built.voice.profileErrors.push(named("TypeError", "fetch failed"));
    await built.call.start({ session: "main" });
    await until(() => built.voice.profileAsks >= 2);
    await built.call.hangUp();
    const asked = built.voice.profileAsks;
    await tick(50);
    expect(built.voice.profileAsks).toBe(asked);
    expect(built.call.view.limits).toBeUndefined();
  });
});

describe("work that was only waiting when the call ended", () => {
  const queue = (voice: FakeVoice) => {
    voice.call.emit("work.state", { turnId: "t1", state: "queued" });
    voice.call.emit("turn.accepted", { turnId: "t1", text: "primeiro" });
    voice.call.emit("work.state", { turnId: "t2", state: "queued" });
  };
  const states = (call: LiveCall) => call.view.turns.map((turn) => `${turn.id}:${turn.state}`);

  it("is dropped for certain once the hang-up reached the server", async () => {
    const { call, voice } = await live();
    queue(voice);
    await call.hangUp();
    expect(states(call)).toEqual(["t1:queued", "t2:cancelled"]);
  });

  it("is left unknown when the hang-up did not reach the server", async () => {
    const { call, voice } = await live();
    queue(voice);
    voice.call.endError = named("TypeError", "fetch failed");
    await call.hangUp();
    // The server still holds the call: it may hand the second request to the session yet.
    expect(states(call)).toEqual(["t1:queued", "t2:queued"]);
    expect(takenTurns(call.view).map((turn) => turn.id)).toEqual(["t1"]);
  });

  it("is left unknown when the link was lost for good, until the server takes the end", async () => {
    const { call, media, voice } = await live();
    queue(voice);
    const held = gate();
    const remote = voice.call;
    const end = remote.end.bind(remote);
    remote.end = async () => {
      await held.wait;
      return end();
    };
    remote.connectResults.push(named("TypeError", "x"), named("TypeError", "x"), named("TypeError", "x"));
    media.peer.setState("failed");
    await until(() => call.view.phase === "ended");
    expect(states(call)).toEqual(["t1:queued", "t2:queued"]);
    held.open();
    await until(() => states(call)[1] === "t2:cancelled");
  });

  it("is dropped when the server itself says the call is over", async () => {
    const { call, voice } = await live();
    queue(voice);
    voice.shown.push({ state: "ended", endedReason: "daemon_restart" });
    voice.call.streamEnds();
    await until(() => call.view.phase === "ended");
    expect(states(call)).toEqual(["t1:queued", "t2:cancelled"]);
  });

  it("is left unknown when the stream was down by the time the call was found ended", async () => {
    const { call, voice } = await live();
    queue(voice);
    voice.shown.push({ state: "ended", endedReason: "limit" });
    // No news since the stream dropped: the session may have taken the second request meanwhile.
    voice.call.emitLocalError("STREAM_DROPPED");
    expect(call.view.streamUp).toBe(false);
    voice.call.emitLocalError("STREAM_DROPPED");
    await until(() => call.view.phase === "ended");
    expect(call.view.endReason).toBe("limit");
    expect(states(call)).toEqual(["t1:queued", "t2:queued"]);
  });

  it("is left unknown when the person hangs up with the stream down, though the end reached the server", async () => {
    const { call, voice } = await live();
    queue(voice);
    voice.shown.push(named("TypeError", "fetch failed"));
    voice.call.emitLocalError("STREAM_DROPPED");
    voice.call.emitLocalError("STREAM_DROPPED");
    await until(() => voice.shown.length === 0);
    expect(call.view.streamUp).toBe(false);
    await call.hangUp();
    expect(voice.call.log).toContain("end");
    expect(states(call)).toEqual(["t1:queued", "t2:queued"]);
  });

  it("is left unknown when the key stops working: the server was not heard, and is not asked to end", async () => {
    const { call, media, voice } = await live();
    queue(voice);
    voice.call.connectResults.push(
      Object.assign(new Error("expired"), { name: "RaviAuthError", status: 401, reason: "expired" }),
    );
    media.peer.setState("failed");
    await until(() => call.view.phase === "ended");
    expect(call.view.endReason).toBe("key_expired");
    // The server does not end a call because its key ran out: the queue may yet reach the session.
    expect(states(call)).toEqual(["t1:queued", "t2:queued"]);
    expect(voice.call.log).not.toContain("end");
  });
});
