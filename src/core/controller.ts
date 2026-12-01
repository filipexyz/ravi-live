import type { Levels, StartRequest } from "./live-call.js";
import type { Store } from "./store.js";
import type { CallView } from "./view.js";

/**
 * What the screen talks to. `LiveCall` is the real thing; `DemoCall` plays a scripted call with the
 * same surface, so every state can be seen (and tested) without a server or a microphone.
 */
export interface CallController {
  readonly store: Store<CallView>;
  /** The two audio levels, read once per frame while the panel is visible. */
  levels(): Levels;
  start(request: StartRequest): Promise<void>;
  hangUp(): Promise<void>;
  /** Ends calls this device left open on the server with nobody on them. */
  endStrayCalls(force?: boolean): Promise<void>;
  setMuted(muted: boolean): void;
  hush(): void;
  unhush(): void;
  cancelWork(turnId?: string): Promise<void>;
  approve(approvalId: string): Promise<void>;
  deny(approvalId: string): Promise<void>;
  setMicrophone(deviceId: string | undefined): Promise<void>;
  setOutput(deviceId: string | undefined): Promise<void>;
  dismiss(): void;
  clearNotice(): void;
  /** One cue per call for each cap that gets close: the time, the cost. */
  warnOnce(kind: "time" | "cost"): void;
  dispose(): void;
}
