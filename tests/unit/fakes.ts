/** Stand-ins for the browser and for `@ravi-os/voice`, so the call controller runs under Node. */

import type { MediaDeps, StartedCallInfo, VoiceApi, VoiceCallLike } from "../../src/core/live-call.js";
import type { VoiceEventLike } from "../../src/core/reduce.js";

export function contractError(code: string, message = code, status = 400): Error {
  return Object.assign(new Error(message), { name: "RaviContractError", code, status });
}

export function named(name: string, message = name): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}

export async function until(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error("until: timed out");
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

export const tick = (ms = 0) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class FakeTrack extends EventTarget {
  kind = "audio";
  enabled = true;
  readyState: "live" | "ended" = "live";
  copies: FakeTrack[] = [];
  /** The device id it was asked for, when one was. */
  device = "";
  constructor(readonly label = "MacBook Pro Microphone") {
    super();
  }
  stop(): void {
    this.readyState = "ended";
  }
  clone(): FakeTrack {
    const copy = new FakeTrack(this.label);
    copy.enabled = this.enabled;
    this.copies.push(copy);
    return copy;
  }
  /** The device went away (unplugged). */
  unplug(): void {
    this.readyState = "ended";
    this.dispatchEvent(new Event("ended"));
  }
}

export class FakeStream {
  constructor(readonly tracks: FakeTrack[]) {}
  getAudioTracks(): FakeTrack[] {
    return this.tracks.filter((track) => track.kind === "audio");
  }
  getTracks(): FakeTrack[] {
    return this.tracks;
  }
}

export class FakePeer extends EventTarget {
  connectionState: RTCPeerConnectionState = "new";
  iceGatheringState: RTCIceGatheringState = "new";
  localDescription: { type: string; sdp: string } | null = null;
  remoteDescription: { type: string; sdp: string } | null = null;
  channels: string[] = [];
  closed = false;
  /** What the peer does once it has an answer. */
  afterAnswer: "connect" | "fail" | "hang" = "connect";
  private senders: Array<{ track: FakeTrack | null; replaceTrack: (track: FakeTrack) => Promise<void> }> = [];

  constructor(readonly index: number) {
    super();
  }
  addTrack(track: FakeTrack): void {
    const sender = {
      track: track as FakeTrack | null,
      replaceTrack: async (next: FakeTrack) => {
        sender.track = next;
      },
    };
    this.senders.push(sender);
  }
  getSenders() {
    return this.senders;
  }
  createDataChannel(label: string): object {
    this.channels.push(label);
    return {};
  }
  async createOffer(): Promise<{ type: "offer"; sdp: string }> {
    return { type: "offer", sdp: `offer-${this.index}` };
  }
  async setLocalDescription(description: { type: string; sdp: string }): Promise<void> {
    this.localDescription = { type: description.type, sdp: `${description.sdp}+candidates` };
    queueMicrotask(() => {
      this.iceGatheringState = "complete";
      this.dispatchEvent(new Event("icegatheringstatechange"));
    });
  }
  async setRemoteDescription(description: { type: string; sdp: string }): Promise<void> {
    this.remoteDescription = description;
    if (this.afterAnswer === "hang") return;
    queueMicrotask(() => this.setState(this.afterAnswer === "connect" ? "connected" : "failed"));
  }
  setState(state: RTCPeerConnectionState): void {
    if (this.closed) return;
    this.connectionState = state;
    this.dispatchEvent(new Event("connectionstatechange"));
  }
  /** Ravi's voice arrives. */
  emitTrack(track = new FakeTrack("remote")): FakeTrack {
    this.dispatchEvent(Object.assign(new Event("track"), { track, streams: [] }));
    return track;
  }
  close(): void {
    this.closed = true;
    this.connectionState = "closed";
  }
}

export class FakeAudio {
  autoplay = false;
  muted = false;
  srcObject: unknown = null;
  sinkId = "";
  played = 0;
  paused = false;
  playError: Error | null = null;
  async play(): Promise<void> {
    if (this.playError) throw this.playError;
    this.played += 1;
  }
  pause(): void {
    this.paused = true;
  }
  async setSinkId(id: string): Promise<void> {
    if (id === "missing") throw named("NotFoundError");
    this.sinkId = id;
  }
}

/** The analyser of a stream reads the loudness set for the label of its first track. */
export class FakeContext {
  closed = false;
  readonly loudness = new Map<string, number>();
  createMediaStreamSource(stream: FakeStream) {
    return {
      connect: (node: { label?: string }) => {
        node.label = stream.tracks[0]?.label;
      },
      disconnect: () => undefined,
    };
  }
  createAnalyser() {
    const loudness = this.loudness;
    return {
      fftSize: 1024,
      smoothingTimeConstant: 0,
      label: undefined as string | undefined,
      getFloatTimeDomainData(frame: Float32Array) {
        frame.fill(loudness.get(this.label ?? "") ?? 0);
      },
      disconnect: () => undefined,
    };
  }
  async resume(): Promise<void> {}
  async close(): Promise<void> {
    this.closed = true;
  }
}

export const MIC_LABEL = "MacBook Pro Microphone";
export const VOICE_LABEL = "remote";

export class FakeMedia {
  peers: FakePeer[] = [];
  audios: FakeAudio[] = [];
  contexts: FakeContext[] = [];
  streams: FakeStream[] = [];
  micRequests: MediaStreamConstraints[] = [];
  /** Per request: an error to throw, or nothing to hand over a microphone. */
  micResults: Array<Error | null> = [];
  /** Per request: something to wait for before the microphone answers, or nothing. */
  micWaits: Array<Promise<void> | null> = [];
  nextPeer: Partial<Pick<FakePeer, "afterAnswer">> = {};

  deps(): MediaDeps {
    const deps = {
      getUserMedia: async (constraints: MediaStreamConstraints) => {
        this.micRequests.push(constraints);
        const result = this.micResults.shift() ?? null;
        await (this.micWaits.shift() ?? null);
        if (result) throw result;
        const track = new FakeTrack();
        const wanted = (constraints.audio as { deviceId?: { exact?: string } } | undefined)?.deviceId?.exact;
        track.device = wanted ?? "";
        const stream = new FakeStream([track]);
        this.streams.push(stream);
        return stream;
      },
      createPeer: () => {
        const peer = new FakePeer(this.peers.length + 1);
        Object.assign(peer, this.nextPeer);
        this.peers.push(peer);
        return peer;
      },
      createAudio: () => {
        const audio = new FakeAudio();
        this.audios.push(audio);
        return audio;
      },
      createAudioContext: () => {
        const context = new FakeContext();
        this.contexts.push(context);
        return context;
      },
      createStream: (tracks: unknown[]) => new FakeStream(tracks as FakeTrack[]),
    };
    return deps as unknown as MediaDeps;
  }

  get peer(): FakePeer {
    return this.peers[this.peers.length - 1]!;
  }
  get mic(): FakeStream {
    return this.streams[this.streams.length - 1]!;
  }
  get context(): FakeContext {
    return this.contexts[this.contexts.length - 1]!;
  }
  get audio(): FakeAudio {
    return this.audios[this.audios.length - 1]!;
  }
}

export class FakeCall implements VoiceCallLike {
  readonly id: string;
  readonly info: StartedCallInfo;
  log: string[] = [];
  connectResults: Array<Error | { sdpAnswer: string | null } | Promise<{ sdpAnswer: string | null }>> = [];
  endError: Error | null = null;
  cancelError: Error | null = null;
  denyError: Error | null = null;
  /** What the server says a refusal became. Nothing: it left it out, as an older server does. */
  denyDecision: string | null = null;
  /** Something to wait for before the server answers a refusal. */
  denyWait: Promise<void> | null = null;
  private listeners = new Set<(event: VoiceEventLike) => void>();
  private seq = 0;
  private finish: () => void = () => undefined;
  private readonly finished = new Promise<void>((resolve) => {
    this.finish = resolve;
  });

  constructor(id: string, info: Partial<StartedCallInfo> = {}) {
    this.id = id;
    this.info = { callId: id, profileId: "default", lastSeq: 0, sdpAnswer: "answer-1", ...info };
  }
  on(_type: "*", listener: (event: VoiceEventLike) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  follow(): Promise<void> {
    this.log.push("follow");
    return this.finished;
  }
  close(): void {
    this.log.push("close");
    this.finish();
  }
  /** The stream ends by itself (the server closed it). */
  streamEnds(): void {
    this.finish();
  }
  emit(type: string, data: Record<string, unknown> = {}, createdAt?: number): void {
    const seq = type === "call.snapshot" ? 0 : ++this.seq;
    for (const listener of [...this.listeners]) listener({ callId: this.id, seq, type, data, createdAt });
  }
  /** The kit's own event when the stream drops: it repeats the last seq. */
  emitLocalError(code: string): void {
    for (const listener of [...this.listeners])
      listener({ callId: this.id, seq: this.seq, type: "error", data: { code } });
  }
  async silence(): Promise<unknown> {
    this.log.push("silence");
    return {};
  }
  async cancelTurn(turn?: string): Promise<unknown> {
    this.log.push(`cancel:${turn ?? ""}`);
    if (this.cancelError) throw this.cancelError;
    return {};
  }
  async deny(approvalId: string): Promise<unknown> {
    this.log.push(`deny:${approvalId}`);
    await this.denyWait;
    if (this.denyError) throw this.denyError;
    return this.denyDecision ? { decision: this.denyDecision } : {};
  }
  async connect(offer?: string): Promise<{ sdpAnswer?: string | null }> {
    this.log.push(`connect:${offer ?? ""}`);
    const result = this.connectResults.shift() ?? { sdpAnswer: "answer-again" };
    if (result instanceof Error) throw result;
    return await result;
  }
  async end(): Promise<unknown> {
    this.log.push("end");
    // Like the kit: the stream is closed first, whatever the server then answers.
    this.finish();
    if (this.endError) throw this.endError;
    return {};
  }
}

export class FakeVoice {
  starts: Array<{ session: string; options: Record<string, unknown> }> = [];
  /** Per start: an error to throw, a call to return, or nothing for a fresh call. */
  startResults: Array<Error | FakeCall | Promise<FakeCall>> = [];
  calls: FakeCall[] = [];
  listed: Array<{ id: string; sessionName: string; state: string }> = [];
  ended: string[] = [];
  shown: Array<Error | { state: string; endedReason?: string }> = [];
  approvals: Array<{ call: string; approval: string; options: Record<string, unknown> }> = [];
  approveError: Error | null = null;
  /** What the server says the approval became: "approved", or "pending" when it has not decided yet. */
  approveDecision = "approved";
  /** Something to wait for before the server answers an approval. */
  approveWait: Promise<void> | null = null;
  profileList = [{ id: "default", maxCallMinutes: 30, maxCallCostUsd: 2, maxDailyCostUsd: 10 }];
  /** Per request for the profiles: an error to throw first. */
  profileErrors: Error[] = [];
  profileAsks = 0;

  api(): VoiceApi {
    return {
      start: async (session, options) => {
        this.starts.push({ session, options });
        const result = this.startResults.shift();
        if (result instanceof Error) throw result;
        const call = result ? await result : new FakeCall(`call_${this.calls.length + 1}`);
        this.calls.push(call);
        return call;
      },
      profiles: async () => {
        this.profileAsks += 1;
        const error = this.profileErrors.shift();
        if (error) throw error;
        return { profiles: this.profileList };
      },
      client: {
        voice: {
          calls: {
            list: async () => ({ calls: this.listed }),
            show: async () => {
              const result = this.shown.shift() ?? { state: "active" };
              if (result instanceof Error) throw result;
              return { call: result };
            },
            end: async (call) => {
              this.ended.push(call);
              return {};
            },
            approve: async (call, approval, options) => {
              this.approvals.push({ call, approval, options });
              await this.approveWait;
              if (this.approveError) throw this.approveError;
              return { decision: this.approveDecision };
            },
          },
        },
      },
    };
  }

  get call(): FakeCall {
    return this.calls[this.calls.length - 1]!;
  }
}
