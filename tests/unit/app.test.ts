import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

beforeEach(() => {
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
  });
  vi.stubGlobal("document", { documentElement: { dataset: {}, lang: "" } });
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

  it("goes back to the system's microphone when asked", async () => {
    const built = await ready((shell) => {
      shell.settings = { ...shell.settings, micId: "scarlett", micLabel: "Scarlett 2i2" };
    });
    await built.app.chooseMic(undefined);
    expect(built.shell.settings.micId).toBeUndefined();
    expect(built.shell.saved.at(-1)).toEqual({ micId: "", micLabel: "" });
  });
});
