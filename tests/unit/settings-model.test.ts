import { describe, expect, it } from "vitest";
import type { AudioDevices } from "../../src/renderer/lib/devices.js";
import { enSettings, ptSettings } from "../../src/renderer/lib/words-settings.js";
import { SettingsModel } from "../../src/renderer/settings/model.js";
import {
  type AppSettings,
  type ConnectionCheck,
  DEFAULT_SETTINGS,
  type Pairing,
  type Shell,
  type ShellState,
} from "../../src/shared/shell.js";

const SESSIONS = ["main", "luis-dm"];
const OK: ConnectionCheck = {
  code: "OK",
  reached: true,
  serverVersion: "0.1.0",
  authorized: true,
  sessions: SESSIONS,
  live: true,
};
const refused = (code: ConnectionCheck["code"], reached = true): ConnectionCheck => ({
  code,
  reached,
  authorized: false,
  sessions: [],
});

const DEVICES: AudioDevices = {
  mics: [
    { id: "default", label: "MacBook Pro Microphone", isDefault: true },
    { id: "mic-airpods", label: "AirPods Pro", isDefault: false },
  ],
  outputs: [
    { id: "default", label: "RC-505mk2", isDefault: true },
    { id: "out-speakers", label: "MacBook Pro Speakers", isDefault: false },
  ],
};

/** The shell as the settings window sees it, keeping a pairing the way the real one does. */
class FakeShell {
  settings: AppSettings = { ...DEFAULT_SETTINGS };
  pairing: Pairing = { paired: false };
  found: { url: string } | null = null;
  /** What the next tests answer, in order. */
  answers: ConnectionCheck[] = [];
  /** macOS says no to the login item. */
  refusesLogin = false;
  /** A call is open, and whether the system gave the mute shortcut for it. */
  callLive = false;
  muteHotkeyActive = false;
  pairs: Array<{ serverUrl: string; key: string; allowInsecure?: boolean }> = [];
  checks: unknown[] = [];
  saved: Array<Partial<AppSettings>> = [];
  forgotten = 0;
  private listeners = new Set<(state: ShellState) => void>();

  state(): ShellState {
    return {
      settings: this.settings,
      pairing: this.pairing,
      micPermission: "granted",
      hotkeyActive: true,
      muteHotkeyActive: this.muteHotkeyActive,
      callLive: this.callLive,
      appVersion: "0.1.0",
      platform: "darwin",
      dark: true,
      panelAnchor: "top",
      panelVisible: false,
    };
  }

  /** The shell sends its state to every window whenever anything in it changes. */
  publish(): void {
    for (const listener of this.listeners) listener(this.state());
  }

  api(): Shell {
    const shell: Partial<Shell> = {
      getState: async () => this.state(),
      onState: (listener) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
      },
      saveSettings: async (patch) => {
        this.saved.push(patch);
        const { launchAtLogin, ...rest } = patch;
        this.settings = { ...this.settings, ...rest };
        if (launchAtLogin !== undefined && !this.refusesLogin) this.settings.launchAtLogin = launchAtLogin;
        this.publish();
        return this.state();
      },
      pair: async (input) => {
        this.pairs.push(input);
        const check = this.answers.shift() ?? OK;
        if (check.authorized) {
          this.pairing = { paired: true, savedAt: 1000, hint: input.key.slice(-4) };
          this.settings = { ...this.settings, serverUrl: input.serverUrl };
          // The real shell announces the pairing before it answers.
          this.publish();
        }
        return check;
      },
      check: async (input) => {
        this.checks.push(input);
        return this.answers.shift() ?? OK;
      },
      findServer: async () => this.found,
      forgetKey: async () => {
        this.forgotten += 1;
        this.pairing = { paired: false };
        this.publish();
        return this.state();
      },
      askMicrophone: async () => "granted",
    };
    return shell as Shell;
  }
}

async function open(setup: (shell: FakeShell) => void = () => undefined) {
  const shell = new FakeShell();
  setup(shell);
  const model = new SettingsModel({
    shell: shell.api(),
    devices: async () => DEVICES,
    watchDevices: () => () => undefined,
    now: () => 1000 + 3 * 86_400_000,
  });
  await model.init();
  // The search for a local server and the device list run beside the first state.
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { shell, model };
}

const paired = (shell: FakeShell) => {
  shell.pairing = { paired: true, savedAt: 1000, hint: "9f3a" };
  shell.settings.serverUrl = "https://ravi.exemplo.com.br";
};

describe("the address field", () => {
  it("starts with the saved address and takes the server found on this machine", async () => {
    const { model } = await open((shell) => {
      shell.found = { url: "http://127.0.0.1:7777" };
    });
    expect(model.address.value).toBe("http://127.0.0.1:7777");
    expect(model.foundHere.value).toBe(true);
  });

  it("never replaces what the person typed", async () => {
    const shell = new FakeShell();
    let answer: (found: { url: string } | null) => void = () => undefined;
    const api = shell.api();
    api.findServer = () => new Promise((resolve) => (answer = resolve));
    const model = new SettingsModel({ shell: api, devices: async () => DEVICES, watchDevices: () => () => undefined });
    await model.init();
    model.typeAddress("https://ravi.exemplo.com.br");
    answer({ url: "http://127.0.0.1:4211" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(model.address.value).toBe("https://ravi.exemplo.com.br");
    expect(model.foundHere.value).toBe(false);
  });

  it("is not rewritten by a search that ends after the person used the form", async () => {
    // A remembered server that is not answering now; the search goes on to this machine's ports.
    const slow = async (use: (model: SettingsModel, api: Shell) => Promise<void> | void) => {
      const shell = new FakeShell();
      shell.settings.serverUrl = "https://ravi.exemplo.com.br";
      shell.answers = [refused("SERVER_UNREACHABLE", false)];
      let answer: (found: { url: string } | null) => void = () => undefined;
      const api = shell.api();
      api.findServer = () => new Promise((resolve) => (answer = resolve));
      const model = new SettingsModel({
        shell: api,
        devices: async () => DEVICES,
        watchDevices: () => () => undefined,
      });
      await model.init();
      await use(model, api);
      answer({ url: "http://127.0.0.1:7777" });
      await new Promise((resolve) => setTimeout(resolve, 0));
      return { model, shell };
    };

    // The key was typed and the button pressed: the address under the result is the one tested.
    const pressed = await slow(async (model) => {
      model.typeKey("rctx_for_the_remote_server");
      await model.pair();
    });
    expect(pressed.model.result.value?.check.code).toBe("SERVER_UNREACHABLE");
    expect(pressed.model.address.value).toBe("https://ravi.exemplo.com.br");
    // A second press, with nothing typed in between, sends the key where the first one went.
    await pressed.model.pair();
    expect(pressed.shell.pairs.map((pair) => pair.serverUrl)).toEqual([
      "https://ravi.exemplo.com.br",
      "https://ravi.exemplo.com.br",
    ]);
    // The search is still believed for what it is: a Ravi answers on this machine.
    expect(pressed.model.found.value).toBe("http://127.0.0.1:7777");
    expect(pressed.model.search.value).toBe("done");

    // A key in the field is the person saying where it goes: the address stays theirs.
    const typed = await slow((model) => model.typeKey("rctx_for_the_remote_server"));
    expect(typed.model.address.value).toBe("https://ravi.exemplo.com.br");
    expect(typed.model.search.value).toBe("done");

    // Nor while the test is still running: the field is locked then, and what is tested is what it says.
    const busy = await slow((model, api) => {
      api.pair = () => new Promise(() => undefined);
      model.typeKey("rctx_for_the_remote_server");
      void model.pair();
    });
    expect(busy.model.address.value).toBe("https://ravi.exemplo.com.br");

    // Untouched, the form still takes what the search found.
    const untouched = await slow(() => undefined);
    expect(untouched.model.address.value).toBe("http://127.0.0.1:7777");
  });

  it("takes the question about plain http away whenever the address it was about changes", async () => {
    const { shell, model } = await open((fake) => {
      fake.settings.serverUrl = "http://192.168.1.20:4211";
      fake.found = null;
      fake.answers = [refused("INSECURE_ADDRESS")];
    });
    model.typeKey("rctx_secret_9f3a");
    await model.pair();
    expect(model.result.value?.check.code).toBe("INSECURE_ADDRESS");
    // The saved address changes under the form (another window, a pairing elsewhere).
    shell.settings = { ...shell.settings, serverUrl: "http://127.0.0.1:4211" };
    shell.publish();
    expect(model.address.value).toBe("http://127.0.0.1:4211");
    // A yes to plain http was never asked about this address: the question is gone with the old one.
    expect(model.result.value).toBeNull();
  });

  it("only says 'found on this machine' about this machine", async () => {
    const { model } = await open((shell) => {
      shell.settings.serverUrl = "https://ravi.exemplo.com.br";
      // The search tries the address in use first, wherever it is.
      shell.found = { url: "https://ravi.exemplo.com.br" };
    });
    expect(model.foundHere.value).toBe(false);
  });

  it("does not search when there is already a pairing", async () => {
    const { model } = await open(paired);
    expect(model.search.value).toBe("idle");
    expect(model.view.value).toBe("stored");
  });

  it("keeps the address the search found when the shell sends its state for another reason", async () => {
    const { shell, model } = await open((fake) => {
      fake.found = { url: "http://127.0.0.1:37483" };
    });
    expect(model.address.value).toBe("http://127.0.0.1:37483");
    // A theme chosen in Geral, the microphone allowed, the system going dark: none is about the address.
    await model.setTheme("dark");
    await model.askMicrophone();
    shell.publish();
    expect(model.address.value).toBe("http://127.0.0.1:37483");
    expect(model.foundHere.value).toBe(true);
    model.typeKey("rctx_secret_9f3a");
    await model.pair();
    expect(shell.pairs[0]?.serverUrl).toBe("http://127.0.0.1:37483");
  });

  it("still follows the saved address when that address itself changes", async () => {
    const { shell, model } = await open();
    shell.settings = { ...shell.settings, serverUrl: "https://ravi.exemplo.com.br" };
    shell.publish();
    expect(model.address.value).toBe("https://ravi.exemplo.com.br");
  });
});

describe("what the search said, after a test", () => {
  it("drops 'found on this machine' when that address stops answering", async () => {
    const { model } = await open((fake) => {
      fake.found = { url: "http://127.0.0.1:7777" };
      fake.answers = [refused("SERVER_UNREACHABLE", false)];
    });
    expect(model.foundHere.value).toBe(true);
    model.typeKey("rctx_secret_9f3a");
    await model.pair();
    expect(model.result.value?.check.code).toBe("SERVER_UNREACHABLE");
    expect(model.foundHere.value).toBe(false);
    // One address going quiet is not a search of the machine.
    expect(model.nothingHere.value).toBe(false);
  });

  it("takes back 'no Ravi answered on this machine' once a test reaches one here", async () => {
    for (const answer of [OK, refused("KEY_INVALID")]) {
      const { model } = await open((fake) => {
        fake.answers = [answer];
      });
      expect(model.nothingHere.value).toBe(true);
      model.typeKey("rctx_secret_9f3a");
      await model.pair();
      expect(model.nothingHere.value, answer.code).toBe(false);
      expect(model.foundHere.value, answer.code).toBe(true);
    }
  });

  it("keeps it when what answered here is not a Ravi, or is on another machine", async () => {
    const other = await open((fake) => {
      fake.answers = [refused("NOT_RAVI")];
    });
    other.model.typeAddress("http://127.0.0.1:8080");
    other.model.typeKey("rctx_secret_9f3a");
    await other.model.pair();
    expect(other.model.nothingHere.value).toBe(true);
    expect(other.model.foundHere.value).toBe(false);

    const away = await open();
    away.model.typeAddress("https://ravi.exemplo.com.br");
    away.model.typeKey("rctx_secret_9f3a");
    await away.model.pair();
    expect(away.model.found.value).toBeNull();
    expect(away.model.foundHere.value).toBe(false);
  });

  it("does not believe a search that ends after a test said otherwise", async () => {
    const shell = new FakeShell();
    let answer: (found: { url: string } | null) => void = () => undefined;
    const api = shell.api();
    api.findServer = () => new Promise((resolve) => (answer = resolve));
    const model = new SettingsModel({ shell: api, devices: async () => DEVICES, watchDevices: () => () => undefined });
    await model.init();
    expect(model.search.value).toBe("running");
    model.typeKey("rctx_secret_9f3a");
    await model.pair();
    expect(model.foundHere.value).toBe(true);
    // The search tried other ports and found nothing: older news than the test.
    answer(null);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(model.foundHere.value).toBe(true);
    expect(model.nothingHere.value).toBe(false);
    expect(model.search.value).toBe("done");
  });
});

describe("pairing", () => {
  it("empties the key once the server accepted it, and leaves the form where it was", async () => {
    const { shell, model } = await open();
    model.typeAddress("http://127.0.0.1:4211");
    model.typeKey("rctx_secret_9f3a");
    const views: string[] = [];
    const stop = model.view.subscribe((view) => views.push(view));
    await model.pair();
    stop();
    expect(shell.pairs).toEqual([{ serverUrl: "http://127.0.0.1:4211", key: "rctx_secret_9f3a" }]);
    expect(model.key.value).toBe("");
    expect(model.paired.value).toBe(true);
    expect(model.result.value).toMatchObject({ by: "pair", check: { code: "OK" } });
    // The key field the person was looking at never went away, not even for a frame.
    expect(new Set(views)).toEqual(new Set(["form"]));
  });

  it("keeps what was typed when the test fails, and stores nothing", async () => {
    const { shell, model } = await open((fake) => {
      fake.answers = [refused("KEY_INVALID")];
    });
    model.typeAddress("127.0.0.1:4211");
    model.typeKey("rctx_wrong");
    await model.pair();
    expect(model.address.value).toBe("127.0.0.1:4211");
    expect(model.key.value).toBe("rctx_wrong");
    expect(model.paired.value).toBe(false);
    expect(model.result.value?.check.code).toBe("KEY_INVALID");
    expect(shell.pairing.paired).toBe(false);
  });

  it("empties the key whenever it was accepted, even if a later step failed", async () => {
    const { model } = await open((fake) => {
      fake.answers = [{ code: "LIVE_NOT_READY", reached: true, authorized: true, sessions: SESSIONS }];
    });
    model.typeKey("rctx_secret_9f3a");
    await model.pair();
    expect(model.key.value).toBe("");
    expect(model.paired.value).toBe(true);
    expect(model.view.value).toBe("form");
  });

  it("tests the stored key, and asks for none, when the form that paired is submitted again", async () => {
    const { shell, model } = await open();
    expect(model.testsStored.value).toBe(false);
    model.typeKey("rctx_secret_9f3a");
    await model.pair();
    expect(model.view.value).toBe("form");
    expect(model.testsStored.value).toBe(true);
    await model.submit();
    // The key was shown once and is stored: nothing asks for it, and no empty key goes out.
    expect(shell.pairs).toHaveLength(1);
    expect(shell.checks).toEqual([undefined]);
    expect(model.result.value).toMatchObject({ by: "test", check: { code: "OK" } });
    expect(model.view.value).toBe("form");
  });

  it("does the same after a pairing that stored the key and stopped at a later step", async () => {
    const { shell, model } = await open((fake) => {
      fake.answers = [{ code: "LIVE_NOT_READY", reached: true, authorized: true, sessions: SESSIONS }];
    });
    model.typeKey("rctx_secret_9f3a");
    await model.submit();
    expect(model.result.value?.check.code).toBe("LIVE_NOT_READY");
    // The server was fixed; the person presses the same button.
    await model.submit();
    expect(shell.pairs).toHaveLength(1);
    expect(shell.checks).toHaveLength(1);
    expect(model.result.value).toMatchObject({ by: "test", check: { code: "OK" } });
    expect(model.paired.value).toBe(true);
  });

  it("pairs again, from the same form, with a new key or for another address", async () => {
    const { shell, model } = await open();
    model.typeKey("rctx_secret_9f3a");
    await model.submit();
    model.typeKey("rctx_other_0001");
    expect(model.testsStored.value).toBe(false);
    await model.submit();
    expect(shell.pairs.map((input) => input.key)).toEqual(["rctx_secret_9f3a", "rctx_other_0001"]);

    // The stored key belongs to the address it was paired with: it is not tried on another.
    model.typeAddress("https://outro.exemplo.com.br");
    expect(model.testsStored.value).toBe(false);
    shell.answers = [refused("NO_KEY")];
    await model.submit();
    expect(shell.pairs.at(-1)).toEqual({ serverUrl: "https://outro.exemplo.com.br", key: "" });
    expect(shell.checks).toHaveLength(0);
  });

  it("reports a test that blew up as one that did not finish", async () => {
    const shell = new FakeShell();
    const api = shell.api();
    api.pair = async () => {
      throw new Error("ipc closed");
    };
    const model = new SettingsModel({ shell: api, devices: async () => DEVICES, watchDevices: () => () => undefined });
    await model.init();
    model.typeKey("rctx_secret");
    await model.pair();
    expect(model.result.value?.check.code).toBe("UNKNOWN");
    expect(model.busy.value).toBeNull();
    expect(model.key.value).toBe("rctx_secret");
  });
});

describe("plain http to another machine", () => {
  const ask = async () => {
    const built = await open((fake) => {
      fake.answers = [refused("INSECURE_ADDRESS")];
    });
    built.model.typeAddress("http://192.168.0.12:4211");
    built.model.typeKey("rctx_secret_9f3a");
    await built.model.pair();
    return built;
  };

  it("is never allowed by the window on its own", async () => {
    const { shell, model } = await ask();
    expect(shell.pairs).toHaveLength(1);
    expect(shell.pairs[0]).not.toHaveProperty("allowInsecure");
    expect(model.result.value?.check.code).toBe("INSECURE_ADDRESS");
    // A second try by the main button asks again: it is not a yes either.
    shell.answers = [refused("INSECURE_ADDRESS")];
    await model.pair();
    expect(shell.pairs[1]).not.toHaveProperty("allowInsecure");
  });

  it("goes through only on 'Parear assim mesmo', for the address that was asked about", async () => {
    const { shell, model } = await ask();
    await model.pairAnyway();
    expect(shell.pairs[1]).toEqual({
      serverUrl: "http://192.168.0.12:4211",
      key: "rctx_secret_9f3a",
      allowInsecure: true,
    });
    expect(model.paired.value).toBe(true);
    expect(model.key.value).toBe("");
  });

  it("withdraws the question when the address changes", async () => {
    const { shell, model } = await ask();
    model.typeAddress("http://192.168.0.99:4211");
    expect(model.result.value).toBeNull();
    await model.pairAnyway();
    expect(shell.pairs).toHaveLength(1);
  });

  it("has no yes to give when nothing was asked", async () => {
    const { shell, model } = await open();
    model.typeAddress("http://192.168.0.12:4211");
    model.typeKey("rctx_secret");
    await model.pairAnyway();
    expect(shell.pairs).toHaveLength(0);
  });

  it("'Usar https' rewrites the address and tests again, without the yes", async () => {
    const { shell, model } = await ask();
    await model.useHttps();
    expect(model.address.value).toBe("https://192.168.0.12:4211");
    expect(shell.pairs[1]).toEqual({ serverUrl: "https://192.168.0.12:4211", key: "rctx_secret_9f3a" });
  });
});

describe("a stored pairing", () => {
  it("is tested as it is: no address and no key leave the window", async () => {
    const { shell, model } = await open(paired);
    await model.test();
    expect(shell.checks).toEqual([undefined]);
    expect(shell.pairs).toHaveLength(0);
    expect(model.result.value).toMatchObject({ by: "test", check: { code: "OK" } });
  });

  it("takes a new key for the same address", async () => {
    const { shell, model } = await open(paired);
    model.startChange();
    expect(model.view.value).toBe("change");
    model.typeKey("rctx_new_0001");
    await model.pair();
    expect(shell.pairs).toEqual([{ serverUrl: "https://ravi.exemplo.com.br", key: "rctx_new_0001" }]);
    expect(model.view.value).toBe("stored");
    expect(model.key.value).toBe("");
  });

  it("asks for the new key when the change is submitted without one", async () => {
    const { shell, model } = await open((fake) => {
      paired(fake);
      fake.answers = [refused("NO_KEY")];
    });
    model.startChange();
    expect(model.testsStored.value).toBe(false);
    await model.submit();
    expect(shell.checks).toHaveLength(0);
    expect(model.result.value).toMatchObject({ by: "pair", check: { code: "NO_KEY" } });
    expect(model.view.value).toBe("change");
  });

  it("stays as it was when the change is called off", async () => {
    const { shell, model } = await open(paired);
    model.startChange();
    model.typeKey("rctx_half_typed");
    model.cancelChange();
    expect(model.view.value).toBe("stored");
    expect(model.key.value).toBe("");
    expect(shell.pairs).toHaveLength(0);
  });

  it("is forgotten only after the second yes", async () => {
    const { shell, model } = await open(paired);
    model.askForget();
    expect(shell.forgotten).toBe(0);
    expect(model.forgetAsked.value).toBe(true);
    model.cancelForget();
    expect(model.forgetAsked.value).toBe(false);
    expect(shell.forgotten).toBe(0);

    model.askForget();
    await model.forget();
    expect(shell.forgotten).toBe(1);
    expect(model.paired.value).toBe(false);
    expect(model.view.value).toBe("form");
    expect(model.forgetAsked.value).toBe(false);
    expect(model.result.value).toBeNull();
  });

  it("is not asked about with a promise the shell may be unable to keep", () => {
    // The shell asks the server to end what is open and lets the key go whether or not it answered
    // (tests/main/open-calls.test.ts): a call may be left open there, and the question says so.
    for (const body of [ptSettings["forget.body"], enSettings["forget.body"]]) {
      expect(body).not.toMatch(/encerrada agora|ends now/);
      expect(body).toMatch(/pode continuar aberta|may stay open/);
      // Nor does it speak of a call as if there were one: usually there is none.
      expect(body).not.toMatch(/a chamada aberta|the open call/);
      // The call also stays when the server answers and refuses (a key that ran out, an end it fails).
      expect(body).toMatch(/não responder ou recusar|does not answer or refuses/);
    }
  });

  it("shows what is stored, not the form, when the person comes back to this part", async () => {
    const { model } = await open();
    model.typeKey("rctx_secret_9f3a");
    await model.pair();
    expect(model.view.value).toBe("form");
    model.showTab("audio");
    model.showTab("pairing");
    expect(model.view.value).toBe("stored");
    expect(model.result.value).toBeNull();
  });
});

describe("audio", () => {
  it("saves a chosen device by id and name, and the system default as nothing", async () => {
    const { shell, model } = await open(paired);
    await model.chooseMic("mic-airpods");
    await model.chooseOutput("out-speakers");
    await model.chooseMic("");
    // The "default" entry is the system's own choice, not a device to pin.
    await model.chooseOutput("default");
    expect(shell.saved).toEqual([
      { micId: "mic-airpods", micLabel: "AirPods Pro" },
      { outputId: "out-speakers", outputLabel: "MacBook Pro Speakers" },
      { micId: "", micLabel: "" },
      { outputId: "", outputLabel: "" },
    ]);
  });
});

describe("general", () => {
  it("says another app has the mute shortcut only while there is a call to mute", async () => {
    const { shell, model } = await open(paired);
    // No call: the shortcut is not held by anyone, and that is not a fault.
    expect(model.muteTaken.value).toBe(false);
    shell.callLive = true;
    shell.publish();
    expect(model.muteTaken.value).toBe(true);
    shell.muteHotkeyActive = true;
    shell.publish();
    expect(model.muteTaken.value).toBe(false);
    // Turned off by the person: nothing was refused.
    shell.muteHotkeyActive = false;
    await model.setMuteHotkey("");
    expect(model.muteTaken.value).toBe(false);
  });

  it("saves shortcuts, and an empty one turns the mute shortcut off", async () => {
    const { shell, model } = await open(paired);
    await model.setHotkey("Control+Alt+Space");
    await model.setMuteHotkey("");
    expect(shell.saved).toEqual([{ hotkey: "Control+Alt+Space" }, { muteHotkey: "" }]);
    expect(model.state.value?.settings.muteHotkey).toBe("");
  });

  it("says so when the system refused to open the app at login", async () => {
    const { shell, model } = await open((fake) => {
      paired(fake);
      fake.refusesLogin = true;
    });
    await model.setLaunchAtLogin(true);
    expect(model.state.value?.settings.launchAtLogin).toBe(false);
    expect(model.loginRefused.value).toBe(true);

    // Allowed in System Settings and ticked again: the state says yes and the complaint goes.
    shell.refusesLogin = false;
    await model.setLaunchAtLogin(true);
    expect(model.state.value?.settings.launchAtLogin).toBe(true);
    expect(model.loginRefused.value).toBe(false);
  });

  it("does not complain when the person turns it off", async () => {
    const { model } = await open((fake) => {
      paired(fake);
      fake.refusesLogin = true;
    });
    await model.setLaunchAtLogin(true);
    await model.setLaunchAtLogin(false);
    expect(model.loginRefused.value).toBe(false);
  });
});
