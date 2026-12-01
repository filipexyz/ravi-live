/**
 * One live call, from microphone to hang-up.
 *
 * Built on `@ravi-os/voice`: the kit's `createRaviVoice` opens the call and its `RaviVoiceCall`
 * streams the events. The media side is the app's own. The voice is reached over WebRTC and the
 * daemon only brokers the offer, so this file follows the documented offer sequence (gather ICE
 * first, send one complete offer), keeps the link alive across network drops by re-offering on the
 * same call, and reads the two audio levels that are the only real-time signal a call has.
 */

import { contractCode, type Failure, isAuthFailure, microphoneFailure, serverFailure } from "./errors.js";
import { gatheredOffer, peerConnected } from "./ice.js";
import { type LevelReader, meterStream, silentLevel } from "./levels.js";
import { type CallAction, reduce, type VoiceEventLike } from "./reduce.js";
import { createStore, type Store } from "./store.js";
import { type CallPhase, type CallView, currentTurn, emptyCall, isInCall, type Limits, openApprovals } from "./view.js";

// ---------------------------------------------------------------------------
// What this file needs from the kit (the kit's own types satisfy these)
// ---------------------------------------------------------------------------

export interface StartedCallInfo {
  callId: string;
  profileId?: string;
  lastSeq?: number;
  sdpAnswer?: string | null;
}

export interface VoiceCallLike {
  readonly id: string;
  readonly info: StartedCallInfo;
  on(type: "*", listener: (event: VoiceEventLike) => void): () => void;
  follow(): Promise<void>;
  close(): void;
  silence(): Promise<unknown>;
  cancelTurn(turn?: string): Promise<unknown>;
  deny(approvalId: string): Promise<unknown>;
  connect(offer?: string): Promise<{ sdpAnswer?: string | null }>;
  end(): Promise<unknown>;
}

export interface VoiceApi {
  start(
    session: string,
    options: { mode: "live"; offer: string; profile?: string; liveVoice?: string; language?: string },
  ): Promise<VoiceCallLike>;
  profiles(): Promise<{ profiles: Array<{ id: string } & Limits> }>;
  client: {
    voice: {
      calls: {
        list(options: {
          active: boolean;
        }): Promise<{ calls: Array<{ id: string; sessionName: string; state: string }> }>;
        show(call: string): Promise<{ call: { state: string; endedReason?: string } }>;
        end(call: string): Promise<unknown>;
        approve(
          call: string,
          approval: string,
          options: { execute: boolean; version: string; digest: string },
        ): Promise<{ decision?: string }>;
      };
    };
  };
}

/** Browser pieces, injectable so the controller runs under test without a browser. */
export interface MediaDeps {
  getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream>;
  createPeer(): RTCPeerConnection;
  createAudio(): HTMLAudioElement;
  createAudioContext(): AudioContext;
  createStream(tracks: MediaStreamTrack[]): MediaStream;
}

export type Cue = "connected" | "approval" | "result" | "ended" | "warning";

export interface LiveCallOptions {
  voice: VoiceApi;
  media?: Partial<MediaDeps>;
  now?: () => number;
  /** Short sounds and menu-bar changes hang off these moments. */
  onCue?: (cue: Cue) => void;
  log?: (message: string, detail?: unknown) => void;
  /**
   * Label of the data channel added to the offer, or `null` for an audio-only offer. The daemon
   * allows no events on it; it is there because the documented offer has one.
   */
  eventsChannel?: string | null;
  iceTimeoutMs?: number;
  mediaTimeoutMs?: number;
  micTimeoutMs?: number;
  /** How long a `disconnected` link may recover by itself before the app re-offers. */
  unstableGraceMs?: number;
  reconnectDelaysMs?: number[];
  /** Waits between tries to open a call while the server still holds the one just ended. */
  leftoverRetryDelaysMs?: number[];
}

export interface StartRequest {
  session: string;
  profile?: string;
  liveVoice?: string;
  language?: string;
  micDeviceId?: string;
  outputDeviceId?: string;
}

export interface Levels {
  you: number;
  ravi: number;
  youSpeaking: boolean;
  raviSpeaking: boolean;
}

const DEFAULT_EVENTS_CHANNEL = "oai-events";
const HUSH_MIN_MS = 400;
const HUSH_QUIET_MS = 700;
const HUSH_MAX_MS = 30_000;
const APPROVAL_PENDING_MS = 12_000;
/** The server closes the live voice before it lets go of an ended call: up to about five seconds. */
const LEFTOVER_RETRY_DELAYS_MS = [400, 800, 1500, 3000];
/** A spoken "no" older than this is not acted on when it arrives late. */
const SPOKEN_DENY_MAX_AGE_MS = 60_000;

class StageFailure extends Error {
  constructor(readonly failure: Failure) {
    super(failure.code);
  }
}

export class LiveCall {
  readonly store: Store<CallView> = createStore(emptyCall());

  private readonly voice: VoiceApi;
  private readonly media: MediaDeps;
  private readonly now: () => number;
  private readonly options: LiveCallOptions;

  /** Bumped by every start and every end: a continuation from an older call sees it and stops. */
  private generation = 0;
  private call: VoiceCallLike | null = null;
  private mic: MediaStream | null = null;
  /** Copies of the microphone track that stay on while muted, so the meter can say "you are muted". */
  private meterTracks: MediaStreamTrack[] = [];
  private peer: RTCPeerConnection | null = null;
  private audio: HTMLAudioElement | null = null;
  private context: AudioContext | null = null;
  private youMeter: LevelReader = silentLevel;
  private raviMeter: LevelReader = silentLevel;
  private offEvents: (() => void) | null = null;
  private outputDeviceId: string | undefined;
  private unstableTimer: ReturnType<typeof setTimeout> | null = null;
  private hushTimer: ReturnType<typeof setInterval> | null = null;
  private reconnecting = false;
  private streamDrops = 0;
  private warned = new Set<string>();
  /** Counts microphone switches, so a slow one that was overtaken is dropped. */
  private micSwitch = 0;
  /** An end did not reach the server: a call may be open there with nobody on it. */
  private strays = false;

  constructor(options: LiveCallOptions) {
    this.options = options;
    this.voice = options.voice;
    this.now = options.now ?? (() => Date.now());
    this.media = { ...browserMedia(), ...options.media };
  }

  get view(): CallView {
    return this.store.get();
  }

  /** A fresh read, for checks after an `await` (the phase can change while waiting). */
  private phase(): CallPhase {
    return this.store.get().phase;
  }

  /** Read once per frame while the panel is visible. */
  levels(): Levels {
    const you = this.youMeter.read();
    const ravi = this.raviMeter.read();
    const view = this.view;
    return {
      // Kept while muted on purpose: speaking into a muted microphone is worth showing.
      you,
      ravi: view.hushed ? 0 : ravi,
      youSpeaking: this.youMeter.speaking(),
      raviSpeaking: !view.hushed && this.raviMeter.speaking(),
    };
  }

  // -------------------------------------------------------------------------
  // Open
  // -------------------------------------------------------------------------

  async start(request: StartRequest): Promise<void> {
    if (isInCall(this.view)) return;
    const generation = ++this.generation;
    const stale = () => generation !== this.generation;
    this.releaseMedia();
    this.outputDeviceId = request.outputDeviceId;
    this.streamDrops = 0;
    this.warned.clear();
    this.dispatch({ type: "start", session: request.session, at: this.now() });

    let opened: VoiceCallLike | null = null;
    let peer: RTCPeerConnection | null = null;
    try {
      // 1. Microphone. Nothing else is worth doing without it.
      const mic = await this.openMicrophone(request.micDeviceId);
      if (stale()) return stopTracks(mic);
      this.mic = mic;
      // Mute can be pressed while the microphone is still opening.
      applyMute(mic, this.view.muted);
      this.context = this.media.createAudioContext();
      void this.context.resume?.().catch(() => undefined);
      this.youMeter = this.meterMicrophone(mic);
      this.watchMicrophone(mic, generation);

      // 2. One complete offer: candidates gathered before it leaves.
      this.dispatch({ type: "step", step: "offer" });
      peer = this.buildPeer(mic);
      this.peer = peer;
      const offer = await this.stage("MEDIA_FAILED", () => gatheredOffer(peer!, this.options.iceTimeoutMs ?? 2500));
      if (stale()) return;

      // 3. The server opens the call and brokers the offer.
      this.dispatch({ type: "step", step: "server" });
      opened = await this.openCall(request, offer);
      if (stale()) {
        void opened.end().catch(() => undefined);
        return;
      }
      this.adopt(opened, generation);
      this.dispatch({
        type: "opened",
        callId: opened.id,
        profileId: opened.info.profileId,
        lastSeq: opened.info.lastSeq ?? 0,
        at: this.now(),
      });
      void this.loadLimits(opened.info.profileId, generation);

      // 4. Media.
      this.dispatch({ type: "step", step: "media" });
      const answer = opened.info.sdpAnswer;
      if (!answer) throw new StageFailure({ code: "LIVE_REFUSED", detail: "no answer" });
      await this.stage("MEDIA_FAILED", async () => {
        await peer!.setRemoteDescription({ type: "answer", sdp: answer });
        await peerConnected(peer!, this.options.mediaTimeoutMs ?? 15_000);
      });
      if (stale()) return;
      // The call can end while the audio was still connecting (a cap, a revoked key).
      if (this.view.phase !== "starting") return;
      this.watchPeer(peer, generation);
      this.dispatch({ type: "live" });
      this.cue("connected");
    } catch (error) {
      if (stale()) return;
      const failure = error instanceof StageFailure ? error.failure : serverFailure(error);
      this.log("start failed", { failure, error: String(error) });
      this.generation++;
      if (opened) void opened.end().catch(() => undefined);
      this.call = null;
      this.releaseMedia();
      this.dispatch({ type: "failed", code: failure.code, detail: failure.detail, at: this.now() });
    }
  }

  private async openMicrophone(deviceId: string | undefined): Promise<MediaStream> {
    const attempt = (id: string | undefined) =>
      withTimeout(
        this.media.getUserMedia({ audio: microphoneConstraints(id) }),
        this.options.micTimeoutMs ?? 20_000,
        "TimeoutError",
        // Answered after everyone stopped waiting: do not leave the microphone open.
        stopTracks,
      );
    try {
      return await attempt(deviceId);
    } catch (error) {
      // The remembered microphone is gone (unplugged headset): fall back to the default one.
      const name = String((error as { name?: unknown } | null)?.name ?? "");
      if (deviceId && (name === "OverconstrainedError" || name === "NotFoundError")) {
        try {
          return await attempt(undefined);
        } catch (second) {
          throw new StageFailure(microphoneFailure(second));
        }
      }
      throw new StageFailure(microphoneFailure(error));
    }
  }

  private async openCall(request: StartRequest, offer: string): Promise<VoiceCallLike> {
    const options = {
      mode: "live" as const,
      offer,
      ...(request.profile ? { profile: request.profile } : {}),
      ...(request.liveVoice ? { liveVoice: request.liveVoice } : {}),
      ...(request.language ? { language: request.language } : {}),
    };
    try {
      return await this.voice.start(request.session, options);
    } catch (error) {
      // A call this device left open (a crash, a closed lid) blocks the next one. It is ours to end.
      if (contractCode(error) !== "VOICE_CALL_ACTIVE") throw error;
      if (!(await this.endLeftoverCalls(request.session))) throw error;
      // The server only lets go once the live voice has closed, which takes a moment.
      let last: unknown = error;
      for (const delay of this.options.leftoverRetryDelaysMs ?? LEFTOVER_RETRY_DELAYS_MS) {
        await sleep(delay);
        try {
          return await this.voice.start(request.session, options);
        } catch (again) {
          if (contractCode(again) !== "VOICE_CALL_ACTIVE") throw again;
          last = again;
        }
      }
      throw last;
    }
  }

  private async endLeftoverCalls(session: string): Promise<boolean> {
    try {
      const listed = await this.voice.client.voice.calls.list({ active: true });
      const mine = listed.calls.filter((call) => call.sessionName === session && call.state !== "ended");
      if (!mine.length) return false;
      await Promise.all(mine.map((call) => this.voice.client.voice.calls.end(call.id).catch(() => undefined)));
      return true;
    } catch (error) {
      this.log("could not end leftover calls", String(error));
      return false;
    }
  }

  private async loadLimits(profileId: string | undefined, generation: number): Promise<void> {
    if (!profileId) return;
    try {
      const { profiles } = await this.voice.profiles();
      const profile = profiles.find((item) => item.id === profileId);
      if (!profile || generation !== this.generation) return;
      this.dispatch({
        type: "limits",
        limits: {
          maxCallMinutes: profile.maxCallMinutes,
          maxCallCostUsd: profile.maxCallCostUsd,
          maxDailyCostUsd: profile.maxDailyCostUsd,
        },
      });
    } catch (error) {
      // The countdown falls back to the daemon's defaults.
      this.log("could not read the profile limits", String(error));
    }
  }

  private async stage<T>(code: Failure["code"], run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      throw new StageFailure({ code, detail: error instanceof Error ? error.message : String(error) });
    }
  }

  // -------------------------------------------------------------------------
  // Media
  // -------------------------------------------------------------------------

  private buildPeer(mic: MediaStream): RTCPeerConnection {
    const peer = this.media.createPeer();
    for (const track of mic.getAudioTracks()) peer.addTrack(track, mic);
    const channel = this.options.eventsChannel === undefined ? DEFAULT_EVENTS_CHANNEL : this.options.eventsChannel;
    if (channel) peer.createDataChannel(channel);
    peer.addEventListener("track", (event) => {
      if (event.track.kind === "audio") this.attachVoice(event.track);
    });
    return peer;
  }

  /** Ravi's voice: play it, route it to the chosen output, and meter it. */
  private attachVoice(track: MediaStreamTrack): void {
    // Built from the track itself: `event.streams` can be empty.
    const stream = this.media.createStream([track]);
    const audio = this.audio ?? this.media.createAudio();
    this.audio = audio;
    audio.autoplay = true;
    audio.srcObject = stream;
    audio.muted = this.view.hushed;
    if (this.outputDeviceId) void applySink(audio, this.outputDeviceId).catch((error) => this.sinkFailed(error));
    void audio.play().catch((error) => {
      this.log("playback did not start", String(error));
      this.notice("AUDIO_BLOCKED");
    });
    this.raviMeter.close();
    this.raviMeter = this.context
      ? meterStream(this.context, stream, { threshold: 0.2, holdMs: 600, now: this.now })
      : silentLevel;
  }

  private watchPeer(peer: RTCPeerConnection, generation: number): void {
    peer.addEventListener("connectionstatechange", () => {
      if (peer !== this.peer || generation !== this.generation) return;
      const state = peer.connectionState;
      if (state === "connected") {
        if (this.reconnecting) return;
        this.clearUnstable();
        this.dispatch({ type: "link", link: "connected" });
      } else if (state === "disconnected") {
        // The old link may flap while its replacement connects: that is already being handled.
        if (this.reconnecting) return;
        this.dispatch({ type: "link", link: "unstable" });
        this.clearUnstable();
        this.unstableTimer = setTimeout(() => void this.reconnect(generation), this.options.unstableGraceMs ?? 3500);
      } else if (state === "failed") {
        void this.reconnect(generation);
      }
    });
  }

  /**
   * The link is gone. A fresh offer on the same call puts the voice back with the conversation so
   * far, as long as the server still holds the call; otherwise the call is over.
   */
  private async reconnect(generation: number): Promise<void> {
    if (this.reconnecting || generation !== this.generation) return;
    const call = this.call;
    if (!call || !this.mic || this.view.phase !== "live") return;
    this.reconnecting = true;
    this.clearUnstable();
    this.dispatch({ type: "reconnecting" });
    this.dispatch({ type: "link", link: "lost" });
    const delays = this.options.reconnectDelaysMs ?? [0, 1000, 2500, 5000];
    try {
      for (const delay of delays) {
        if (delay) await sleep(delay);
        if (generation !== this.generation || this.phase() !== "reconnecting") return;
        // Read now, not once: the microphone can be switched or unplugged while this runs.
        const mic: MediaStream | null = this.mic;
        if (!mic) break;
        const peer = this.buildPeer(mic);
        try {
          const offer = await gatheredOffer(peer, this.options.iceTimeoutMs ?? 2500);
          const fresh = await call.connect(offer);
          if (!fresh.sdpAnswer) throw new Error("no answer");
          await peer.setRemoteDescription({ type: "answer", sdp: fresh.sdpAnswer });
          await peerConnected(peer, this.options.mediaTimeoutMs ?? 15_000);
          if (generation !== this.generation || this.phase() !== "reconnecting") {
            peer.close();
            return;
          }
          const old = this.peer;
          this.peer = peer;
          old?.close();
          this.clearUnstable();
          this.watchPeer(peer, generation);
          this.dispatch({ type: "live" });
          // The microphone changed while the new link was connecting: send the one in use now.
          if (this.mic && this.mic !== mic) void this.sendMicrophone(peer, this.mic);
          return;
        } catch (error) {
          peer.close();
          const code = contractCode(error);
          this.log("reconnect attempt failed", { code, error: String(error) });
          if (isCallGone(error)) return this.endLocally("connection_lost", generation);
          if (isAuthFailure(error)) return this.endLocally(authReason(error), generation);
        }
      }
      // Giving up here does not end anything on the server, where the call is still open and
      // still counted: say so.
      this.endLocally("connection_lost", generation, true);
    } finally {
      this.reconnecting = false;
    }
  }

  private async sendMicrophone(peer: RTCPeerConnection, mic: MediaStream): Promise<void> {
    const track = mic.getAudioTracks()[0];
    if (!track) return;
    track.enabled = !this.view.muted;
    try {
      for (const sender of peer.getSenders()) {
        if (!sender.track || sender.track.kind === "audio") await sender.replaceTrack(track);
      }
    } catch (error) {
      this.log("could not send the current microphone", String(error));
    }
  }

  /**
   * The meter reads copies of the microphone tracks: muting disables the tracks that are sent, and
   * the copies keep hearing, so the screen can tell someone they are speaking while muted.
   */
  private meterMicrophone(mic: MediaStream, onlyTrack?: MediaStreamTrack): LevelReader {
    this.youMeter.close();
    for (const copy of this.meterTracks) copy.stop();
    this.meterTracks = [];
    if (!this.context) return silentLevel;
    const tracks = onlyTrack ? [onlyTrack] : mic.getAudioTracks();
    try {
      this.meterTracks = tracks.map((track) => {
        const copy = track.clone();
        copy.enabled = true;
        return copy;
      });
      return meterStream(this.context, this.media.createStream(this.meterTracks), { now: this.now });
    } catch (error) {
      this.log("could not meter the microphone", String(error));
      return silentLevel;
    }
  }

  private watchMicrophone(mic: MediaStream, generation: number): void {
    for (const track of mic.getAudioTracks()) {
      track.addEventListener("ended", () => {
        if (generation !== this.generation || this.mic !== mic || !isInCall(this.view)) return;
        // Unplugged mid-call: move to whatever the system now calls the default.
        void this.switchMicrophone(undefined).catch(() => this.notice("MIC_LOST"));
      });
    }
  }

  /** The person picked another microphone. When it does not open, the call stays on the one it had. */
  async setMicrophone(deviceId: string | undefined): Promise<void> {
    const generation = this.generation;
    try {
      await this.switchMicrophone(deviceId);
    } catch (error) {
      if (generation === this.generation && isInCall(this.view)) this.notice("MIC_SWITCH_FAILED");
      throw error;
    }
  }

  private async switchMicrophone(deviceId: string | undefined): Promise<void> {
    if (!isInCall(this.view) || !this.peer) return;
    const generation = this.generation;
    const order = ++this.micSwitch;
    // A later switch, or the end of the call, makes this one pointless.
    const overtaken = () => generation !== this.generation || order !== this.micSwitch;
    const fresh = await this.media.getUserMedia({ audio: microphoneConstraints(deviceId) });
    const track = fresh.getAudioTracks()[0];
    if (overtaken() || !track || !this.peer) return stopTracks(fresh);
    // Muted before it is sent, never after.
    track.enabled = !this.view.muted;
    try {
      for (const sender of this.peer.getSenders()) {
        if (!sender.track || sender.track.kind === "audio") await sender.replaceTrack(track);
      }
    } catch (error) {
      stopTracks(fresh);
      throw error;
    }
    if (overtaken()) return stopTracks(fresh);
    const old = this.mic;
    this.mic = fresh;
    if (old) stopTracks(old);
    track.enabled = !this.view.muted;
    this.youMeter = this.meterMicrophone(fresh, track);
    this.watchMicrophone(fresh, generation);
  }

  async setOutput(deviceId: string | undefined): Promise<void> {
    this.outputDeviceId = deviceId;
    if (!this.audio) return;
    try {
      await applySink(this.audio, deviceId ?? "");
    } catch (error) {
      this.sinkFailed(error);
    }
  }

  private sinkFailed(error: unknown): void {
    this.log("could not switch the output", String(error));
    this.notice("OUTPUT_FAILED");
  }

  // -------------------------------------------------------------------------
  // Events
  // -------------------------------------------------------------------------

  private adopt(call: VoiceCallLike, generation: number): void {
    this.call = call;
    this.offEvents = call.on("*", (event) => this.onEvent(event, generation));
    void call
      .follow()
      .catch((error) => this.log("event stream stopped", String(error)))
      .then(() => this.onStreamClosed(call, generation));
  }

  private onEvent(event: VoiceEventLike, generation: number): void {
    if (generation !== this.generation) return;
    const before = this.view;
    this.dispatch({ type: "event", event, at: this.now() });
    const data = event.data ?? {};
    // Any real event means the stream is back. A snapshot opens every attempt, also failing ones.
    if (event.type !== "error" && event.type !== "call.snapshot") this.streamDrops = 0;
    switch (event.type) {
      case "call.ended":
        this.generation++;
        this.releaseMedia();
        this.cue("ended");
        return;
      case "turn.approval_requested":
      case "call.snapshot": {
        // Also from a snapshot: a request made while the stream was down arrives that way first.
        const known = new Set(before.approvals.map((item) => item.id));
        if (openApprovals(this.view).some((item) => !known.has(item.id))) this.cue("approval");
        return;
      }
      case "agent.state":
        if (data.hint === "spoken_deny") this.onSpokenDeny(event);
        return;
      case "turn.completed":
        this.cue("result");
        return;
      case "error":
        if (data.code === "STREAM_DROPPED") {
          this.streamDrops += 1;
          // The kit retries for ever, also on a key that stopped working. Find out which it is.
          if (this.streamDrops === 2 || this.streamDrops % 6 === 0) void this.probe(generation);
        } else if (data.code !== "LISTENER_FAILED") {
          // The server's own wording stays out of the screen; it is still worth a line in the log.
          this.log("the server reported a problem", data);
        }
        return;
    }
  }

  /**
   * The person said "no" while a request was open. The server leaves the refusal to the app. Voice
   * may refuse and never approve, and it only refuses a request made before the "no" was said.
   */
  private onSpokenDeny(event: VoiceEventLike): void {
    const open = this.view.approvals.filter((item) => item.status === "open");
    const only = open.length === 1 ? open[0] : undefined;
    if (!only || !isInCall(this.view)) return;
    if (only.requestedSeq === undefined || event.seq <= only.requestedSeq) return;
    const saidAt = typeof event.createdAt === "number" && event.createdAt > 0 ? event.createdAt : this.now();
    if (this.now() - saidAt > SPOKEN_DENY_MAX_AGE_MS) return;
    void this.deny(only.id);
  }

  /** The stream stopped retrying. If nobody ended the call, ask the server what happened. */
  private onStreamClosed(call: VoiceCallLike, generation: number): void {
    if (generation !== this.generation || this.call !== call) return;
    if (!isInCall(this.view)) return;
    void this.probe(generation, true);
  }

  private async probe(generation: number, streamClosed = false): Promise<void> {
    const call = this.call;
    if (!call || generation !== this.generation) return;
    try {
      const shown = await this.voice.client.voice.calls.show(call.id);
      if (generation !== this.generation) return;
      if (shown.call.state === "ended") this.endLocally(shown.call.endedReason || "ended", generation);
      else if (streamClosed) this.endLocally("stream_closed", generation, true);
    } catch (error) {
      if (generation !== this.generation) return;
      if (isAuthFailure(error)) this.endLocally(authReason(error), generation);
      else if (isCallGone(error)) this.endLocally("ended", generation);
      // Otherwise the server is unreachable: the kit keeps trying and `streamUp` stays false.
    }
  }

  // -------------------------------------------------------------------------
  // Controls
  // -------------------------------------------------------------------------

  setMuted(muted: boolean): void {
    if (!isInCall(this.view)) return;
    if (this.mic) applyMute(this.mic, muted);
    this.dispatch({ type: "muted", muted });
  }

  /**
   * Silence Ravi now. Nothing on the server stops the voice, so the app mutes its playback until
   * the sentence being said is over, then lets the voice back in.
   */
  hush(): void {
    if (this.view.phase !== "live" || this.view.hushed) return;
    const startedAt = this.now();
    this.setHushed(true);
    void this.call?.silence().catch(() => undefined);
    this.hushTimer = setInterval(() => {
      // The panel may be hidden and nobody reading the meter: keep it fed.
      this.raviMeter.read();
      const waited = this.now() - startedAt;
      if ((waited > HUSH_MIN_MS && this.raviMeter.quietFor() > HUSH_QUIET_MS) || waited > HUSH_MAX_MS) {
        this.setHushed(false);
      }
    }, 120);
  }

  unhush(): void {
    this.setHushed(false);
  }

  private setHushed(hushed: boolean): void {
    if (this.hushTimer) clearInterval(this.hushTimer);
    this.hushTimer = null;
    if (this.audio) this.audio.muted = hushed;
    if (this.view.hushed !== hushed) this.dispatch({ type: "hushed", hushed });
  }

  /** Cancels the work the session is doing (the running turn, else the next queued one). */
  async cancelWork(turnId?: string): Promise<void> {
    const id = turnId ?? currentTurn(this.view)?.id;
    if (!id || !this.call) return;
    try {
      await this.call.cancelTurn(id);
    } catch (error) {
      if (contractCode(error) !== "VOICE_TURN_NOT_FOUND") this.notice("CANCEL_FAILED");
    }
  }

  /** A tap, never a spoken yes. Sends the version and digest the card showed. */
  async approve(approvalId: string): Promise<void> {
    const call = this.call;
    const item = this.view.approvals.find((approval) => approval.id === approvalId);
    if (!call || !item || item.status !== "open" || !isInCall(this.view)) return;
    const generation = this.generation;
    this.dispatch({ type: "approval-sending", approvalId, choice: "approve" });
    try {
      await this.voice.client.voice.calls.approve(call.id, approvalId, {
        execute: true,
        version: String(item.version),
        digest: item.digest,
      });
      // The answer may be "pending": `turn.approval_resolved` is the truth. Do not wait for ever.
      setTimeout(() => {
        if (generation === this.generation) this.dispatch({ type: "approval-reopen", approvalId });
      }, APPROVAL_PENDING_MS);
    } catch (error) {
      if (generation !== this.generation) return;
      this.dispatch({ type: "approval-reopen", approvalId });
      this.notice(approvalNotice(error));
    }
  }

  async deny(approvalId: string): Promise<void> {
    const call = this.call;
    const item = this.view.approvals.find((approval) => approval.id === approvalId);
    if (!call || !item || item.status !== "open" || !isInCall(this.view)) return;
    const generation = this.generation;
    this.dispatch({ type: "approval-sending", approvalId, choice: "deny" });
    try {
      await call.deny(approvalId);
      setTimeout(() => {
        if (generation === this.generation) this.dispatch({ type: "approval-reopen", approvalId });
      }, APPROVAL_PENDING_MS);
    } catch (error) {
      if (generation !== this.generation) return;
      this.dispatch({ type: "approval-reopen", approvalId });
      this.notice(approvalNotice(error));
    }
  }

  /** Hang up. Work already running keeps going in the session. */
  async hangUp(): Promise<void> {
    const view = this.view;
    const call = this.call;
    if (!isInCall(view)) return;
    const generation = ++this.generation;
    this.releaseMedia();
    if (view.phase === "starting") {
      // The person gave up while it was connecting: there is no call to show as ended.
      this.dispatch({ type: "reset" });
    } else {
      this.dispatch({ type: "ended-locally", reason: "ended", at: this.now(), byYou: true });
      this.cue("ended");
    }
    if (call) {
      // The kit closes its stream before ending, so no `call.ended` will arrive for this one.
      await this.endOnServer(call);
    }
    if (generation === this.generation) this.call = null;
  }

  /**
   * Ends calls this device opened and nobody is on any more: the app crashed or quit mid-call, or
   * an end never reached the server. An open call is counted by the minute, so this runs when the
   * app starts and again after any end that failed.
   */
  async endStrayCalls(force = false): Promise<void> {
    if ((!force && !this.strays) || isInCall(this.view)) return;
    try {
      const listed = await this.voice.client.voice.calls.list({ active: true });
      // A call opened while the list was on its way is in it, and it is not a stray.
      if (isInCall(this.view)) return;
      const open = listed.calls.filter((call) => call.state !== "ended" && call.state !== "ending");
      await Promise.all(open.map((call) => this.voice.client.voice.calls.end(call.id)));
      this.strays = false;
    } catch (error) {
      if (!isAuthFailure(error)) this.strays = true;
      this.log("could not end stray calls", String(error));
    }
  }

  private async endOnServer(call: VoiceCallLike): Promise<void> {
    try {
      await call.end();
    } catch (error) {
      if (isCallGone(error) || isAuthFailure(error)) return;
      this.strays = true;
      this.log("ending the call failed", String(error));
    }
  }

  /** Back to idle after an ended or failed call. */
  dismiss(): void {
    if (isInCall(this.view)) return;
    this.dispatch({ type: "reset" });
  }

  clearNotice(): void {
    this.dispatch({ type: "notice-clear" });
  }

  /** Called by the UI clock: one cue when a cap is close. */
  warnOnce(kind: "time" | "cost"): void {
    if (this.warned.has(kind) || !isInCall(this.view)) return;
    this.warned.add(kind);
    this.cue("warning");
  }

  dispose(): void {
    void this.hangUp();
    this.generation++;
    this.releaseMedia();
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  /**
   * The app stops being on the call. `endOnServer` is for when the server does not know: it still
   * holds the call open, and only an explicit end stops the count.
   */
  private endLocally(reason: string, generation: number, endOnServer = false): void {
    if (generation !== this.generation) return;
    this.generation++;
    const call = this.call;
    this.call = null;
    this.releaseMedia();
    this.dispatch({ type: "ended-locally", reason, at: this.now() });
    this.cue("ended");
    if (!call) return;
    if (endOnServer) void this.endOnServer(call);
    else call.close();
  }

  private releaseMedia(): void {
    this.clearUnstable();
    if (this.hushTimer) clearInterval(this.hushTimer);
    this.hushTimer = null;
    this.offEvents?.();
    this.offEvents = null;
    this.youMeter.close();
    this.raviMeter.close();
    this.youMeter = silentLevel;
    this.raviMeter = silentLevel;
    if (this.mic) stopTracks(this.mic);
    this.mic = null;
    for (const copy of this.meterTracks) copy.stop();
    this.meterTracks = [];
    try {
      this.peer?.close();
    } catch {
      // Already closed.
    }
    this.peer = null;
    if (this.audio) {
      this.audio.pause?.();
      this.audio.srcObject = null;
    }
    this.audio = null;
    void this.context?.close?.().catch(() => undefined);
    this.context = null;
    this.reconnecting = false;
  }

  private clearUnstable(): void {
    if (this.unstableTimer) clearTimeout(this.unstableTimer);
    this.unstableTimer = null;
  }

  private notice(code: string, detail?: string): void {
    this.dispatch({ type: "notice", code, detail, at: this.now() });
  }

  private cue(cue: Cue): void {
    try {
      this.options.onCue?.(cue);
    } catch (error) {
      this.log("cue failed", String(error));
    }
  }

  private dispatch(action: CallAction): void {
    this.store.update((view) => reduce(view, action));
  }

  private log(message: string, detail?: unknown): void {
    this.options.log?.(message, detail);
  }
}

// ---------------------------------------------------------------------------

/** Echo cancellation matters most: many people talk to a Mac through its speakers. */
export function microphoneConstraints(deviceId: string | undefined): MediaTrackConstraints {
  return {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    channelCount: 1,
    ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
  };
}

function browserMedia(): MediaDeps {
  return {
    getUserMedia: (constraints) => navigator.mediaDevices.getUserMedia(constraints),
    createPeer: () => new RTCPeerConnection(),
    createAudio: () => new Audio(),
    createAudioContext: () => new AudioContext(),
    createStream: (tracks) => new MediaStream(tracks),
  };
}

async function applySink(audio: HTMLAudioElement, deviceId: string): Promise<void> {
  const target = audio as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
  if (typeof target.setSinkId !== "function") return;
  await target.setSinkId(deviceId);
}

function stopTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) track.stop();
}

function applyMute(stream: MediaStream, muted: boolean): void {
  for (const track of stream.getAudioTracks()) track.enabled = !muted;
}

function authReason(error: unknown): string {
  return serverFailure(error).code === "KEY_EXPIRED" ? "key_expired" : "key_invalid";
}

const GONE_CODES = new Set([
  "VOICE_APPROVAL_NOT_OPEN",
  "VOICE_NOT_AN_APPROVAL",
  "VOICE_CALL_NOT_ACTIVE",
  "VOICE_CALL_ENDED",
  "VOICE_CALL_NOT_FOUND",
]);

/** The server no longer has this call for this device: retrying it is pointless. */
function isCallGone(error: unknown): boolean {
  const code = contractCode(error);
  return code === "VOICE_CALL_ENDED" || code === "VOICE_CALL_NOT_FOUND" || code === "VOICE_CALL_FORBIDDEN";
}

function approvalNotice(error: unknown): string {
  const code = contractCode(error);
  // Answered, expired, or the call it belonged to is over: there is nothing left to tap.
  if (GONE_CODES.has(code)) return "APPROVAL_GONE";
  if (code === "VOICE_APPROVAL_MISMATCH") return "APPROVAL_CHANGED";
  if (code === "VOICE_APPROVER_FORBIDDEN" || code === "VOICE_CALL_FORBIDDEN") return "APPROVAL_FORBIDDEN";
  return "APPROVAL_FAILED";
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withTimeout<T>(promise: Promise<T>, ms: number, name: string, late?: (value: T) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const error = new Error("timed out");
      error.name = name;
      reject(error);
      // Whatever arrives from now on has nobody waiting for it.
      if (late) promise.then(late, () => undefined);
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
