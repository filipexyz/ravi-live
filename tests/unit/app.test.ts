import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DemoCall } from "../../src/core/demo.js";
import { type Cue, LiveCall } from "../../src/core/live-call.js";
import { APPROVE_GUARD_MS, App } from "../../src/renderer/lib/app.js";
import type { CuePlayer } from "../../src/renderer/lib/cues.js";
import type { SessionTarget, Voice } from "../../src/renderer/lib/voice.js";
import {
  type AppSettings,
  type CallBadge,
  DEFAULT_SETTINGS,
  type Pairing,
  type Shell,
  type ShellCommand,
  type ShellState,
} from "../../src/shared/shell.js";
import { FakeMedia, FakeVoice, named, tick, until } from "./fakes.js";

/** The shell as the panel sees it, with a panel window that behaves like the real one. */
class FakeShell {
  settings: AppSettings = { ...DEFAULT_SETTINGS, session: "main" };
  pairing: Pairing = { paired: true, savedAt: 1, hint: "9f3a" };
  visible = false;
  /** The tallest the panel's window can be where it sits, when the shell has that to say. */
  room: number | undefined = undefined;
  shows = 0;
  badges: CallBadge[] = [];
  saved: Array<Partial<AppSettings>> = [];
  private stateListeners = new Set<(state: ShellState) => void>();
  private commandListeners = new Set<(command: ShellCommand) => void>();

  state(): ShellState {
    return {
      settings: this.settings,
      pairing: this.pairing,
      micPermission: "granted",
      hotkeyActive: true,
      muteHotkeyActive: false,
      callLive: false,
      appVersion: "test",
      platform: "darwin",
      dark: true,
      panelAnchor: "top",
      panelVisible: this.visible,
      panelRoom: this.room,
    };
  }

  broadcast(): void {
    for (const listener of [...this.stateListeners]) listener(this.state());
  }

  command(command: ShellCommand): void {
    for (const listener of [...this.commandListeners]) listener(command);
  }

  /** The person hides the panel. */
  hide(): void {
    if (!this.visible) return;
    this.visible = false;
    this.command({ type: "hidden" });
  }

  api(): Shell {
    const shell: Partial<Shell> = {
      getState: async () => this.state(),
      onState: (listener) => {
        this.stateListeners.add(listener);
        return () => this.stateListeners.delete(listener);
      },
      onCommand: (listener) => {
        this.commandListeners.add(listener);
        return () => this.commandListeners.delete(listener);
      },
      saveSettings: async (patch) => {
        this.saved.push(patch);
        const next: Record<string, unknown> = { ...this.settings, ...patch };
        for (const name of ["micId", "micLabel", "outputId", "outputLabel"]) if (next[name] === "") delete next[name];
        this.settings = next as unknown as AppSettings;
        this.broadcast();
        return this.state();
      },
      askMicrophone: async () => "granted",
      showPanel: async () => {
        this.shows += 1;
        // Like the real window: showing what is already there announces nothing.
        if (this.visible) return;
        this.visible = true;
        this.command({ type: "shown", by: "app" });
      },
      hidePanel: async () => this.hide(),
      reportCall: (badge) => {
        this.badges.push(badge);
      },
    };
    return shell as Shell;
  }
}

interface Rig {
  app: App;
  shell: FakeShell;
  voice: FakeVoice;
  media: FakeMedia;
  cues: Cue[];
  cueOutputs: Array<string | undefined>;
  clock: { now: number };
  lists: { count: number; next: Array<Promise<SessionTarget[]> | SessionTarget[]> };
  devices: { list: Array<{ kind: string; deviceId: string; label: string }>; changed(): void };
}

const rigs: Rig[] = [];
const MAIN: SessionTarget[] = [
  { name: "main", agentId: "main", activeCalls: 0 },
  { name: "casa", agentId: "casa", activeCalls: 0 },
];

function rig(setup: (shell: FakeShell, voice: FakeVoice, media: FakeMedia) => void = () => undefined): Rig {
  const shell = new FakeShell();
  const voice = new FakeVoice();
  const media = new FakeMedia();
  setup(shell, voice, media);
  const cues: Cue[] = [];
  const cueOutputs: Array<string | undefined> = [];
  const clock = { now: 1_800_000_000_000 };
  const lists: Rig["lists"] = { count: 0, next: [] };
  const player: CuePlayer = {
    play: (cue) => cues.push(cue),
    setOutput: (id) => cueOutputs.push(id),
    setEnabled: () => undefined,
    close: () => undefined,
  };
  const sessions: Voice = {
    api: voice.api(),
    sessions: async () => {
      lists.count += 1;
      const items = await (lists.next.shift() ?? MAIN);
      return { items, total: items.length };
    },
  };
  const deviceListeners = new Set<() => void>();
  const devices: Rig["devices"] = {
    list: [],
    changed: () => {
      for (const listener of [...deviceListeners]) listener();
    },
  };
  vi.stubGlobal("navigator", {
    mediaDevices: {
      enumerateDevices: async () => devices.list,
      addEventListener: (_type: string, listener: () => void) => deviceListeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) => deviceListeners.delete(listener),
    },
  });
  const app = new App({
    demo: false,
    shell: shell.api(),
    voice: sessions,
    cues: player,
    now: () => clock.now,
    controller: (onCue) =>
      new LiveCall({
        voice: voice.api(),
        media: media.deps(),
        now: () => clock.now,
        onCue,
        iceTimeoutMs: 50,
        mediaTimeoutMs: 300,
        micTimeoutMs: 60,
        unstableGraceMs: 30,
        reconnectDelaysMs: [0, 5, 5],
        leftoverRetryDelaysMs: [1, 1, 1],
      }),
  });
  const built = { app, shell, voice, media, cues, cueOutputs, clock, lists, devices };
  rigs.push(built);
  return built;
}

async function ready(setup?: Parameters<typeof rig>[0]): Promise<Rig> {
  const built = rig(setup);
  await built.app.init();
  return built;
}

async function live(setup?: Parameters<typeof rig>[0]): Promise<Rig> {
  const built = await ready(setup);
  await built.app.startCall("main");
  expect(built.app.call.value.phase).toBe("live");
  return built;
}

const request = (rig: Rig, approvalId: string) =>
  rig.voice.call.emit("turn.approval_requested", { approvalId, version: 1, digest: "d", text: "Enviar o contrato" });

/** What the app wrote on the page's root for its style sheet to read. */
const pageStyle = new Map<string, string>();

beforeEach(() => {
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
  });
  pageStyle.clear();
  vi.stubGlobal("document", {
    documentElement: {
      dataset: {},
      lang: "",
      style: {
        setProperty: (name: string, value: string) => void pageStyle.set(name, value),
        removeProperty: (name: string) => void pageStyle.delete(name),
      },
    },
  });
});

afterEach(() => {
  for (const built of rigs.splice(0)) built.app.dispose();
  vi.unstubAllGlobals();
});

describe("what the shell is told about the call", () => {
  it("starts by saying there is no call, so a page loaded again clears the one before", async () => {
    const { shell } = await ready();
    expect(shell.badges).toHaveLength(1);
    expect(shell.badges[0]).toMatchObject({ phase: "idle", muted: false, approvals: 0, working: false });
  });

  it("follows the call: connecting, live with its start time, what waits for a tap, and the end", async () => {
    const built = await live();
    const { shell, app, clock } = built;
    const phases = shell.badges.map((badge) => badge.phase);
    expect(phases.filter((phase, index) => phase !== phases[index - 1])).toEqual(["idle", "starting", "live"]);
    expect(shell.badges.at(-1)).toMatchObject({ session: "main", startedAt: clock.now, muted: false });

    built.voice.call.emit("work.state", { turnId: "t1", state: "queued" });
    request(built, "ap_1");
    app.toggleMute();
    expect(shell.badges.at(-1)).toMatchObject({ phase: "live", approvals: 1, working: true, muted: true });

    await app.hangUp();
    // Nothing waits for a tap on a call that is over.
    expect(shell.badges.at(-1)).toMatchObject({ phase: "ended", approvals: 0 });
    app.dismiss();
    expect(shell.badges.at(-1)).toMatchObject({ phase: "idle" });
  });

  it("does not repeat itself", async () => {
    const built = await live();
    const before = built.shell.badges.length;
    built.voice.call.emit("user.transcript", { text: "oi" });
    built.voice.call.emit("user.transcript", { text: "tudo bem" });
    expect(built.shell.badges).toHaveLength(before);
  });
});

describe("starting a call", () => {
  it("starts one call for a double click, and none while one is on", async () => {
    const built = await ready();
    const first = built.app.startCall("main");
    const second = built.app.startCall("main");
    await Promise.all([first, second]);
    expect(built.voice.starts).toHaveLength(1);
    await built.app.startCall("casa");
    expect(built.voice.starts).toHaveLength(1);
  });

  it("takes the next tap right after the person gave up on one that was still connecting", async () => {
    const built = await ready((_shell, _voice, media) => {
      media.nextPeer = { afterAnswer: "hang" };
    });
    const abandoned = built.app.startCall("main");
    await until(() => built.app.call.value.step === "media");
    await built.app.hangUp();
    expect(built.app.call.value.phase).toBe("idle");

    // The first attempt is still waiting out its timeout. That must not swallow this tap.
    built.media.nextPeer = { afterAnswer: "connect" };
    await built.app.startCall("main");
    expect(built.app.call.value.phase).toBe("live");
    expect(built.voice.starts).toHaveLength(2);
    await abandoned;
    expect(built.app.call.value.phase).toBe("live");
  });

  it("saves the session that was picked", async () => {
    const built = await ready();
    await built.app.startCall("casa");
    expect(built.shell.settings.session).toBe("casa");
    expect(built.voice.starts[0]?.session).toBe("casa");
  });
});

describe("calls this Mac left open", () => {
  const leftover = (_shell: FakeShell, voice: FakeVoice) => {
    voice.listed = [{ id: "call_old", sessionName: "casa", state: "active" }];
  };

  it("are ended when the app starts", async () => {
    const built = await ready(leftover);
    await until(() => built.voice.ended.length > 0);
    expect(built.voice.ended).toEqual(["call_old"]);
  });

  it("are left alone when this Mac is not paired: there is no key to end them with", async () => {
    const built = await ready((shell, voice) => {
      leftover(shell, voice);
      shell.pairing = { paired: false };
    });
    await tick(20);
    expect(built.voice.ended).toEqual([]);
    expect(built.app.sessions.value).toMatchObject({ status: "failed", failure: { code: "NOT_PAIRED" } });
  });

  it("are tried again when the person comes back, after an end that did not reach the server", async () => {
    const built = await live();
    built.voice.call.endError = new TypeError("fetch failed");
    await built.app.hangUp();
    built.voice.listed = [{ id: built.voice.call.id, sessionName: "main", state: "active" }];
    built.shell.hide();
    await built.shell.api().showPanel();
    await until(() => built.voice.ended.length > 0);
    expect(built.voice.ended).toEqual([built.voice.call.id]);
  });
});

describe("bringing the panel up by itself", () => {
  it("does it once when a limit gets close, and lets the person hide it again", async () => {
    const built = await live();
    const { app, shell, clock, cues, lists } = built;
    await until(() => app.call.value.limits !== undefined);
    const listsBefore = lists.count;
    // Minute 28 of 30.
    clock.now += 28 * 60_000 + 1000;
    for (let second = 0; second < 10; second++) {
      clock.now += 1000;
      app.tick();
    }
    expect(app.budget.value.warning).toBe("time");
    expect(cues.filter((cue) => cue === "warning")).toHaveLength(1);
    expect(shell.shows).toBe(1);
    expect(shell.visible).toBe(true);
    // One look at the sessions for the panel coming up, not one per second.
    await tick(5);
    expect(lists.count).toBe(listsBefore + 1);

    shell.hide();
    for (let second = 0; second < 10; second++) {
      clock.now += 1000;
      app.tick();
    }
    expect(shell.visible).toBe(false);
    expect(shell.shows).toBe(1);
  });

  it("does it for a request and for a result that arrived late", async () => {
    const built = await live();
    request(built, "ap_1");
    expect(built.shell.shows).toBe(1);
    expect(built.cues).toContain("approval");
  });

  it("does it when the call ends without the person asking, whatever reason the server gives", async () => {
    const limit = await live();
    limit.voice.call.emit("call.ended", { reason: "limit" });
    expect(limit.shell.shows).toBe(1);

    // Ended by the operator on the server: the reason is the same word a hang-up uses.
    const operator = await live();
    operator.voice.call.emit("call.ended", { reason: "ended" });
    expect(operator.app.call.value.phase).toBe("ended");
    expect(operator.shell.shows).toBe(1);
  });

  it("does not when the person hangs up", async () => {
    const built = await live();
    await built.app.hangUp();
    expect(built.shell.shows).toBe(0);
  });

  it("does it when the call does not open", async () => {
    const built = await ready((_shell, voice) => {
      voice.startResults.push(Object.assign(new Error("no"), { name: "RaviContractError", code: "VOICE_FAILED" }));
    });
    await built.app.startCall("main");
    expect(built.app.call.value.phase).toBe("failed");
    expect(built.shell.shows).toBe(1);
  });
});

describe("the clock the panel counts by", () => {
  it("is read when the call changes, so a request never starts from a second gone by", async () => {
    const built = await live();
    built.app.tick();
    // Most of a second later, before the next tick, a request arrives.
    built.clock.now += 700;
    expect(built.app.now.value).toBe(built.clock.now - 700);
    request(built, "ap_1");
    expect(built.app.now.value).toBe(built.clock.now);
  });
});

describe("a yes only counts when the person could have read the request", () => {
  it("ignores a tap that lands as the request appears, and takes it a moment later", async () => {
    const built = await live();
    built.shell.visible = true;
    request(built, "ap_1");
    built.clock.now += APPROVE_GUARD_MS - 100;
    await built.app.approve("ap_1");
    expect(built.voice.approvals).toEqual([]);
    expect(built.app.approveReadyAt("ap_1")).toBe(built.clock.now + 100);

    built.clock.now += 100;
    await built.app.approve("ap_1");
    expect(built.voice.approvals).toMatchObject([{ approval: "ap_1" }]);
  });

  it("starts the wait again when a hidden panel comes up under the pointer", async () => {
    const built = await live();
    request(built, "ap_1");
    built.shell.hide();
    built.clock.now += 30_000;
    // A result arrives: the panel pops up, with the old request in it.
    built.voice.call.emit("work.state", { turnId: "t1", state: "queued" });
    built.voice.call.emit("turn.completed", { turnId: "t1", fullText: "Pronto.", spokenText: "Pronto." });
    await until(() => built.shell.visible);
    await built.app.approve("ap_1");
    expect(built.voice.approvals).toEqual([]);

    built.clock.now += APPROVE_GUARD_MS;
    await built.app.approve("ap_1");
    expect(built.voice.approvals).toHaveLength(1);
  });

  it("does not make the person wait again for a panel that was already in front of them", async () => {
    const built = await live();
    request(built, "ap_1");
    built.clock.now += 30_000;
    request(built, "ap_2");
    // The first request has been readable for half a minute; the second one just arrived.
    await built.app.approve("ap_1");
    await built.app.approve("ap_2");
    expect(built.voice.approvals.map((sent) => sent.approval)).toEqual(["ap_1"]);
  });

  it("never delays a no", async () => {
    const built = await live();
    request(built, "ap_1");
    await built.app.deny("ap_1");
    expect(built.voice.call.log).toContain("deny:ap_1");
  });

  it("counts the wait from when the panel put the request in front of the person", async () => {
    const built = await live();
    request(built, "ap_1");
    built.clock.now += 30_000;
    // Folded until now: the band was just drawn, by itself, under a pointer that was already there.
    built.app.requestOnScreen("ap_1");
    expect(built.app.approveReadyAt("ap_1")).toBe(built.clock.now + APPROVE_GUARD_MS);
    expect(await built.app.approve("ap_1")).toBe(false);
    expect(built.voice.approvals).toEqual([]);

    built.clock.now += APPROVE_GUARD_MS;
    expect(await built.app.approve("ap_1")).toBe(true);
    expect(built.voice.approvals).toHaveLength(1);
  });

  it("starts the wait again when the server replaces what the request says", async () => {
    const built = await live();
    request(built, "ap_1");
    built.clock.now += 30_000;
    built.voice.call.emit("turn.approval_requested", {
      approvalId: "ap_1",
      version: 2,
      digest: "d2",
      text: "Enviar o contrato para todos@empresa.com",
    });
    // It was announced again, like a new one.
    expect(built.cues.filter((cue) => cue === "approval")).toHaveLength(2);
    expect(await built.app.approve("ap_1")).toBe(false);
    built.clock.now += APPROVE_GUARD_MS;
    expect(await built.app.approve("ap_1")).toBe(true);
    expect(built.voice.approvals).toMatchObject([{ approval: "ap_1", options: { version: "2", digest: "d2" } }]);
  });

  it("says why a yes would not count, so the panel names a cause only when it is the one", async () => {
    const built = await live();
    built.voice.call.emit("turn.approval_requested", {
      approvalId: "ap_1",
      version: 1,
      digest: "d",
      text: "Enviar o contrato",
      expiresAt: built.clock.now + 10_000,
    });
    expect(built.app.approveRefusal("ap_1")).toBe("soon");
    built.clock.now += APPROVE_GUARD_MS;
    expect(built.app.approveRefusal("ap_1")).toBeNull();
    // A no is on its way: the hold that ends now was not too soon, and nothing on the panel changed.
    built.voice.call.denyWait = new Promise<void>(() => undefined);
    void built.app.deny("ap_1");
    expect(built.app.approveRefusal("ap_1")).toBe("closed");
    expect(await built.app.approve("ap_1")).toBe(false);
    expect(built.app.approveRefusal("ap_9")).toBe("closed");

    request(built, "ap_2");
    built.voice.call.emit("turn.approval_requested", {
      approvalId: "ap_3",
      version: 1,
      digest: "d",
      text: "Enviar o contrato",
      expiresAt: built.clock.now + 5000,
    });
    built.clock.now += 5000;
    expect(built.app.approveRefusal("ap_2")).toBeNull();
    expect(built.app.approveRefusal("ap_3")).toBe("late");
  });

  it("does not send a yes after the request's deadline, and says it did not", async () => {
    const built = await live();
    built.voice.call.emit("turn.approval_requested", {
      approvalId: "ap_1",
      version: 1,
      digest: "d",
      text: "Enviar o contrato",
      expiresAt: built.clock.now + 10_000,
    });
    built.clock.now += 10_000;
    expect(await built.app.approve("ap_1")).toBe(false);
    expect(built.voice.approvals).toEqual([]);
  });
});

describe("a request whose words were replaced", () => {
  const replace = (built: Rig, approvalId: string) =>
    built.voice.call.emit("turn.approval_requested", {
      approvalId,
      version: 2,
      digest: "d2",
      text: "Enviar o contrato para todos@empresa.com",
    });

  it("is marked as changed from when the new words were first drawn, once", async () => {
    const built = await live();
    request(built, "ap_1");
    built.app.requestOnScreen("ap_1");
    expect(built.app.changeShownAt("ap_1", built.clock.now)).toBe(0);
    built.clock.now += 30_000;
    // Folded away when the server swaps the words; drawn again two seconds later.
    replace(built, "ap_1");
    built.clock.now += 2000;
    const drawn = built.clock.now;
    expect(built.app.changeShownAt("ap_1", drawn)).toBe(drawn);
    built.app.requestOnScreen("ap_1", drawn);
    expect(built.app.changeShownAt("ap_1", drawn)).toBe(drawn);

    // Folded and unfolded again, twenty seconds on: the same words, already read. Not new again.
    built.clock.now += 20_000;
    expect(built.app.changeShownAt("ap_1", built.clock.now)).toBe(drawn);
    built.app.requestOnScreen("ap_1");
    expect(built.app.changeShownAt("ap_1", built.clock.now)).toBe(drawn);
    // The wait before a yes does start again each time: that is about the pointer, not the words.
    expect(built.app.approveReadyAt("ap_1")).toBe(built.clock.now + APPROVE_GUARD_MS);
  });

  it("is not marked when what it said before was never in front of the person", async () => {
    const built = await live();
    request(built, "ap_1");
    request(built, "ap_2");
    built.app.requestOnScreen("ap_1");
    // The second one waits in its one line, where its words are not shown, and changes there.
    replace(built, "ap_2");
    built.clock.now += 60_000;
    expect(built.app.changeShownAt("ap_2", built.clock.now)).toBe(0);
    built.app.requestOnScreen("ap_2");
    expect(built.app.changeShownAt("ap_2", built.clock.now)).toBe(0);
    // A change after that is one the person has to read again.
    built.clock.now += 5000;
    built.voice.call.emit("turn.approval_requested", {
      approvalId: "ap_2",
      version: 3,
      digest: "d3",
      text: "Enviar o contrato para todos",
    });
    expect(built.app.changeShownAt("ap_2", built.clock.now)).toBe(built.clock.now);
  });

  it("forgets what was drawn when the next call begins", async () => {
    const built = await live();
    request(built, "ap_1");
    built.app.requestOnScreen("ap_1");
    await built.app.hangUp();
    await built.app.startCall("main");
    request(built, "ap_1");
    replace(built, "ap_1");
    expect(built.app.changeShownAt("ap_1", built.clock.now)).toBe(0);
  });
});

describe("whether the panel is on screen", () => {
  it("is learnt from the shell when the page loads, and followed from then on", async () => {
    const hidden = await ready();
    expect(hidden.app.panelShown.value).toBe(false);
    await hidden.shell.api().showPanel();
    expect(hidden.app.panelShown.value).toBe(true);
    hidden.shell.hide();
    expect(hidden.app.panelShown.value).toBe(false);

    // The page was loaded again in a window that is on screen: no "shown" will ever say so.
    const reloaded = await ready((shell) => {
      shell.visible = true;
    });
    expect(reloaded.app.panelShown.value).toBe(true);
  });

  it("does not make the person wait again for news that lands on a panel they are looking at", async () => {
    const built = await live((shell) => {
      shell.visible = true;
    });
    request(built, "ap_1");
    built.clock.now += 5000;
    // Another piece of work completes while the request is being read.
    built.voice.call.emit("work.state", { turnId: "t1", state: "done" });
    built.voice.call.emit("turn.completed", { turnId: "t1", fullText: "Pronto.", spokenText: "Pronto." });
    expect(built.cues).toContain("result");
    expect(await built.app.approve("ap_1")).toBe(true);
    expect(built.voice.approvals).toHaveLength(1);
  });
});

describe("the room the panel's window has on the screen", () => {
  it("is handed to the page's style, so the panel is laid out within it and not cut by the screen", async () => {
    const built = await ready();
    // No limit said: the panel's own cap stands.
    expect(pageStyle.has("--panel-room")).toBe(false);
    built.shell.room = 582;
    built.shell.broadcast();
    expect(pageStyle.get("--panel-room")).toBe("582px");
    built.shell.room = 471.6;
    built.shell.broadcast();
    expect(pageStyle.get("--panel-room")).toBe("471px");
    // Nonsense is no limit at all.
    for (const room of [Number.NaN, -5, 0, undefined]) {
      built.shell.room = room;
      built.shell.broadcast();
      expect(pageStyle.has("--panel-room")).toBe(false);
    }
  });
});

describe("the list of sessions", () => {
  it("is read again when this Mac is paired again, with another key or another server", async () => {
    const built = await ready();
    expect(built.app.sessions.value.items.map((item) => item.name)).toEqual(["main", "casa"]);
    built.lists.next.push([{ name: "loja", agentId: "loja", activeCalls: 0 }]);
    built.shell.settings = { ...built.shell.settings, serverUrl: "https://outro.exemplo.com.br", session: "loja" };
    built.shell.pairing = { paired: true, savedAt: 2, hint: "77aa" };
    built.shell.broadcast();
    await until(() => built.app.sessions.value.items[0]?.name === "loja");
    expect(built.app.selected.value).toBe("loja");
    expect(built.lists.count).toBe(2);
  });

  it("is not read again for a change that has nothing to do with it", async () => {
    const built = await ready();
    built.shell.settings = { ...built.shell.settings, sounds: false };
    built.shell.broadcast();
    await tick(5);
    expect(built.lists.count).toBe(1);
  });

  it("does not let an answer that was on its way repaint over a forgotten key", async () => {
    const built = await ready();
    let answer: (items: SessionTarget[]) => void = () => undefined;
    built.lists.next.push(new Promise<SessionTarget[]>((resolve) => (answer = resolve)));
    const pending = built.app.refreshSessions();
    built.shell.pairing = { paired: false };
    built.shell.broadcast();
    answer(MAIN);
    await pending;
    expect(built.app.sessions.value).toMatchObject({ status: "failed", items: [], failure: { code: "NOT_PAIRED" } });
  });
});

describe("microphone and output", () => {
  const outputs = [
    { kind: "audiooutput", deviceId: "default", label: "Default - MacBook Pro Speakers" },
    { kind: "audiooutput", deviceId: "out-1", label: "RC-505mk2" },
  ];

  it("plays the cues on the saved output once the device list is in", async () => {
    const built = rig((shell) => {
      shell.settings = { ...shell.settings, outputId: "out-1", outputLabel: "RC-505mk2" };
    });
    built.devices.list = outputs;
    await built.app.init();
    expect(built.app.outputLabel.value).toBe("RC-505mk2");
    expect(built.cueOutputs.at(-1)).toBe("out-1");
  });

  it("moves the call to the saved output when it is plugged in mid-call, and back when it goes", async () => {
    const built = rig((shell) => {
      shell.settings = { ...shell.settings, outputId: "out-1", outputLabel: "RC-505mk2" };
    });
    built.devices.list = [outputs[0]!];
    await built.app.init();
    await built.app.startCall("main");
    built.media.peer.emitTrack();
    expect(built.media.audio.sinkId).toBe("");

    built.devices.list = outputs;
    built.devices.changed();
    await until(() => built.media.audio.sinkId === "out-1");
    expect(built.app.outputLabel.value).toBe("RC-505mk2");
    expect(built.cueOutputs.at(-1)).toBe("out-1");

    built.devices.list = [outputs[0]!];
    built.devices.changed();
    await until(() => built.media.audio.sinkId === "");
    expect(built.app.outputLabel.value).toBe("MacBook Pro Speakers");
  });

  it("keeps a microphone only once it opened: the name on screen is the one in use", async () => {
    const built = await live();
    built.media.micResults.push(named("NotReadableError"));
    await built.app.chooseMic({ id: "scarlett", label: "Scarlett 2i2", isDefault: false });
    expect(built.shell.saved.some((patch) => "micId" in patch)).toBe(false);
    expect(built.app.call.value.notice?.code).toBe("MIC_SWITCH_FAILED");

    await built.app.chooseMic({ id: "scarlett", label: "Scarlett 2i2", isDefault: false });
    expect(built.shell.settings).toMatchObject({ micId: "scarlett", micLabel: "Scarlett 2i2" });
    expect(built.media.mic.tracks[0]?.device).toBe("scarlett");
  });

  const everything = [
    { kind: "audioinput", deviceId: "default", label: "Default - MacBook Pro Microphone" },
    { kind: "audioinput", deviceId: "mic-airpods", label: "AirPods Pro" },
    { kind: "audiooutput", deviceId: "default", label: "Default - MacBook Pro Speakers" },
    { kind: "audiooutput", deviceId: "out-airpods", label: "AirPods Pro" },
  ];

  /** The settings window saved: the main process tells every window the new state. */
  const savedElsewhere = (built: Rig, patch: Partial<AppSettings>) => {
    const next: Record<string, unknown> = { ...built.shell.settings, ...patch };
    for (const name of ["micId", "micLabel", "outputId", "outputLabel"]) if (next[name] === "") delete next[name];
    built.shell.settings = next as unknown as AppSettings;
    built.shell.broadcast();
  };

  it("moves the call to what was picked in the settings window, and back to the system's devices", async () => {
    const built = rig();
    built.devices.list = everything;
    await built.app.init();
    await built.app.startCall("main");
    built.media.peer.emitTrack();
    // The look at the devices that every start makes is over: what follows is the pick's own doing.
    await built.app.refreshDevices();
    expect(built.media.micRequests).toHaveLength(1);
    expect(built.media.mic.tracks[0]?.device).toBe("");
    expect(built.app.micLabel.value).toBe("MacBook Pro Microphone");

    savedElsewhere(built, {
      micId: "mic-airpods",
      micLabel: "AirPods Pro",
      outputId: "out-airpods",
      outputLabel: "AirPods Pro",
    });
    await until(() => built.media.mic.tracks[0]?.device === "mic-airpods");
    await until(() => built.media.audio.sinkId === "out-airpods");
    await until(() => built.app.micLabel.value === "AirPods Pro");
    expect(built.app.outputLabel.value).toBe("AirPods Pro");
    expect(built.media.peer.getSenders()[0]?.track).toBe(built.media.mic.tracks[0]);

    // "Padrão do sistema", for both: a choice, not a device that went away.
    savedElsewhere(built, { micId: "", micLabel: "", outputId: "", outputLabel: "" });
    await until(() => built.media.streams.length === 3);
    expect(built.media.mic.tracks[0]?.device).toBe("");
    await until(() => built.media.audio.sinkId === "");
    await until(() => built.app.micLabel.value === "MacBook Pro Microphone");
    expect(built.app.outputLabel.value).toBe("MacBook Pro Speakers");
  });

  it("keeps naming the microphone in use when the one picked in the settings window does not open", async () => {
    const built = rig();
    built.devices.list = everything;
    await built.app.init();
    await built.app.startCall("main");
    await built.app.refreshDevices();
    expect(built.media.micRequests).toHaveLength(1);
    const first = built.media.mic;
    built.media.micResults.push(named("NotReadableError"));
    savedElsewhere(built, { micId: "mic-airpods", micLabel: "AirPods Pro" });
    await until(() => built.app.call.value.notice?.code === "MIC_SWITCH_FAILED");
    expect(built.media.mic).toBe(first);
    expect(first.tracks[0]?.readyState).toBe("live");
    // The saved choice is the AirPods; what the call is on is still the MacBook's.
    expect(built.app.micLabel.value).toBe("MacBook Pro Microphone");

    // Looking at the panel again does not knock on the same door every time.
    const asked = built.media.micRequests.length;
    await built.app.refreshDevices();
    await built.app.refreshDevices();
    expect(built.media.micRequests).toHaveLength(asked);
    // Plugging something in is a reason to try once more.
    built.devices.changed();
    await until(() => built.media.mic.tracks[0]?.device === "mic-airpods");
    await until(() => built.app.micLabel.value === "AirPods Pro");
  });

  const gate = () => {
    let open: () => void = () => undefined;
    const wait = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { wait, open };
  };

  it("applies a pick made while the call was still opening its microphone, and names it only then", async () => {
    for (const [saved, picked] of [
      ["mic-airpods", ""],
      ["", "mic-airpods"],
    ] as const) {
      const label = (id: string) => (id ? "AirPods Pro" : "MacBook Pro Microphone");
      const built = rig((shell) => {
        if (saved) shell.settings = { ...shell.settings, micId: saved, micLabel: "AirPods Pro" };
      });
      built.devices.list = everything;
      await built.app.init();
      const opening = gate();
      built.media.micWaits.push(opening.wait);
      const starting = built.app.startCall("main");
      await until(() => built.media.micRequests.length === 1);
      // The settings window picks the other one before the call has a microphone to move.
      savedElsewhere(built, { micId: picked, micLabel: picked ? "AirPods Pro" : "" });
      await tick(10);
      expect(built.media.micRequests).toHaveLength(1);
      // Still what the call is opening.
      expect(built.app.micLabel.value).toBe(label(saved));
      opening.open();
      await starting;
      await until(() => built.media.micRequests.length === 2);
      await until(() => built.app.micLabel.value === label(picked));
      expect(built.media.mic.tracks[0]?.device).toBe(picked);
      expect(built.media.peer.getSenders()[0]?.track).toBe(built.media.mic.tracks[0]);
    }
  });

  it("does not name a microphone whose switch another one overtook, and moves to it at the next look", async () => {
    const scarlett = { kind: "audioinput", deviceId: "mic-scarlett", label: "Scarlett 2i2" };
    const built = rig((shell) => {
      shell.settings = { ...shell.settings, micId: "mic-airpods", micLabel: "AirPods Pro" };
    });
    built.devices.list = [...everything, scarlett];
    await built.app.init();
    await built.app.startCall("main");
    await built.app.refreshDevices();
    const airpods = built.media.mic;
    // The Scarlett takes a while to open, and the AirPods go back in their case meanwhile.
    const slow = gate();
    built.media.micWaits.push(slow.wait);
    savedElsewhere(built, { micId: "mic-scarlett", micLabel: "Scarlett 2i2" });
    await until(() => built.media.micRequests.length === 2);
    built.devices.list = built.devices.list.filter((device) => device.deviceId !== "mic-airpods");
    airpods.tracks[0]!.unplug();
    await until(() => built.media.mic.tracks[0]?.device === "");
    slow.open();
    await tick(10);
    // The call fell back to the system's microphone: the Scarlett that opened late was dropped.
    expect(built.app.micLabel.value).not.toBe("Scarlett 2i2");
    // The pick still stands. What was unplugged makes the app look at the devices again.
    built.devices.changed();
    await until(() => built.media.mic.tracks[0]?.device === "mic-scarlett");
    await until(() => built.app.micLabel.value === "Scarlett 2i2");
    expect(built.media.peer.getSenders()[0]?.track).toBe(built.media.mic.tracks[0]);
  });

  const scarlettMic = { kind: "audioinput", deviceId: "mic-scarlett", label: "Scarlett 2i2" };
  const AIRPODS = { id: "mic-airpods", label: "AirPods Pro", isDefault: false };
  const SCARLETT = { id: "mic-scarlett", label: "Scarlett 2i2", isDefault: false };
  const SYSTEM = { id: "default", label: "MacBook Pro Microphone", isDefault: true };
  const micSaves = (built: Rig) => built.shell.saved.filter((patch) => "micId" in patch);

  /** A call on the system's microphone, with the look at the devices that every start makes over. */
  const onSystemMic = async (): Promise<Rig> => {
    const built = rig();
    built.devices.list = [...everything, scarlettMic];
    await built.app.init();
    await built.app.startCall("main");
    built.media.peer.emitTrack();
    await built.app.refreshDevices();
    expect(built.media.micRequests).toHaveLength(1);
    return built;
  };

  it("ends on the last microphone picked on the panel when the one picked before it opens late", async () => {
    const built = await onSystemMic();
    // The AirPods take a while to open; the name does not change meanwhile, and the person picks again.
    const slow = gate();
    built.media.micWaits.push(slow.wait);
    const first = built.app.chooseMic(AIRPODS);
    await until(() => built.media.micRequests.length === 2);
    await built.app.chooseMic(SCARLETT);
    expect(built.app.micLabel.value).toBe("Scarlett 2i2");
    slow.open();
    await first;
    await tick(10);
    await built.app.refreshDevices();
    // Neither the call nor the saved choice goes back to the pick that was replaced.
    expect(built.app.micLabel.value).toBe("Scarlett 2i2");
    expect(built.media.peer.getSenders()[0]?.track?.device).toBe("mic-scarlett");
    expect(built.shell.settings.micId).toBe("mic-scarlett");
    expect(micSaves(built)).toEqual([{ micId: "mic-scarlett", micLabel: "Scarlett 2i2" }]);
    expect(built.media.micRequests).toHaveLength(3);
  });

  it("ends on the system's microphone when that was picked last, on the panel or in the settings window", async () => {
    for (const where of ["panel", "settings"] as const) {
      const built = await onSystemMic();
      await built.app.chooseMic(SCARLETT);
      const slow = gate();
      built.media.micWaits.push(slow.wait);
      const first = built.app.chooseMic(AIRPODS);
      await until(() => built.media.micRequests.length === 3);
      // "Padrão do sistema", which opens at once.
      if (where === "panel") await built.app.chooseMic(SYSTEM);
      else savedElsewhere(built, { micId: "", micLabel: "" });
      await until(() => built.media.peer.getSenders()[0]?.track?.device === "");
      await until(() => built.app.micLabel.value === "MacBook Pro Microphone");
      slow.open();
      await first;
      await tick(10);
      await built.app.refreshDevices();
      expect(built.app.micLabel.value).toBe("MacBook Pro Microphone");
      expect(built.media.peer.getSenders()[0]?.track?.device).toBe("");
      expect(built.shell.settings.micId).toBeUndefined();
      expect(micSaves(built).some((patch) => patch.micId === "mic-airpods")).toBe(false);
      expect(built.media.micRequests).toHaveLength(4);
    }
  });

  it("says nothing of a microphone that never answered once another was picked in its place", async () => {
    const built = await onSystemMic();
    built.media.micWaits.push(new Promise<void>(() => undefined));
    const first = built.app.chooseMic(AIRPODS);
    await until(() => built.media.micRequests.length === 2);
    await built.app.chooseMic(SCARLETT);
    // The AirPods' time limit passes over a call that is on the Scarlett, as asked.
    await first;
    expect(built.app.call.value.notice).toBeUndefined();
    expect(built.app.micLabel.value).toBe("Scarlett 2i2");
    expect(micSaves(built)).toEqual([{ micId: "mic-scarlett", micLabel: "Scarlett 2i2" }]);
  });

  it("applies a pick made on the panel that the unplugging of the microphone in use overtook", async () => {
    const built = rig((shell) => {
      shell.settings = { ...shell.settings, micId: "mic-airpods", micLabel: "AirPods Pro" };
    });
    built.devices.list = [...everything, scarlettMic];
    await built.app.init();
    await built.app.startCall("main");
    await built.app.refreshDevices();
    const airpods = built.media.mic;
    const slow = gate();
    built.media.micWaits.push(slow.wait);
    const pick = built.app.chooseMic(SCARLETT);
    await until(() => built.media.micRequests.length === 2);
    built.devices.list = built.devices.list.filter((device) => device.deviceId !== "mic-airpods");
    airpods.tracks[0]!.unplug();
    await until(() => built.media.mic.tracks[0]?.device === "");
    slow.open();
    await pick;
    // The Scarlett that opened late was dropped, and is not named for having been picked.
    expect(built.media.peer.getSenders()[0]?.track?.device).toBe("");
    expect(built.app.micLabel.value).not.toBe("Scarlett 2i2");
    // It is still the choice: saved, and applied at the look that follows.
    expect(built.shell.settings.micId).toBe("mic-scarlett");
    await until(() => built.media.peer.getSenders()[0]?.track?.device === "mic-scarlett");
    await until(() => built.app.micLabel.value === "Scarlett 2i2");
    expect(micSaves(built)).toEqual([{ micId: "mic-scarlett", micLabel: "Scarlett 2i2" }]);
  });

  it("is not left without a microphone when the saved one drops off, comes back and does not open", async () => {
    const built = rig((shell) => {
      shell.settings = { ...shell.settings, micId: "mic-scarlett", micLabel: "Scarlett 2i2" };
    });
    const list = [...everything, scarlettMic];
    built.devices.list = list;
    await built.app.init();
    await built.app.startCall("main");
    await built.app.refreshDevices();
    const scarlett = built.media.mic;
    expect(scarlett.tracks[0]?.device).toBe("mic-scarlett");
    // It drops off, and the system's microphone takes a moment to open.
    const fallback = gate();
    built.media.micWaits.push(fallback.wait);
    built.media.micResults.push(null, named("NotReadableError"));
    built.devices.list = list.filter((device) => device.deviceId !== "mic-scarlett");
    scarlett.tracks[0]!.unplug();
    built.devices.changed();
    await until(() => built.media.micRequests.length === 2);
    // Back in the list before that (a hub that blinked), and still busy.
    built.devices.list = list;
    built.devices.changed();
    await until(() => built.app.call.value.notice?.code === "MIC_SWITCH_FAILED");
    fallback.open();
    await until(() => built.media.peer.getSenders()[0]?.track?.readyState === "live");
    expect(built.media.peer.getSenders()[0]?.track?.device).toBe("");
    expect(built.app.micLabel.value).toBe("MacBook Pro Microphone");
  });

  it("does not let a microphone that never answers hold up what is picked after it", async () => {
    const built = rig();
    built.devices.list = [...everything, { kind: "audioinput", deviceId: "mic-scarlett", label: "Scarlett 2i2" }];
    await built.app.init();
    await built.app.startCall("main");
    built.media.peer.emitTrack();
    await built.app.refreshDevices();
    built.media.micWaits.push(new Promise<void>(() => undefined));
    savedElsewhere(built, { micId: "mic-airpods", micLabel: "AirPods Pro" });
    // The call's own time limit for a microphone passes, and it says so.
    await until(() => built.app.call.value.notice?.code === "MIC_SWITCH_FAILED");
    expect(built.app.micLabel.value).toBe("MacBook Pro Microphone");
    savedElsewhere(built, {
      micId: "mic-scarlett",
      micLabel: "Scarlett 2i2",
      outputId: "out-airpods",
      outputLabel: "AirPods Pro",
    });
    await until(() => built.media.mic.tracks[0]?.device === "mic-scarlett");
    await until(() => built.media.audio.sinkId === "out-airpods");
    await until(() => built.app.micLabel.value === "Scarlett 2i2");
    expect(built.app.outputLabel.value).toBe("AirPods Pro");
  });

  it("names an output only once the voice plays there", async () => {
    const built = rig();
    // The fake refuses this one, like a device that is listed and cannot be played on.
    const dead = { kind: "audiooutput", deviceId: "missing", label: "HDMI TV" };
    built.devices.list = [...everything, dead];
    await built.app.init();
    await built.app.startCall("main");
    built.media.peer.emitTrack();
    await built.app.refreshDevices();

    // Picked on the panel: not kept, like a microphone that did not open.
    await built.app.chooseOutput({ id: "missing", label: "HDMI TV", isDefault: false });
    expect(built.app.call.value.notice?.code).toBe("OUTPUT_FAILED");
    expect(built.app.outputLabel.value).toBe("MacBook Pro Speakers");
    expect(built.shell.saved.some((patch) => "outputId" in patch)).toBe(false);

    // Picked in the settings window: it is the saved choice, and still not where the voice plays.
    built.app.clearNotice();
    savedElsewhere(built, { outputId: "missing", outputLabel: "HDMI TV" });
    await until(() => built.app.call.value.notice?.code === "OUTPUT_FAILED");
    expect(built.media.audio.sinkId).toBe("");
    expect(built.app.outputLabel.value).toBe("MacBook Pro Speakers");
    // Looking at the panel again does not try it, and fail, every time.
    built.app.clearNotice();
    await built.app.refreshDevices();
    await built.app.refreshDevices();
    expect(built.app.call.value.notice).toBeUndefined();

    savedElsewhere(built, { outputId: "out-airpods", outputLabel: "AirPods Pro" });
    await until(() => built.media.audio.sinkId === "out-airpods");
    await until(() => built.app.outputLabel.value === "AirPods Pro");
  });

  const deadOutput = { kind: "audiooutput", deviceId: "missing", label: "HDMI TV" };
  const outputFailed = (built: Rig) => built.app.call.value.notice?.code === "OUTPUT_FAILED";

  it("does not name the output a call was opened with when the voice could not be put there", async () => {
    // Saved in the settings window during an earlier call, where it did not take either.
    const built = rig((shell) => {
      shell.settings = { ...shell.settings, outputId: "missing", outputLabel: "HDMI TV" };
    });
    built.devices.list = [...everything, deadOutput];
    await built.app.init();
    // Outside a call the saved choice is all there is to name.
    expect(built.app.outputLabel.value).toBe("HDMI TV");
    await built.app.startCall("main");
    built.media.peer.emitTrack();
    await until(() => outputFailed(built));
    await built.app.refreshDevices();
    expect(built.media.audio.sinkId).toBe("");
    expect(built.app.outputLabel.value).toBe("MacBook Pro Speakers");
    // Looking at the panel again does not try it, and fail, every time.
    built.app.clearNotice();
    await built.app.refreshDevices();
    await built.app.refreshDevices();
    expect(built.app.call.value.notice).toBeUndefined();
    // Something plugged in or taken out is a reason to try once more.
    built.devices.changed();
    await until(() => outputFailed(built));
    expect(built.app.outputLabel.value).toBe("MacBook Pro Speakers");
  });

  it("does not name an output picked while the call was connecting when the voice then could not go there", async () => {
    const built = rig();
    built.devices.list = [...everything, deadOutput];
    await built.app.init();
    const opening = gate();
    built.media.micWaits.push(opening.wait);
    const starting = built.app.startCall("main");
    await until(() => built.media.micRequests.length === 1);
    // No voice yet to move: the call takes the pick for when it arrives.
    savedElsewhere(built, { outputId: "missing", outputLabel: "HDMI TV" });
    await tick(10);
    opening.open();
    await starting;
    built.media.peer.emitTrack();
    await until(() => outputFailed(built));
    await built.app.refreshDevices();
    expect(built.media.audio.sinkId).toBe("");
    expect(built.app.outputLabel.value).toBe("MacBook Pro Speakers");
  });

  it("tries an output that did not take once more when it is picked again", async () => {
    const built = rig();
    built.devices.list = [...everything, deadOutput];
    await built.app.init();
    await built.app.startCall("main");
    built.media.peer.emitTrack();
    await built.app.refreshDevices();
    savedElsewhere(built, { outputId: "missing", outputLabel: "HDMI TV" });
    await until(() => outputFailed(built));
    // Back to the system's in the settings window, then the same one again: a pick, not a look.
    built.app.clearNotice();
    savedElsewhere(built, { outputId: "", outputLabel: "" });
    await tick(10);
    expect(built.app.call.value.notice).toBeUndefined();
    savedElsewhere(built, { outputId: "missing", outputLabel: "HDMI TV" });
    await until(() => outputFailed(built));
    expect(built.app.outputLabel.value).toBe("MacBook Pro Speakers");
  });

  it("does not name the microphone a call was opened with when it was not there", async () => {
    const built = rig((shell) => {
      shell.settings = { ...shell.settings, micId: "mic-airpods", micLabel: "AirPods Pro" };
    });
    built.devices.list = everything;
    await built.app.init();
    // Listed, and not found when it is asked for: the call opens on the system's microphone.
    built.media.micResults.push(named("NotFoundError"));
    await built.app.startCall("main");
    await built.app.refreshDevices();
    expect(built.media.mic.tracks[0]?.device).toBe("");
    expect(built.app.micLabel.value).toBe("MacBook Pro Microphone");
    // It is not knocked on again at every look.
    await built.app.refreshDevices();
    expect(built.media.micRequests).toHaveLength(2);
    // The devices changed: it may be there now.
    built.devices.changed();
    await until(() => built.media.mic.tracks[0]?.device === "mic-airpods");
    await until(() => built.app.micLabel.value === "AirPods Pro");
  });

  it("names the saved devices of a call that has none of its own to say otherwise", async () => {
    // The scripted call opens no microphone and plays no voice: it has nothing to set against the names.
    vi.stubGlobal("navigator", { mediaDevices: {} });
    const shell = new FakeShell();
    shell.settings = {
      ...shell.settings,
      micId: "mic-airpods",
      micLabel: "AirPods Pro",
      outputId: "out-airpods",
      outputLabel: "AirPods Pro",
    };
    const quiet: CuePlayer = {
      play: () => undefined,
      setOutput: () => undefined,
      setEnabled: () => undefined,
      close: () => undefined,
    };
    const app = new App({
      demo: true,
      shell: shell.api(),
      cues: quiet,
      controller: (onCue) => new DemoCall({ speed: 60, onCue, autoApproveMs: null }),
    });
    try {
      await app.init();
      void app.startCall("main");
      await until(() => app.call.value.phase === "live");
      await app.refreshDevices();
      expect(app.micLabel.value).toBe("AirPods Pro");
      expect(app.outputLabel.value).toBe("AirPods Pro");
    } finally {
      app.dispose();
    }
  });

  it("does nothing to the call for a choice the panel itself already applied", async () => {
    const built = rig();
    built.devices.list = everything;
    await built.app.init();
    await built.app.startCall("main");
    await built.app.chooseMic({ id: "mic-airpods", label: "AirPods Pro", isDefault: false });
    await tick(10);
    // One switch: the saving of it, which comes back as a new state, is not a second one.
    expect(built.media.micRequests).toHaveLength(2);
    expect(built.app.micLabel.value).toBe("AirPods Pro");
  });

  it("goes back to the system's microphone when asked", async () => {
    const built = await ready((shell) => {
      shell.settings = { ...shell.settings, micId: "scarlett", micLabel: "Scarlett 2i2" };
    });
    await built.app.chooseMic(undefined);
    expect(built.shell.settings.micId).toBeUndefined();
    expect(built.shell.saved.at(-1)).toEqual({ micId: "", micLabel: "" });
  });
});
