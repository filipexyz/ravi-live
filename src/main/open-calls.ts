import type { CallBadge } from "../shared/shell.js";
import { callOpen, IDLE_BADGE } from "./badge.js";
import { endDeviceCalls, type Fetcher } from "./gateway.js";

/** How far apart the looks for a call that was still connecting are. */
const LOOK_EVERY_MS = 600;

export interface OpenCallsDeps {
  fetcher: Fetcher;
  /** The server this device is paired with now. */
  serverUrl(): string;
  keyFor(serverUrl: string): Promise<string | null>;
  /** Asks the panel's page to hang up its own call. */
  hangUp(): void;
  /** How long quitting, or changing the key, may wait for the server to hear that the call ended. */
  waitMs: number;
  sleep?(ms: number): Promise<void>;
  now?(): number;
}

/**
 * The calls this device may have open on the server, as the main process knows them. An open call
 * is counted by the minute until something ends it, and only the stored key can end it, so the
 * app does not quit, and the key is not replaced or forgotten, before the server was asked.
 *
 * The page's word is not enough for that. A call it hung up while the server could not be told is
 * "ended" to the page and still open on the server. So a call once reported open counts as maybe
 * open until a look at the server from here showed nothing left open.
 */
export class OpenCalls {
  private badge: CallBadge = IDLE_BADGE;
  /** A call was opened, and no look at the server since has shown it gone. */
  private unsettled = false;
  /**
   * A call from before the one now connecting may still be open, so what a look ends is not known
   * to be the new one. Until a look has shown nothing left open.
   */
  private older = false;
  /**
   * Until when a call that stopped connecting without going live may still open on the server: its
   * offer can be on the way after the person gave up, the call failed here, or its page went.
   */
  private lateUntil = 0;
  /** Counts the reports of an open call, to tell one that arrived while the server was being asked. */
  private reports = 0;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(private readonly deps: OpenCallsDeps) {
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = deps.now ?? (() => Date.now());
  }

  /** What the panel's page last said about its call. */
  note(badge: CallBadge): void {
    const was = this.badge.phase;
    this.badge = badge;
    if (was === "starting" && badge.phase !== "starting" && badge.phase !== "live") this.stoppedConnecting();
    if (badge.phase === "starting" && was !== "starting") this.older = this.unsettled;
    if (!callOpen(badge)) return;
    this.unsettled = true;
    this.reports += 1;
  }

  /** Something may still be open, and counted. */
  get mayBeOpen(): boolean {
    return callOpen(this.badge) || this.unsettled;
  }

  /**
   * The app is quitting. With no call opened since it started, or since the server was last seen
   * without one, there is nothing to wait for and it goes at once.
   */
  async beforeQuit(): Promise<void> {
    if (!this.mayBeOpen) return;
    await this.close();
  }

  /**
   * The key in use is about to be replaced or forgotten: afterwards nothing here could end those
   * calls. Always asked, whatever the page says and even with no call since the app started: one
   * may be left from before, and this is the last chance to end it.
   */
  async beforeKeyChange(): Promise<void> {
    await this.close();
  }

  /**
   * The page that held the call crashed or was loaded again. Whatever it had open is still open on
   * the server. The page comes back and may be calling again by the second look.
   */
  pageGone(): void {
    const open = callOpen(this.badge);
    const connecting = this.badge.phase === "starting";
    this.badge = IDLE_BADGE;
    if (connecting) this.stoppedConnecting();
    if (open) void this.end(2, () => callOpen(this.badge), connecting);
  }

  /** A call is connecting, or was a moment ago: the server may open it after a look that found nothing. */
  private get connecting(): boolean {
    return this.badge.phase === "starting" || this.now() < this.lateUntil;
  }

  private stoppedConnecting(): void {
    this.lateUntil = this.now() + this.deps.waitMs;
  }

  private async close(): Promise<void> {
    if (callOpen(this.badge)) this.deps.hangUp();
    // The server may open a connecting call after a look that found nothing, and what would end it
    // then is about to go, the page or the key: look for as long as this may wait.
    const connecting = this.connecting;
    const rounds = connecting ? Math.ceil(this.deps.waitMs / LOOK_EVERY_MS) : 1;
    await Promise.race([this.end(rounds, undefined, connecting), this.sleep(this.deps.waitMs)]);
  }

  /**
   * Ends this device's calls from here, with the stored key. For when the panel cannot be trusted
   * to. A call that was still connecting may only show up on the server a moment later, hence the
   * rounds; `stop` ends them early (a new call must not be taken for a leftover). `connecting`:
   * the looks are after a call that was still connecting when they began.
   */
  async end(rounds = 1, stop: () => boolean = () => false, connecting = this.connecting): Promise<void> {
    const serverUrl = this.deps.serverUrl();
    const key = await this.deps.keyFor(serverUrl);
    if (!key) return;
    for (let round = 0; round < rounds; round++) {
      if (round > 0) await this.sleep(LOOK_EVERY_MS);
      if (stop()) return;
      // A call still connecting may reach the server after this look, and so may one reported
      // while the answer is on its way: neither is settled by it.
      const settles = !connecting && this.badge.phase !== "starting";
      const reports = this.reports;
      const result = await endDeviceCalls(this.deps.fetcher, serverUrl, key);
      if (!result.reached) return;
      // Settled only by a look that showed nothing left open: not by one the server answered with
      // a refusal, of the list or of an end.
      const clear = result.clear && reports === this.reports;
      if (clear && settles) this.unsettled = false;
      // The call that was connecting showed up and was ended: there is no other to wait for. Unless
      // what was ended may have been a call left from before, which this look then saw the last of.
      if (connecting && result.ended > 0 && !this.older) return;
      if (clear) this.older = false;
    }
  }
}
