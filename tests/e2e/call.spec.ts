import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { IPC } from "../../src/shared/shell.js";
import { launch, pair, type Rig } from "./harness.js";

let rig: Rig;

test.beforeEach(async () => {
  rig = await launch();
});

test.afterEach(async () => {
  await rig.close();
});

const root = (page: Page) => page.locator("[data-panel]");

async function pairedPanel(): Promise<Page> {
  const settings = await pair(rig);
  await expect(settings.locator("[data-panel]")).toHaveAttribute("data-check", "OK");
  const panel = await rig.panel();
  await expect(root(panel)).toHaveAttribute("data-sessions", "ready");
  return panel;
}

/** Who said each line of the voice lane, in order. */
function whoSpoke(panel: Page): Promise<Array<string | null>> {
  return panel
    .locator('[data-lane="voice"] li')
    .evaluateAll((lines) => lines.map((line) => line.getAttribute("data-who")));
}

async function liveCall(session = "main"): Promise<Page> {
  const panel = await pairedPanel();
  await panel.locator(`[data-session="${session}"]`).click();
  await expect(root(panel)).toHaveAttribute("data-phase", "live", { timeout: 20_000 });
  return panel;
}

test("pairs through the pairing window and keeps the key out of the windows and off the disk in clear", async () => {
  // Not paired yet: the app opens its pairing window, and the panel has nothing to list.
  const settings = await rig.settings();
  await expect(settings.locator("[data-panel]")).toHaveAttribute("data-paired", "false");

  // A wrong key is refused and not stored.
  await pair(rig, "rctx_wrong");
  await expect(settings.locator("[data-panel]")).toHaveAttribute("data-check", "KEY_INVALID");
  await expect(settings.locator("[data-panel]")).toHaveAttribute("data-paired", "false");
  // An expired key says so.
  await pair(rig, rig.gateway.expiredKey);
  await expect(settings.locator("[data-panel]")).toHaveAttribute("data-check", "KEY_EXPIRED");

  await pair(rig);
  await expect(settings.locator("[data-panel]")).toHaveAttribute("data-check", "OK");
  await expect(settings.locator("[data-panel]")).toHaveAttribute("data-paired", "true");
  await expect(settings.locator('input[name="key"]')).toHaveValue("");

  const panel = await rig.panel();
  await expect(root(panel)).toHaveAttribute("data-sessions", "ready");
  await expect(panel.locator('[data-session] [data-field="name"]')).toHaveText([
    "main",
    "luis-dm",
    "casa",
    "convit-omie",
  ]);

  // The server saw the real key; the windows only ever hold a placeholder.
  const listed = rig.gateway.requestsTo("/api/v1/voice/targets/list").at(-1);
  expect(listed?.authorization).toBe(`Bearer ${rig.gateway.key}`);
  for (const page of [panel, settings]) {
    const leaked = await page.evaluate(
      (key) => document.documentElement.innerHTML.includes(key) || JSON.stringify(localStorage).includes(key),
      rig.gateway.key,
    );
    expect(leaked).toBe(false);
  }
  const stored = readFileSync(join(rig.userData, "device-key.json"), "utf8");
  expect(stored).not.toContain(rig.gateway.key);
  expect(readFileSync(join(rig.userData, "settings.json"), "utf8")).not.toContain(rig.gateway.key);
});

test("opens a live call over real WebRTC, shows both lanes, and hangs up", async () => {
  const panel = await liveCall();

  // One complete offer reached the voice: audio, the events channel, candidates already gathered.
  const [offer] = await rig.peer.offers();
  expect(offer).toContain("m=audio");
  expect(offer).toContain("m=application");
  expect(offer).toMatch(/a=candidate:/);
  const started = rig.gateway.requestsTo("/api/v1/voice/calls/start").at(-1);
  expect(started?.body).toMatchObject({ session: "main", mode: "live" });
  await expect.poll(() => rig.peer.connectionStates()).toEqual(["connected"]);
  await expect(root(panel)).toHaveAttribute("data-link", "connected");
  await expect(root(panel)).toHaveAttribute("data-stream", "true");

  // The two levels are real: the far end's beeps arrive as Ravi's voice, and the app's
  // microphone arrives at the far end.
  await expect
    .poll(
      async () => {
        let peak = 0;
        for (let i = 0; i < 20; i++) {
          peak = Math.max(
            peak,
            await panel.evaluate(
              () =>
                (
                  window as unknown as { __raviApp: { controller: { levels(): { ravi: number } } } }
                ).__raviApp.controller.levels().ravi,
            ),
          );
          await panel.waitForTimeout(50);
        }
        return peak;
      },
      { timeout: 15_000 },
    )
    .toBeGreaterThan(0.2);
  expect(await rig.peer.hears()).toBeGreaterThan(0.01);

  // The stream fills the two lanes.
  const gateway = rig.gateway;
  gateway.emit("user.transcript", { text: "Ravi, o que eu tenho na quinta?", turnId: "t1" });
  gateway.emit("work.state", { turnId: "t1", state: "queued" });
  gateway.emit("turn.accepted", { turnId: "t1", sessionName: "main", text: "O que eu tenho na quinta?" });
  gateway.emit("agent.transcript", { text: "Deixa eu olhar tua agenda.", source: "live" });
  gateway.emit("work.state", { turnId: "t1", state: "running" });
  gateway.emit("work.tool", { turnId: "t1", phase: "started", name: "mcp__calendar__list_events" });
  await expect(panel.locator('[data-lane="voice"] li [data-field="text"]')).toHaveText([
    "Ravi, o que eu tenho na quinta?",
    "Deixa eu olhar tua agenda.",
  ]);
  expect(await whoSpoke(panel)).toEqual(["you", "ravi"]);
  await expect(panel.locator('[data-turn="t1"]')).toHaveAttribute("data-state", "running");
  await expect(panel.locator('[data-turn="t1"]')).toContainText("Consultando a agenda");

  // Cancel reaches the server with the turn's id.
  await panel.locator('[data-action="cancel"]').click();
  await expect
    .poll(() => gateway.requestsTo("/api/v1/voice/calls/cancel-turn").at(-1)?.body)
    .toMatchObject({ turn: "t1" });
  await expect(panel.locator('[data-turn="t1"]')).toHaveCount(0);

  // Hang up: the server is told, and everything is let go.
  await panel.locator('[data-action="hangup"]').click();
  await expect(root(panel)).toHaveAttribute("data-phase", "ended");
  await expect(root(panel)).toHaveAttribute("data-end-reason", "ended");
  await expect.poll(() => gateway.call.state).toBe("ended");
  await expect.poll(() => rig.peer.connectionStates(), { timeout: 20_000 }).not.toEqual(["connected"]);
});

test("approves with a hold, sending what the card showed", async () => {
  const panel = await liveCall();
  const gateway = rig.gateway;
  gateway.emit("work.state", { turnId: "t2", state: "running" });
  gateway.emit("turn.approval_requested", {
    approvalId: "ap_1",
    version: 2,
    digest: "sha256:abc",
    text: "📋 *Permissão solicitada*\n\nEnviar mensagem no WhatsApp para Marina Duarte: 'Confirmado, quinta às 15h na sala 2. Levo o contrato revisado.'\n\n_Reaja com 👍 ou ❤️ pra aprovar, ou responda pra rejeitar._",
    type: "permission",
    expiresAt: Date.now() + 300_000,
  });
  const card = panel.locator('[data-approval="ap_1"]');
  await expect(card.locator("pre")).toHaveText(
    "Enviar mensagem no WhatsApp para Marina Duarte: 'Confirmado, quinta às 15h na sala 2. Levo o contrato revisado.'",
  );
  // Approving is a hold, and only once the request had time to be read.
  await expect(card.locator('[data-action="approve"]')).toBeEnabled();
  await card.locator('[data-action="approve"]').click({ delay: 900 });
  await expect
    .poll(() => gateway.requestsTo("/api/v1/voice/calls/approve").at(-1)?.body)
    .toEqual({
      call: gateway.call.id,
      approval: "ap_1",
      execute: true,
      version: "2",
      digest: "sha256:abc",
    });
  await expect(card).toHaveCount(0);

  // A second request is denied.
  gateway.emit("turn.approval_requested", { approvalId: "ap_2", version: 1, digest: "d2", text: "Rodar rm -rf build" });
  await panel.locator('[data-approval="ap_2"] [data-action="deny"]').click();
  await expect
    .poll(() => gateway.requestsTo("/api/v1/voice/calls/deny").at(-1)?.body)
    .toMatchObject({ approval: "ap_2" });
  await expect(panel.locator('[data-approval="ap_2"]')).toHaveCount(0);
});

test("a short click or a key does not approve; a hold does, and so does the confirm button", async () => {
  const panel = await liveCall();
  const gateway = rig.gateway;
  const approvals = () => gateway.requestsTo("/api/v1/voice/calls/approve");
  gateway.emit("work.state", { turnId: "t3", state: "running" });
  gateway.emit("turn.approval_requested", {
    approvalId: "ap_3",
    version: 1,
    digest: "d3",
    text: "Apagar a pasta build",
  });
  const card = panel.locator('[data-approval="ap_3"]');
  const approve = card.locator('[data-action="approve"]');
  await expect(approve).toBeEnabled();

  // A short click is not a yes: it offers a second, separate button instead.
  await approve.click();
  await expect(card.locator('[data-action="approve-confirm"]')).toBeVisible();
  // Letting go before the hold is over is not one either.
  await approve.click({ delay: 300 });
  // Nor is a key, on either button.
  await approve.focus();
  await panel.keyboard.press("Enter");
  await panel.keyboard.press("Space");
  await card.locator('[data-action="approve-confirm"]').focus();
  await panel.keyboard.press("Enter");
  await panel.keyboard.press("Space");
  await panel.waitForTimeout(800);
  expect(approvals()).toHaveLength(0);
  await expect(card).toHaveAttribute("data-status", "open");

  // Holding the button is.
  await approve.click({ delay: 900 });
  await expect.poll(() => approvals().at(-1)?.body).toMatchObject({ approval: "ap_3", version: "1", digest: "d3" });
  await expect(card).toHaveCount(0);

  // For whoever cannot hold: a short click, then the confirm button.
  gateway.emit("turn.approval_requested", { approvalId: "ap_4", version: 1, digest: "d4", text: "Publicar o site" });
  const next = panel.locator('[data-approval="ap_4"]');
  await expect(next.locator('[data-action="approve"]')).toBeEnabled();
  await next.locator('[data-action="approve"]').click();
  expect(approvals()).toHaveLength(1);
  await next.locator('[data-action="approve-confirm"]').click();
  await expect.poll(() => approvals().at(-1)?.body).toMatchObject({ approval: "ap_4" });
  await expect(next).toHaveCount(0);
});

test("a request that changes under a hold is not approved until it was read again", async () => {
  const panel = await liveCall();
  const gateway = rig.gateway;
  const approvals = () => gateway.requestsTo("/api/v1/voice/calls/approve");
  const request = (version: number, who: string) =>
    gateway.emit("turn.approval_requested", {
      approvalId: "ap_5",
      version,
      digest: `d5-${version}`,
      text: `Enviar mensagem no WhatsApp para ${who}: 'Confirmado.'`,
    });
  gateway.emit("work.state", { turnId: "t5", state: "running" });
  request(1, "Marina Duarte");
  const card = panel.locator('[data-approval="ap_5"]');
  const approve = card.locator('[data-action="approve"]');
  await expect(approve).toBeEnabled();

  // The hold begins on one text; the server replaces it before the hold is over.
  const box = (await approve.boundingBox())!;
  await panel.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await panel.mouse.down();
  await panel.waitForTimeout(300);
  request(2, "Marcos Duarte");
  await expect(card.locator("pre")).toContainText("Marcos Duarte");
  await panel.waitForTimeout(1200);
  await panel.mouse.up();
  await panel.waitForTimeout(300);
  expect(approvals()).toHaveLength(0);
  await expect(card).toHaveAttribute("data-status", "open");

  // Read again, the new text can be approved, and it is the new text that is sent.
  await expect(approve).toBeEnabled();
  await approve.click({ delay: 900 });
  await expect.poll(() => approvals().at(-1)?.body).toMatchObject({ approval: "ap_5", version: "2", digest: "d5-2" });
  expect(approvals()).toHaveLength(1);
});

test("two quick clicks on Cancel cancel one piece of work, not the next one too", async () => {
  const panel = await liveCall();
  const gateway = rig.gateway;
  const cancelled = () => gateway.requestsTo("/api/v1/voice/calls/cancel-turn").map((request) => request.body.turn);
  gateway.emit("work.state", { turnId: "t1", state: "running" });
  gateway.emit("work.state", { turnId: "t2", state: "queued" });
  const cancel = panel.locator('[data-action="cancel"]');
  await expect(panel.locator('[data-turn="t1"]')).toHaveAttribute("data-state", "running");
  await expect(cancel).toBeEnabled();

  const box = (await cancel.boundingBox())!;
  const at = [box.x + box.width / 2, box.y + box.height / 2] as const;
  await panel.mouse.click(...at);
  // The next piece of work slides under the same button; the second click was not meant for it.
  await expect(panel.locator('[data-turn="t2"]')).toBeVisible();
  await panel.mouse.click(...at);
  await panel.waitForTimeout(900);
  expect(cancelled()).toEqual(["t1"]);
  expect(await cancel.boundingBox()).toEqual(box);

  // Meant, it still works.
  await cancel.click();
  await expect.poll(cancelled).toEqual(["t1", "t2"]);
});

test("muting stops what is sent, and the call stays open", async () => {
  const panel = await liveCall();
  await expect.poll(() => rig.peer.hears(), { timeout: 15_000 }).toBeGreaterThan(0.01);
  await panel.locator('[data-action="mute"]').click();
  await expect(root(panel)).toHaveAttribute("data-muted", "true");
  await expect.poll(() => rig.peer.hears(), { timeout: 15_000 }).toBeLessThan(0.001);
  await expect(root(panel)).toHaveAttribute("data-phase", "live");
  // The meter still hears the person, so the panel can say "you are muted".
  await expect
    .poll(async () => {
      let peak = 0;
      for (let i = 0; i < 20; i++) {
        peak = Math.max(
          peak,
          await panel.evaluate(
            () =>
              (
                window as unknown as { __raviApp: { controller: { levels(): { you: number } } } }
              ).__raviApp.controller.levels().you,
          ),
        );
        await panel.waitForTimeout(50);
      }
      return peak;
    })
    .toBeGreaterThan(0.2);
  await panel.locator('[data-action="mute"]').click();
  await expect.poll(() => rig.peer.hears(), { timeout: 15_000 }).toBeGreaterThan(0.01);
});

test("puts the voice back on the same call when the connection drops", async () => {
  const panel = await liveCall();
  await rig.peer.drop();
  // First "unstable" (it may come back by itself), then a fresh offer on the same call.
  await expect
    .poll(() => rig.gateway.requestsTo("/api/v1/voice/calls/connect").length, { timeout: 45_000 })
    .toBeGreaterThan(0);
  await expect(root(panel)).toHaveAttribute("data-phase", "live", { timeout: 20_000 });
  await expect(root(panel)).toHaveAttribute("data-link", "connected");
  expect(rig.gateway.requestsTo("/api/v1/voice/calls/connect").at(-1)?.body).toMatchObject({
    call: rig.gateway.call.id,
  });
  expect(rig.gateway.calls.size).toBe(1);
  await expect.poll(async () => (await rig.peer.connectionStates()).at(-1)).toBe("connected");
});

test("resumes the event stream after a drop without repeating what was shown", async () => {
  const panel = await liveCall();
  rig.gateway.emit("user.transcript", { text: "primeira" });
  await expect(panel.locator('[data-lane="voice"] li [data-field="text"]')).toHaveText(["primeira"]);
  rig.gateway.dropStreams();
  rig.gateway.emit("user.transcript", { text: "segunda" });
  await expect(panel.locator('[data-lane="voice"] li [data-field="text"]')).toHaveText(["primeira", "segunda"], {
    timeout: 15_000,
  });
  expect(await whoSpoke(panel)).toEqual(["you", "you"]);
  const streams = rig.gateway.requests.filter((request) => request.path.startsWith("/api/v1/_stream/voice/"));
  expect(streams.length).toBeGreaterThan(1);
  await expect(root(panel)).toHaveAttribute("data-phase", "live");
});

test("shows why when the server ends the call", async () => {
  const panel = await liveCall();
  rig.gateway.emit("error", { code: "VOICE_LIMIT_REACHED", limit: "call_minutes" });
  rig.gateway.endCall("limit");
  await expect(root(panel)).toHaveAttribute("data-phase", "ended");
  await expect(root(panel)).toHaveAttribute("data-end-reason", "limit");
  await panel.locator('[data-action="dismiss"]').click();
  await expect(root(panel)).toHaveAttribute("data-phase", "idle");
});

test("ends the call on the server when the page that held it is loaded again, then calls again", async () => {
  const panel = await liveCall("casa");
  const first = rig.gateway.call.id;
  // The window is reloaded mid-call. Nothing in the page can hang up any more: the shell does.
  await panel.reload();
  await expect.poll(() => rig.gateway.calls.get(first)?.state).toBe("ended");
  await expect(root(panel)).toHaveAttribute("data-sessions", "ready");
  await expect(root(panel)).toHaveAttribute("data-phase", "idle");
  await panel.locator('[data-session="casa"]').click();
  await expect(root(panel)).toHaveAttribute("data-phase", "live", { timeout: 20_000 });
  expect(rig.gateway.call.id).not.toBe(first);
  // The cleanup of the old call does not take the new one with it.
  await panel.waitForTimeout(1500);
  expect(rig.gateway.call.state).toBe("active");
  await expect(root(panel)).toHaveAttribute("data-phase", "live");
});

test("ends a call left open by an earlier run before it blocks the next one", async () => {
  const panel = await pairedPanel();
  // Opened by this device and never ended: the app was killed mid-call.
  const leftover = rig.gateway.openCall("casa");
  await panel.reload();
  await expect(root(panel)).toHaveAttribute("data-sessions", "ready");
  await expect.poll(() => rig.gateway.calls.get(leftover)?.state).toBe("ended");
});

test("a panel page loaded again is told that its window is up and how much room it has", async () => {
  const panel = await pairedPanel();
  type State = { panelVisible: boolean; panelRoom?: number };
  const told = () =>
    panel.evaluate(async () => {
      const shell = (window as unknown as { raviShell: { getState(): Promise<State> } }).raviShell;
      const state = await shell.getState();
      return {
        visible: state.panelVisible,
        room: state.panelRoom,
        style: document.documentElement.style.getPropertyValue("--panel-room"),
      };
    });
  // The window never grows past the end of the screen: from its top edge, 14 px in, to 4 px short of it.
  const area = await rig.app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea);
  const room = Math.min(640, area.height - 18);
  // Paired through the settings window, the panel has not been asked for yet.
  expect(await told()).toEqual({ visible: false, room, style: `${room}px` });
  await panel.evaluate(() =>
    (window as unknown as { raviShell: { showPanel(): Promise<void> } }).raviShell.showPanel(),
  );
  expect(await told()).toEqual({ visible: true, room, style: `${room}px` });
  // Loaded again with the window already up: no "shown" comes, so the state has to say it.
  await panel.reload();
  await expect(root(panel)).toHaveAttribute("data-sessions", "ready");
  expect(await told()).toEqual({ visible: true, room, style: `${room}px` });
  const bounds = await rig.app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find((item) => item.webContents.getURL().includes("/panel.html"));
    return window?.getBounds();
  });
  expect(bounds && bounds.y + bounds.height).toBeLessThanOrEqual(area.y + area.height - 4);
});

test("forgetting the key first ends what the server still holds open, whatever the panel believes", async () => {
  await pairedPanel();
  // Open on the server and over for the page: a hang-up the server never heard. The panel says
  // there is no call, and after this the only key that could end it is gone.
  const stray = rig.gateway.openCall("casa");
  const settings = await rig.settings();
  await settings.locator('[role="tab"][data-tab="audio"]').click();
  await settings.locator('[role="tab"][data-tab="pairing"]').click();
  await settings.locator('[data-action="forget"]').click();
  await settings.locator('[data-action="forget-confirm"]').click();
  await expect(settings.locator("[data-panel]")).toHaveAttribute("data-paired", "false");
  expect(rig.gateway.calls.get(stray)?.state).toBe("ended");
  // Ended with the key that was in use, sent by the shell.
  expect(rig.gateway.requestsTo("/api/v1/voice/calls/end").at(-1)?.authorization).toBe(`Bearer ${rig.gateway.key}`);
});

test("quitting during a call ends it on the server first, whichever way the app is quit", async () => {
  await liveCall();
  const call = rig.gateway.call.id;
  // Not the menu-bar item: the path Cmd+Q, the Dock and a logout take.
  const closed = rig.app.waitForEvent("close");
  await rig.app.evaluate(({ app }) => app.quit());
  await closed;
  expect(rig.gateway.calls.get(call)?.state).toBe("ended");
});

test("a page that refuses to go cannot keep the app from quitting", async () => {
  await liveCall();
  const call = rig.gateway.call.id;
  const settings = await rig.settings();
  // A page that answers "stay" when it is asked to close. A page is only heard on that after
  // someone has used it, hence the click.
  await settings.locator('[role="tab"][data-tab="audio"]').click();
  await settings.evaluate(() => {
    window.addEventListener("beforeunload", (event) => {
      event.preventDefault();
      event.returnValue = true;
    });
  });
  const closed = rig.app.waitForEvent("close", { timeout: 10_000 });
  await rig.app.evaluate(({ app }) => app.quit());
  await closed;
  expect(rig.gateway.calls.get(call)?.state).toBe("ended");
});

test("a report from the panel that arrives after the panel is gone is dropped", async () => {
  await liveCall();
  // What a quit during a call can do: the page was told to hang up and reports its call ended,
  // and the window is gone by the time that report is read. Unheard, it used to throw, and an
  // error thrown there puts a system alert in the way of the quit.
  const thrown = await rig.app.evaluate(({ BrowserWindow, ipcMain }, channel) => {
    const panel = BrowserWindow.getAllWindows().find((item) => item.webContents.getURL().includes("/panel.html"));
    if (!panel) return "no panel";
    const sender = panel.webContents;
    panel.destroy();
    try {
      ipcMain.emit(channel, { sender }, { phase: "idle", session: "", muted: false, approvals: 0, working: false });
      return "";
    } catch (error) {
      return String(error);
    }
  }, IPC.reportCall);
  expect(thrown).toBe("");
});

test("a crash of the page that held the call ends it on the server and brings the panel back", async () => {
  await liveCall();
  const call = rig.gateway.call.id;
  await rig.app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find((item) => item.webContents.getURL().includes("/panel.html"));
    window?.webContents.forcefullyCrashRenderer();
  });
  await expect.poll(() => rig.gateway.calls.get(call)?.state).toBe("ended");
  // The page is loaded again and can call. Asked through the shell: the test's own handle on the
  // page died with it.
  const inPanel = (script: string) =>
    rig.app.evaluate(async ({ BrowserWindow }, code) => {
      const window = BrowserWindow.getAllWindows().find((item) => item.webContents.getURL().includes("/panel.html"));
      if (!window || window.webContents.isCrashed()) return "crashed";
      return String(await window.webContents.executeJavaScript(code).catch(() => "not ready"));
    }, script);
  const attribute = (name: string) => `document.querySelector("[data-panel]")?.getAttribute("${name}") ?? ""`;
  await expect.poll(() => inPanel(attribute("data-sessions")), { timeout: 20_000 }).toBe("ready");
  expect(await inPanel(attribute("data-phase"))).toBe("idle");
  await inPanel(`document.querySelector('[data-session="main"]').click()`);
  await expect.poll(() => inPanel(attribute("data-phase")), { timeout: 20_000 }).toBe("live");
  expect(rig.gateway.call.id).not.toBe(call);
});

test("says the voice refused, without the provider's words", async () => {
  const panel = await pairedPanel();
  rig.gateway.failNextStart = {
    status: 502,
    code: "VOICE_FAILED",
    message: "live session create failed (401): SECRET VENDOR DETAIL",
  };
  await panel.locator('[data-session="main"]').click();
  await expect(root(panel)).toHaveAttribute("data-phase", "failed");
  await expect(root(panel)).toHaveAttribute("data-failure", "LIVE_REFUSED");
  expect(await panel.evaluate(() => document.body.textContent ?? "")).not.toContain("VENDOR");
});

test("the windows cannot reach anything but the voice commands", async () => {
  const panel = await pairedPanel();
  const statuses = await panel.evaluate(async () => {
    const post = (path: string) =>
      fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).then(
        (response) => response.status,
      );
    return {
      pair: await post("/api/v1/voice/devices/pair"),
      send: await post("/api/v1/sessions/send"),
      targets: await post("/api/v1/voice/targets/list"),
    };
  });
  expect(statuses).toEqual({ pair: 403, send: 403, targets: 200 });
  expect(
    rig.gateway.requests.some((request) => request.path.includes("devices") || request.path.includes("sessions/send")),
  ).toBe(false);
});
