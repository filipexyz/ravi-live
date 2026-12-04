import { describe, expect, it } from "vitest";
import { IDLE_BADGE } from "../../src/main/badge.js";
import type { Fetcher } from "../../src/main/gateway.js";
import { OpenCalls } from "../../src/main/open-calls.js";
import { forgetDevice, type PairingDeps, pairDevice } from "../../src/main/pairing.js";
import { type CallBadge, DEFAULT_SETTINGS } from "../../src/shared/shell.js";

const SERVER = "http://127.0.0.1:4211";
const KEY = "rctx_good_9f3a";

interface Rig {
  calls: OpenCalls;
  /** What the server holds open for this device. */
  open: string[];
  /** Requests that carried the key, in order. */
  asked: string[];
  hangUps: number;
  /** The server is not there. */
  down: boolean;
  /** The server takes the request and never answers. */
  hangs: boolean;
  /** The server answers an end and does not carry it out. */
  refuses: boolean;
  /** Something the server's answers wait for on their way back, after it made them. */
  held: Promise<void> | null;
  stored: string | null;
  log: string[];
  pairing: PairingDeps;
}

const badge = (phase: CallBadge["phase"]): CallBadge => ({ ...IDLE_BADGE, phase, session: "main" });

function rig(): Rig {
  const built = {
    open: [] as string[],
    asked: [] as string[],
    hangUps: 0,
    down: false,
    hangs: false,
    refuses: false,
    held: null,
    stored: KEY as string | null,
    log: [] as string[],
  } as Rig;
  const answer = (path: string, init: RequestInit | undefined): Response => {
    const key = (new Headers(init?.headers).get("authorization") ?? "").replace(/^Bearer /, "");
    if (key !== KEY && key !== "rctx_new") return Response.json({ error: { code: "AUTH_REQUIRED" } }, { status: 401 });
    const body = JSON.parse(String(init?.body ?? "{}")) as { call?: string };
    built.asked.push(body.call ? `${path}:${body.call}` : path);
    if (path === "voice/calls/list") {
      return Response.json({ calls: built.open.map((id) => ({ id, state: "active" })) });
    }
    if (path === "voice/calls/end") {
      if (built.refuses) return Response.json({ error: { code: "VOICE_FAILED" } }, { status: 500 });
      built.open = built.open.filter((id) => id !== body.call);
      return Response.json({ callId: body.call, state: "ended" });
    }
    if (path === "voice/targets/list") return Response.json({ targets: [{ sessionName: "main" }], total: 1 });
    return Response.json({ checks: [] });
  };
  const fetcher: Fetcher = async (url, init) => {
    const path = new URL(url).pathname.replace("/api/v1/", "");
    if (path === "_meta/version") return Response.json({ gateway: "0.1.0" });
    if (built.down) throw new TypeError("fetch failed");
    if (built.hangs) return new Promise<Response>(() => undefined);
    const response = answer(path, init);
    await built.held;
    return response;
  };
  built.calls = new OpenCalls({
    fetcher,
    serverUrl: () => SERVER,
    keyFor: async () => built.stored,
    hangUp: () => {
      built.hangUps += 1;
    },
    waitMs: 3000,
    // No waiting in a test: a pause is over at once, and the wait for the server never ends by itself.
    sleep: (ms) => (ms === 3000 ? new Promise<void>((resolve) => setTimeout(resolve, 20)) : Promise.resolve()),
  });
  built.pairing = {
    fetcher,
    keys: {
      save: async (_serverUrl, key) => {
        built.log.push(`save:${key}`);
        built.stored = key;
      },
      keyFor: async () => built.stored,
      pairing: () => ({ paired: built.stored !== null }),
      clear: () => {
        built.log.push("clear");
        built.stored = null;
      },
    },
    settings: { get: () => ({ ...DEFAULT_SETTINGS, serverUrl: SERVER }), save: () => ({ ...DEFAULT_SETTINGS }) },
    endOpenCalls: () => built.calls.beforeKeyChange(),
  };
  return built;
}

/** A call the person hung up while the server could not be told: over for the page, open on the server. */
function unheard(built: Rig): void {
  built.open = ["call_1"];
  built.calls.note(badge("starting"));
  built.calls.note(badge("live"));
  built.calls.note(badge("ended"));
}

describe("a call whose end the server never heard", () => {
  it("is ended before the key that could end it is forgotten", async () => {
    const built = rig();
    unheard(built);
    await forgetDevice(built.pairing);
    expect(built.asked).toEqual(["voice/calls/list", "voice/calls/end:call_1"]);
    expect(built.open).toEqual([]);
    expect(built.log).toEqual(["clear"]);
    // The page says its call is over: there is nothing for it to hang up.
    expect(built.hangUps).toBe(0);
  });

  it("is ended before another key takes the place of the one that could end it", async () => {
    const built = rig();
    unheard(built);
    const check = await pairDevice(built.pairing, { serverUrl: SERVER, key: "rctx_new" });
    expect(check.authorized).toBe(true);
    expect(built.asked.slice(-2)).toEqual(["voice/calls/list", "voice/calls/end:call_1"]);
    expect(built.open).toEqual([]);
    expect(built.log).toEqual(["save:rctx_new"]);
  });

  it("is ended before the app quits", async () => {
    const built = rig();
    unheard(built);
    expect(built.calls.mayBeOpen).toBe(true);
    await built.calls.beforeQuit();
    expect(built.asked).toEqual(["voice/calls/list", "voice/calls/end:call_1"]);
    expect(built.open).toEqual([]);
  });

  it("still counts as maybe open after a look in which the server would not end it", async () => {
    const built = rig();
    built.open = ["call_1"];
    built.calls.note(badge("live"));
    built.refuses = true;
    // The page dies; both looks find the call and both ends are refused.
    built.calls.pageGone();
    await new Promise((resolve) => setTimeout(resolve, 10));
    const look = ["voice/calls/list", "voice/calls/end:call_1"];
    expect(built.asked).toEqual([...look, ...look]);
    expect(built.calls.mayBeOpen).toBe(true);
    // So quitting asks again, and this time the server does it.
    built.refuses = false;
    await built.calls.beforeQuit();
    expect(built.open).toEqual([]);
    expect(built.calls.mayBeOpen).toBe(false);
  });

  it("still counts as maybe open when the page went while the call was only connecting", async () => {
    const built = rig();
    built.calls.note(badge("starting"));
    built.calls.pageGone();
    await new Promise((resolve) => setTimeout(resolve, 10));
    // Both looks came back empty: the server had not opened it yet. It does afterwards.
    expect(built.asked).toEqual(["voice/calls/list", "voice/calls/list"]);
    expect(built.calls.mayBeOpen).toBe(true);
    built.open = ["call_late"];
    await built.calls.beforeQuit();
    expect(built.open).toEqual([]);
  });

  it("is not taken for gone by a look that was on its way back when it opened", async () => {
    const built = rig();
    let release: () => void = () => undefined;
    built.held = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Nothing is open when the server makes its answer.
    const looking = built.calls.end();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(built.asked).toEqual(["voice/calls/list"]);
    // A call opens, and is hung up while the server cannot be told, before that answer gets here.
    unheard(built);
    release();
    await looking;
    expect(built.calls.mayBeOpen).toBe(true);
    await built.calls.beforeQuit();
    expect(built.open).toEqual([]);
  });

  it("goes with the key when the server cannot be reached: nothing here can end it any more", async () => {
    const built = rig();
    unheard(built);
    built.down = true;
    await forgetDevice(built.pairing);
    // Which is why the question before forgetting promises no end (tests/unit/settings-model.test.ts).
    expect(built.log).toEqual(["clear"]);
    expect(built.open).toEqual(["call_1"]);
    expect(built.calls.mayBeOpen).toBe(true);
  });

  it("is still looked for at the next chance when the server could not be reached", async () => {
    const built = rig();
    unheard(built);
    built.down = true;
    await built.calls.beforeQuit();
    expect(built.calls.mayBeOpen).toBe(true);
    built.down = false;
    await built.calls.beforeQuit();
    expect(built.open).toEqual([]);
    expect(built.calls.mayBeOpen).toBe(false);
  });
});

describe("what a look at the server costs", () => {
  it("is not paid at quit when no call was opened since the app started", async () => {
    const built = rig();
    built.calls.note(badge("idle"));
    await built.calls.beforeQuit();
    expect(built.asked).toEqual([]);
  });

  it("is paid once: after the server was seen with nothing left open, quitting does not ask again", async () => {
    const built = rig();
    unheard(built);
    await built.calls.end();
    expect(built.asked).toEqual(["voice/calls/list", "voice/calls/end:call_1"]);
    await built.calls.beforeQuit();
    expect(built.asked).toHaveLength(2);
    // A call opened afterwards is another matter.
    built.calls.note(badge("live"));
    built.calls.note(badge("ended"));
    await built.calls.beforeQuit();
    expect(built.asked).toEqual(["voice/calls/list", "voice/calls/end:call_1", "voice/calls/list"]);
  });

  it("does not take a call that was only connecting for one the server has let go of", async () => {
    const built = rig();
    built.calls.note(badge("starting"));
    // Nothing on the server yet: the look comes back empty while the call is still on its way.
    await built.calls.end();
    built.open = ["call_2"];
    built.calls.note(badge("ended"));
    await built.calls.beforeQuit();
    expect(built.open).toEqual([]);
  });

  it("is always paid before the key goes, even with no call since the app started: one may be left from before", async () => {
    const built = rig();
    built.open = ["call_left"];
    await forgetDevice(built.pairing);
    expect(built.asked).toEqual(["voice/calls/list", "voice/calls/end:call_left"]);
    expect(built.log).toEqual(["clear"]);
  });

  it("is nothing at all with no key stored", async () => {
    const built = rig();
    unheard(built);
    built.stored = null;
    await built.calls.beforeQuit();
    await built.calls.beforeKeyChange();
    expect(built.asked).toEqual([]);
  });
});

describe("ending a call the page still holds", () => {
  it("asks the page to hang up and ends the call from here too", async () => {
    const built = rig();
    built.open = ["call_1"];
    built.calls.note(badge("live"));
    await built.calls.beforeQuit();
    expect(built.hangUps).toBe(1);
    expect(built.open).toEqual([]);
  });

  it("looks again for a call that was still connecting", async () => {
    const built = rig();
    built.calls.note(badge("starting"));
    await built.calls.beforeQuit();
    // Every 600 ms for the 3 s quitting may wait: the page that would end a call opened late goes with the app.
    expect(built.asked).toEqual(Array.from({ length: 5 }, () => "voice/calls/list"));
    // The same before the key goes: afterwards nothing here could end a call that opened late.
    built.asked.length = 0;
    await built.calls.beforeKeyChange();
    expect(built.asked).toEqual(Array.from({ length: 5 }, () => "voice/calls/list"));
  });

  it("stops looking at the look that found the connecting call and ended it", async () => {
    const built = rig();
    built.calls.note(badge("starting"));
    const pauses: number[] = [];
    const calls = new OpenCalls({
      fetcher: built.pairing.fetcher,
      serverUrl: () => SERVER,
      keyFor: async () => KEY,
      hangUp: () => undefined,
      waitMs: 3000,
      sleep: async (ms) => {
        if (ms === 3000) return new Promise<void>((resolve) => setTimeout(resolve, 50));
        pauses.push(ms);
        // The server opens the call between the third look and the fourth.
        if (pauses.length === 3) built.open = ["call_late"];
      },
    });
    calls.note(badge("starting"));
    await calls.beforeQuit();
    expect(pauses).toEqual([600, 600, 600]);
    expect(built.asked).toEqual([
      "voice/calls/list",
      "voice/calls/list",
      "voice/calls/list",
      "voice/calls/list",
      "voice/calls/end:call_late",
    ]);
    expect(built.open).toEqual([]);
  });

  /** The real class over the rig's server, with every pause between looks handed to `onPause`. */
  const watched = (built: Rig, onPause: (pauses: number) => void, now?: () => number): OpenCalls => {
    let pauses = 0;
    return new OpenCalls({
      fetcher: built.pairing.fetcher,
      serverUrl: () => SERVER,
      keyFor: async () => KEY,
      hangUp: () => undefined,
      waitMs: 3000,
      sleep: async (ms) => {
        if (ms === 3000) return new Promise<void>((resolve) => setTimeout(resolve, 50));
        pauses += 1;
        onPause(pauses);
      },
      ...(now ? { now } : {}),
    });
  };

  it("does not take a call left from before for the one that is connecting", async () => {
    const built = rig();
    // The offer of the call that is connecting reaches the server after the first look.
    const calls = watched(built, (pauses) => {
      if (pauses === 1) built.open = ["call_new"];
    });
    // A call on another session, hung up while the server could not be told; then a new one is being called.
    built.open = ["call_old"];
    calls.note(badge("starting"));
    calls.note(badge("live"));
    calls.note(badge("ended"));
    calls.note(badge("starting"));
    await calls.beforeQuit();
    // The first look ended the leftover, which says nothing of the new call: the next one ends that.
    expect(built.asked).toEqual([
      "voice/calls/list",
      "voice/calls/end:call_old",
      "voice/calls/list",
      "voice/calls/end:call_new",
    ]);
    expect(built.open).toEqual([]);
  });

  it("still stops at the look that ended the connecting call when an earlier call left nothing behind", async () => {
    const built = rig();
    const calls = watched(built, (pauses) => {
      if (pauses === 3) built.open = ["call_late"];
    });
    // The first call of this run was ended by its page; no look from here has shown that yet.
    calls.note(badge("starting"));
    calls.note(badge("live"));
    calls.note(badge("ended"));
    calls.note(badge("starting"));
    await calls.beforeQuit();
    expect(built.asked).toEqual([
      "voice/calls/list",
      "voice/calls/list",
      "voice/calls/list",
      "voice/calls/list",
      "voice/calls/end:call_late",
    ]);
  });

  it("keeps looking at quit for a call the person gave up on a moment ago: its offer may still arrive", async () => {
    const built = rig();
    const clock = { now: 1_800_000_000_000 };
    const calls = watched(
      built,
      (pauses) => {
        if (pauses === 2) built.open = ["call_late"];
      },
      () => clock.now,
    );
    // Cancel while connecting, then quit: the page that would end a call opened late goes with the app.
    calls.note(badge("starting"));
    calls.note(badge("idle"));
    await calls.beforeQuit();
    expect(built.asked).toEqual([
      "voice/calls/list",
      "voice/calls/list",
      "voice/calls/list",
      "voice/calls/end:call_late",
    ]);
    expect(built.open).toEqual([]);
    // None of those looks settles it, as none does while a call is connecting.
    expect(calls.mayBeOpen).toBe(true);

    // Once the page had the time to end it itself, one look is enough again.
    built.asked.length = 0;
    clock.now += 3000;
    await calls.beforeQuit();
    expect(built.asked).toEqual(["voice/calls/list"]);
    expect(calls.mayBeOpen).toBe(false);

    // A call that did not open (the microphone, the server's refusal) is no different from here.
    calls.note(badge("starting"));
    calls.note(badge("failed"));
    built.asked.length = 0;
    await calls.beforeQuit();
    expect(built.asked).toEqual(Array.from({ length: 5 }, () => "voice/calls/list"));
    // One that went live is on the server already: its end is one look.
    clock.now += 3000;
    calls.note(badge("starting"));
    calls.note(badge("live"));
    calls.note(badge("ended"));
    built.asked.length = 0;
    await calls.beforeQuit();
    expect(built.asked).toEqual(["voice/calls/list"]);
  });

  it("keeps looking at a quit right after the page went while its call was connecting", async () => {
    const built = rig();
    const calls = watched(built, (pauses) => {
      // The pauses of the two looks the page's going started come first.
      if (pauses === 3) built.open = ["call_late"];
    });
    calls.note(badge("starting"));
    calls.pageGone();
    await calls.beforeQuit();
    expect(built.open).toEqual([]);
    expect(built.asked.at(-1)).toBe("voice/calls/end:call_late");
    // And the quit's own first look, on a server with nothing yet, settled nothing.
    expect(calls.mayBeOpen).toBe(true);
  });

  it("looks for a connecting call for as long as it may wait before the key goes", async () => {
    const built = rig();
    const calls = watched(built, (pauses) => {
      if (pauses === 3) built.open = ["call_late"];
    });
    calls.note(badge("starting"));
    await forgetDevice({ ...built.pairing, endOpenCalls: () => calls.beforeKeyChange() });
    // Opened after the second look and ended all the same, with the key that was about to go.
    expect(built.open).toEqual([]);
    expect(built.asked.at(-1)).toBe("voice/calls/end:call_late");
    expect(built.log).toEqual(["clear"]);
  });

  it("does not wait for ever on a server that does not answer", async () => {
    const built = rig();
    unheard(built);
    built.hangs = true;
    await built.calls.beforeQuit();
    await forgetDevice(built.pairing);
    expect(built.log).toEqual(["clear"]);
  });

  it("ends what a page that crashed left open, and stops when the page is calling again", async () => {
    const built = rig();
    built.open = ["call_1"];
    built.calls.note(badge("live"));
    built.calls.pageGone();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(built.open).toEqual([]);
    expect(built.calls.mayBeOpen).toBe(false);

    built.open = ["call_2"];
    built.calls.note(badge("live"));
    built.calls.pageGone();
    // Back, and calling again before the first look.
    built.calls.note(badge("starting"));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(built.open).toEqual(["call_2"]);
  });
});
