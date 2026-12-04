import { resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";

/**
 * Where things are, on the panel the demo draws: the same components and the same reducer as the
 * app, fed by a scripted call. What a person is about to press must be on screen and must not move.
 */

type Anchor = "top" | "bottom";
type Box = { x: number; y: number; width: number; height: number };

let server: ViteDevServer;
let origin = "";

test.beforeAll(async () => {
  server = await createServer({
    configFile: resolve("vite.web.config.ts"),
    logLevel: "error",
    server: { port: 0 },
  });
  await server.listen();
  const address = server.httpServer?.address();
  origin = `http://localhost:${typeof address === "object" && address ? address.port : 5199}`;
});

test.afterAll(async () => {
  await server?.close();
});

test.use({ viewport: { width: 1440, height: 900 } });

async function show(page: Page, scene: string, anchor: Anchor, frozen = true): Promise<void> {
  await page.goto("about:blank");
  await page.goto(
    `${origin}/index.html?theme=dark&lang=pt-BR&anchor=${anchor}&freeze=${frozen ? 1 : 0}#scene=${scene}`,
  );
  await page.waitForSelector("[data-panel]");
  await page.waitForFunction(() => (window as unknown as { __sceneReady: boolean }).__sceneReady === true);
}

/** Something the scene's call does next, as the reducer would hear it. */
function act(page: Page, action: Record<string, unknown>): Promise<void> {
  return page.evaluate((action) => {
    const app = (window as unknown as { __raviApp: { controller: { dispatch(action: unknown): void } } }).__raviApp;
    app.controller.dispatch(action);
  }, action);
}

/** One more request for permission, due in `seconds`. */
function ask(page: Page, id: string, text: string, seconds = 300): Promise<void> {
  return page.evaluate(
    ({ id, text, seconds }) => {
      const call = (
        window as unknown as {
          __raviApp: { controller: { now(): number; emit(type: string, data: Record<string, unknown>): void } };
        }
      ).__raviApp.controller;
      call.emit("turn.approval_requested", {
        approvalId: id,
        version: 1,
        digest: `sha256:${id}`,
        text,
        type: "permission",
        expiresAt: call.now() + seconds * 1000,
      });
    },
    { id, text, seconds },
  );
}

async function boxOf(page: Page, selector: string): Promise<Box> {
  const box = await page.locator(selector).first().boundingBox();
  if (!box) throw new Error(`${selector} is not on screen`);
  return box;
}

function expectInside(inner: Box, outer: Box): void {
  expect(inner.y).toBeGreaterThanOrEqual(outer.y - 0.5);
  expect(inner.y + inner.height).toBeLessThanOrEqual(outer.y + outer.height + 0.5);
  expect(inner.x).toBeGreaterThanOrEqual(outer.x - 0.5);
  expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width + 0.5);
}

const APPROVE = '[data-approval] [data-action="approve"]';
const DENY = '[data-approval] [data-action="deny"]';
const CANCEL = '[data-lane="work"] [data-action="cancel"]';

for (const anchor of ["top", "bottom"] as const) {
  test(`one, two and three requests: the oldest can be answered and nothing is cut (anchor ${anchor})`, async ({
    page,
  }) => {
    await show(page, "working", anchor);
    const texts = [
      "Enviar mensagem no WhatsApp para Marina Duarte: 'Confirmado, quinta às 15h na sala 2. Levo o contrato revisado.'",
      "Apagar a pasta build do projeto agenda",
      "Publicar o site",
    ];
    let first: { approve: Box; deny: Box } | undefined;
    for (const [index, text] of texts.entries()) {
      await ask(page, `ap_${index + 1}`, text, 300 - index * 60);
      await expect(page.locator("[data-approval]")).toHaveCount(1);
      await expect(page.locator("[data-approval]")).toHaveAttribute("data-approval", "ap_1");
      if (index > 0) await expect(page.locator("[data-waiting]")).toHaveAttribute("data-count", String(index));
      const panel = await boxOf(page, "[data-panel]");
      expect(panel.height).toBeLessThanOrEqual(640);
      expect(panel.y).toBeGreaterThanOrEqual(0);
      expect(panel.y + panel.height).toBeLessThanOrEqual(900);
      const approve = await boxOf(page, APPROVE);
      const deny = await boxOf(page, DENY);
      expectInside(approve, panel);
      expectInside(deny, panel);
      expectInside(await boxOf(page, "[data-approval] pre"), panel);
      if (index > 0) expectInside(await boxOf(page, "[data-waiting]"), panel);
      // A request that arrives later does not push the buttons of the one being read.
      if (first) expect({ approve, deny }).toEqual(first);
      first ??= { approve, deny };
    }
  });

  test(`a long request shows whole lines, and its buttons stay inside the panel (anchor ${anchor})`, async ({
    page,
  }) => {
    await show(page, "stress-call", anchor);
    const panel = await boxOf(page, "[data-panel]");
    expect(panel.height).toBeLessThanOrEqual(640);
    expectInside(await boxOf(page, APPROVE), panel);
    expectInside(await boxOf(page, DENY), panel);
    // Text is below the cut: it cannot be approved before it was scrolled to its end.
    const approve = page.locator(APPROVE);
    await expect(approve).toBeDisabled();
    const text = page.locator("[data-approval] pre");
    const lines = await text.evaluate((pre) => pre.clientHeight / Number.parseFloat(getComputedStyle(pre).lineHeight));
    expect(lines).toBeGreaterThanOrEqual(2);
    expect(Math.abs(lines - Math.round(lines))).toBeLessThan(0.05);
    await text.evaluate((pre) => pre.scrollTo(0, pre.scrollHeight));
    await expect(approve).toBeEnabled();
  });

  test(`the work band and the answer buttons keep their place when the link flaps (anchor ${anchor})`, async ({
    page,
  }) => {
    for (const scene of ["working", "queued", "approval-armed"]) {
      await show(page, scene, anchor);
      const watched =
        scene === "approval-armed"
          ? [CANCEL, DENY, APPROVE, "[data-panel]"]
          : [CANCEL, '[data-lane="work"]', "[data-panel]"];
      const read = async () => Promise.all(watched.map((selector) => boxOf(page, selector)));
      const before = await read();
      await act(page, { type: "stream", up: false });
      await expect(page.locator("[data-panel]")).toHaveAttribute("data-stream", "false");
      expect(await read()).toEqual(before);
      await act(page, { type: "stream", up: true });
      await act(page, { type: "reconnecting" });
      await act(page, { type: "link", link: "lost" });
      await expect(page.locator("[data-panel]")).toHaveAttribute("data-phase", "reconnecting");
      expect(await read()).toEqual(before);
      await act(page, { type: "live" });
      await act(page, { type: "link", link: "connected" });
      await expect(page.locator("[data-panel]")).toHaveAttribute("data-phase", "live");
      expect(await read()).toEqual(before);
    }
  });
}

test("folded by hand, the header says that a request waits, and the panel opens for its last seconds", async ({
  page,
}) => {
  await show(page, "working", "top", false);
  await ask(page, "ap_1", "Publicar o site", 33);
  await expect(page.locator("[data-approval]")).toHaveCount(1);
  await page.locator('[data-action="fold"]').click();
  await expect(page.locator("[data-panel]")).toHaveAttribute("data-folded", "true");
  const state = page.locator('.head [data-field="link"]');
  await expect(state).toHaveAttribute("data-state", "waiting");
  await expect(state).toContainText("espera você");
  await expect(state).toContainText(/vence em 0:\d\d/);
  // Thirty seconds left: nobody should have to remember it is there.
  await expect(page.locator("[data-panel]")).toHaveAttribute("data-folded", "false", { timeout: 8000 });
  await expect(page.locator(APPROVE)).toBeVisible();
});

test("folded, the work clock stops when news of the work stops", async ({ page }) => {
  await show(page, "working", "top", false);
  await page.locator('[data-action="fold"]').click();
  const state = page.locator('.head [data-field="link"]');
  await expect(state).toHaveAttribute("data-state", "working");
  await act(page, { type: "stream", up: false });
  await expect(page.locator("[data-panel]")).toHaveAttribute("data-stream", "false");
  await page.waitForTimeout(300);
  const stopped = await state.textContent();
  await page.waitForTimeout(2300);
  expect(await state.textContent()).toBe(stopped);
});

test("a failure while folded opens the panel and is still there to read", async ({ page }) => {
  await show(page, "working", "top", false);
  await page.locator('[data-action="fold"]').click();
  await expect(page.locator("[data-panel]")).toHaveAttribute("data-folded", "true");
  const turn = await page.locator("[data-panel]").evaluate(() => {
    const app = (
      window as unknown as {
        __raviApp: {
          call: { value: { turns: Array<{ id: string; state: string }> } };
          controller: { emit(type: string, data: Record<string, unknown>): void };
        };
      }
    ).__raviApp;
    const running = app.call.value.turns.find((item) => item.state === "running");
    if (running) app.controller.emit("work.state", { turnId: running.id, state: "failed" });
    return running?.id;
  });
  expect(turn).toBeTruthy();
  await expect(page.locator("[data-panel]")).toHaveAttribute("data-folded", "false");
  await expect(page.locator('[data-gone="failed"]')).toBeVisible();
});

test("a request whose time ran out can no longer be approved from here, and says so", async ({ page }) => {
  await show(page, "working", "top", false);
  await ask(page, "ap_1", "Publicar o site", 3);
  const band = page.locator('[data-approval="ap_1"]');
  const approve = band.locator('[data-action="approve"]');
  await expect(approve).toBeEnabled();
  // No word from the server: the band's own countdown is all there is.
  await expect(band.locator('[data-field="expires"]')).toHaveText("prazo vencido", { timeout: 8000 });
  await expect(approve).toBeDisabled();
  await expect(band.locator('[data-field="help"]')).toHaveText("O prazo venceu: daqui não dá mais para aprovar.");
  await expect(band.locator('[data-action="deny"]')).toBeEnabled();
});

// ---------------------------------------------------------------------------
// A yes only counts for what the person could read
// ---------------------------------------------------------------------------

interface Stage {
  __raviApp: {
    approve(approvalId: string): Promise<boolean>;
    call: {
      value: {
        approvals: Array<{ id: string; status: string; version: number; expiresAt?: number }>;
        turns: Array<{ id: string; state: string }>;
      };
    };
    controller: {
      now(): number;
      emit(type: string, data: Record<string, unknown>): void;
      dispatch(action: unknown): void;
      levels(): unknown;
    };
  };
  __raviShell: { command(command: Record<string, unknown>): void; set(patch: Record<string, unknown>): void };
}

/** The server replaces what an open request says: same id, next version, other words. */
function change(page: Page, id: string, text: string): Promise<void> {
  return page.evaluate(
    ({ id, text }) => {
      const app = (window as unknown as Stage).__raviApp;
      const item = app.call.value.approvals.find((approval) => approval.id === id);
      app.controller.emit("turn.approval_requested", {
        approvalId: id,
        version: (item?.version ?? 1) + 1,
        digest: `sha256:${id}:changed`,
        text,
        type: "permission",
        expiresAt: app.controller.now() + 300_000,
      });
    },
    { id, text },
  );
}

/** Clicks the fold button and reads the band on the very next frame, before any wait could pass. */
function unfoldAndRead(page: Page): Promise<{ ready: string | null; disabled: boolean | null }> {
  return page.evaluate(async () => {
    document.querySelector<HTMLElement>('[data-action="fold"]')?.click();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const band = document.querySelector("[data-approval]");
    const approve = band?.querySelector<HTMLButtonElement>('[data-action="approve"]');
    return { ready: band?.getAttribute("data-ready") ?? null, disabled: approve?.disabled ?? null };
  });
}

test("a request that comes back on screen when the panel unfolds takes no yes at first", async ({ page }) => {
  await show(page, "working", "top", false);
  await ask(page, "ap_1", "Publicar o site");
  const band = page.locator('[data-approval="ap_1"]');
  await expect(band).toHaveAttribute("data-ready", "true");
  await page.locator('[data-action="fold"]').click();
  await expect(page.locator("[data-panel]")).toHaveAttribute("data-folded", "true");
  await expect(band).toHaveCount(0);
  // The request is far older than the wait a new one gets. It is still new under the pointer.
  await page.waitForTimeout(1300);
  expect(await unfoldAndRead(page)).toEqual({ ready: "false", disabled: true });
  await expect(band.locator('[data-field="help"]')).toHaveText("Leia o pedido.");
  await expect(band).toHaveAttribute("data-ready", "true", { timeout: 3000 });
  await expect(band.locator('[data-action="approve"]')).toBeEnabled();
});

test("a panel remembered as folded opens for a request that was already waiting when the call began", async ({
  page,
}) => {
  await show(page, "folded", "top", false);
  await expect(page.locator("[data-panel]")).toHaveAttribute("data-folded", "true");
  // The next call: the server's first word, while it is still connecting, lists a request already open.
  await page.evaluate(async () => {
    const call = (window as unknown as Stage).__raviApp.controller;
    const frame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const at = call.now();
    call.dispatch({ type: "reset" });
    await frame();
    call.dispatch({ type: "start", session: "main", at });
    await frame();
    call.dispatch({ type: "opened", callId: "call_demo", profileId: "default", lastSeq: 0, at });
    call.emit("call.snapshot", {
      call: { usage: { engineSeconds: 0, estimatedCostUsd: 0 } },
      openApprovals: [{ approvalId: "ap_1", version: 1, digest: "sha256:ap_1", text: "Publicar o site" }],
    });
    await frame();
    call.dispatch({ type: "live" });
    await frame();
  });
  await expect(page.locator("[data-panel]")).toHaveAttribute("data-phase", "live");
  // Folded on "espera você" there is no text and no Negar: the request has to be on screen.
  await expect(page.locator("[data-panel]")).toHaveAttribute("data-folded", "false");
  await expect(page.locator('[data-approval="ap_1"] pre')).toHaveText("Publicar o site");
  await expect(page.locator(DENY)).toBeVisible();
});

for (const anchor of ["top", "bottom"] as const) {
  test(`a request whose words were replaced is read again from the top (anchor ${anchor})`, async ({ page }) => {
    await show(page, "stress-call", anchor, false);
    const band = page.locator("[data-approval]");
    const id = (await band.getAttribute("data-approval")) ?? "";
    const version = Number(await band.getAttribute("data-version"));
    const text = band.locator("pre");
    const approve = band.locator('[data-action="approve"]');
    await text.evaluate((pre) => pre.scrollTo(0, pre.scrollHeight));
    await expect(approve).toBeEnabled();

    // Same length, so the old scroll position would still be "the end" of the new text.
    const lines = Array.from({ length: 40 }, (_, index) => `${index + 1}. Apagar a pasta projeto-${index + 1}`);
    await change(page, id, lines.join("\n"));
    await expect(band).toHaveAttribute("data-version", String(version + 1));
    await expect(band).toHaveAttribute("data-changed", "true");
    expect(await text.evaluate((pre) => pre.scrollTop)).toBe(0);
    await expect(text).toContainText("1. Apagar a pasta projeto-1");
    await expect(band.locator('[data-field="help"]')).toHaveText("O pedido mudou. Leia de novo antes de responder.");
    // The wait for a changed request passes, and the button is still off: its end was never on screen.
    await page.waitForTimeout(1300);
    await expect(approve).toBeDisabled();
    await expect(band).toHaveAttribute("data-ready", "false");
    expectInside(await boxOf(page, APPROVE), await boxOf(page, "[data-panel]"));
    await text.evaluate((pre) => pre.scrollTo(0, pre.scrollHeight));
    await expect(approve).toBeEnabled();
  });
}

test("a hold in progress is dropped when the words of the request are replaced under it", async ({ page }) => {
  await show(page, "working", "top", false);
  await ask(page, "ap_1", "Publicar o site");
  const band = page.locator('[data-approval="ap_1"]');
  await expect(band).toHaveAttribute("data-ready", "true");
  const approve = await boxOf(page, APPROVE);
  await page.mouse.move(approve.x + approve.width / 2, approve.y + approve.height / 2);
  await page.mouse.down();
  await expect(band).toHaveAttribute("data-holding", "true");
  await change(page, "ap_1", "Apagar o site");
  // Held well past the 700 ms a yes takes: it was a yes to the words that are gone.
  await page.waitForTimeout(1000);
  await page.mouse.up();
  await expect(band).toHaveAttribute("data-version", "2");
  await expect(band).toHaveAttribute("data-status", "open");
  await expect(band).toHaveAttribute("data-holding", "false");
  await expect(page.locator('[data-action="approve-confirm"]')).toHaveCount(0);
});

test("a hold whose band is replaced in its last moment asks the app for no yes", async ({ page }) => {
  await show(page, "working", "top", false);
  await ask(page, "ap_1", "Publicar o site");
  const band = page.locator('[data-approval="ap_1"]');
  await expect(band).toHaveAttribute("data-ready", "true");
  // Every yes the panel asks the app to send is counted, and the words are replaced 3 ms before the
  // 700 ms of the hold are up: a timer that outlived its band by one frame would still run.
  await page.evaluate(() => {
    const stage = window as unknown as Stage & { __yeses: number };
    const app = stage.__raviApp;
    const approve = app.approve.bind(app);
    stage.__yeses = 0;
    app.approve = (approvalId) => {
      stage.__yeses += 1;
      return approve(approvalId);
    };
    const replace = () =>
      app.controller.emit("turn.approval_requested", {
        approvalId: "ap_1",
        version: 2,
        digest: "sha256:ap_1:changed",
        text: "Apagar o site",
        type: "permission",
        expiresAt: app.controller.now() + 300_000,
      });
    // Before the button hears the press, so this timer is due before the hold's own.
    document.addEventListener("pointerdown", () => setTimeout(replace, 697), { capture: true, once: true });
  });
  const approve = await boxOf(page, APPROVE);
  await page.mouse.move(approve.x + approve.width / 2, approve.y + approve.height / 2);
  await page.mouse.down();
  await expect(band).toHaveAttribute("data-version", "2", { timeout: 3000 });
  await page.waitForTimeout(400);
  await page.mouse.up();
  await expect(band).toHaveAttribute("data-status", "open");
  await expect(band).toHaveAttribute("data-holding", "false");
  expect(await page.evaluate(() => (window as unknown as { __yeses: number }).__yeses)).toBe(0);
});

test("a request replaced while the panel was folded opens it and says that it changed", async ({ page }) => {
  await show(page, "working", "top", false);
  await ask(page, "ap_1", "Publicar o site");
  await expect(page.locator('[data-approval="ap_1"]')).toHaveAttribute("data-ready", "true");
  await page.locator('[data-action="fold"]').click();
  await expect(page.locator("[data-panel]")).toHaveAttribute("data-folded", "true");
  // Longer than the mark and its wait would last if they ran from when the event arrived.
  await page.waitForTimeout(400);
  await change(page, "ap_1", "Apagar o site e o banco de dados");
  await expect(page.locator("[data-panel]")).toHaveAttribute("data-folded", "false");
  const band = page.locator('[data-approval="ap_1"]');
  await expect(band).toHaveAttribute("data-changed", "true");
  await expect(band.locator("pre")).toHaveText("Apagar o site e o banco de dados");
  await expect(band.locator('[data-field="help"]')).toHaveText("O pedido mudou. Leia de novo antes de responder.");
  await expect(band).toHaveAttribute("data-ready", "true", { timeout: 3000 });
});

test("a hold that runs into the deadline is not sent, and the button goes off on the deadline itself", async ({
  page,
}) => {
  await show(page, "working", "top", false);
  await ask(page, "ap_1", "Publicar o site", 4);
  const band = page.locator('[data-approval="ap_1"]');
  await expect(band).toHaveAttribute("data-ready", "true");
  const approve = await boxOf(page, APPROVE);
  await page.mouse.move(approve.x + approve.width / 2, approve.y + approve.height / 2);
  // Pressed 350 ms before the deadline: the 700 ms of a yes would end after it.
  const left = await page.evaluate(() => {
    const app = (window as unknown as Stage).__raviApp;
    return (app.call.value.approvals[0]?.expiresAt ?? 0) - app.controller.now();
  });
  await page.waitForTimeout(Math.max(0, left - 350));
  await page.mouse.down();
  await expect(band).toHaveAttribute("data-holding", "true");
  // On the deadline itself, not at the next tick of the one-second clock: read once, 100 ms past it.
  const past = await page.evaluate(async () => {
    const app = (window as unknown as Stage).__raviApp;
    const due = app.call.value.approvals[0]?.expiresAt ?? 0;
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, due - app.controller.now()) + 100));
    const shown = document.querySelector('[data-approval="ap_1"]');
    return {
      ready: shown?.getAttribute("data-ready"),
      holding: shown?.getAttribute("data-holding"),
      expires: shown?.querySelector('[data-field="expires"]')?.textContent,
      off: shown?.querySelector<HTMLButtonElement>('[data-action="approve"]')?.disabled,
    };
  });
  expect(past).toEqual({ ready: "false", holding: "false", expires: "prazo vencido", off: true });
  await expect(band.locator('[data-field="expires"]')).toHaveText("prazo vencido", { timeout: 1000 });
  await expect(band).toHaveAttribute("data-holding", "false");
  await page.waitForTimeout(700);
  await page.mouse.up();
  // Nothing was sent: the request is as the server left it, and the band says why.
  await expect(band).toHaveAttribute("data-status", "open");
  await expect(band.locator('[data-action="approve"]')).toBeDisabled();
  await expect(band.locator('[data-field="help"]')).toHaveText("O prazo venceu: daqui não dá mais para aprovar.");
});

test("a request an agent passed on says which agent it comes from, and keeps its own last line", async ({ page }) => {
  await show(page, "working", "top", false);
  await ask(
    page,
    "ap_1",
    "📋 *Plano pendente* (de _dev_)\n\n1. Rodar a migração\n2. Reiniciar o worker\n\n_Reaja com 👍 pra aprovar._",
  );
  const band = page.locator('[data-approval="ap_1"]');
  await expect(band.locator('[data-field="from"]')).toHaveText("a pedido do agente dev");
  await expect(band.locator("pre")).toHaveText("1. Rodar a migração\n2. Reiniciar o worker");
  expectInside(await boxOf(page, '[data-approval="ap_1"] [data-field="from"]'), await boxOf(page, ".ask-head"));
  // The one behind it has no wrapper: all of it is the request, its italic last line too.
  await ask(page, "ap_2", "Enviar para o grupo:\n\n_Reaja com 👍 se puder vir na quinta_");
  await page.locator(DENY).click();
  const next = page.locator('[data-approval="ap_2"]');
  await expect(next.locator("pre")).toHaveText("Enviar para o grupo:\n\n_Reaja com 👍 se puder vir na quinta_");
  await expect(next.locator('[data-field="from"]')).toHaveCount(0);
});

// ---------------------------------------------------------------------------
// What the panel says it knows
// ---------------------------------------------------------------------------

test("with no news from the session and nothing known to be running, the panel says so instead of 'livre'", async ({
  page,
}) => {
  await show(page, "listening", "top", false);
  const column = page.locator('[data-field="session-state"]');
  await expect(column).toContainText("livre");
  await act(page, { type: "stream", up: false });
  await expect(page.locator("[data-panel]")).toHaveAttribute("data-stream", "false");
  await expect(column).toContainText("sem notícias");
  await expect(column).not.toContainText("livre");
  // Folded, the header's one slot is all there is to say it.
  await page.locator('[data-action="fold"]').click();
  const state = page.locator('.head [data-field="link"]');
  await expect(state).toHaveAttribute("data-state", "stale");
  await expect(state).toContainText("sem notícias");
  await act(page, { type: "stream", up: true });
  await expect(state).toHaveAttribute("data-state", "live");
});

test("the session's clocks keep running while only the voice link is being put back", async ({ page }) => {
  await show(page, "working", "top", false);
  await act(page, { type: "reconnecting" });
  await act(page, { type: "link", link: "lost" });
  await expect(page.locator("[data-panel]")).toHaveAttribute("data-phase", "reconnecting");
  await expect(page.locator("[data-panel]")).toHaveAttribute("data-stream", "true");
  const clock = page.locator('[data-field="session-state"]');
  const before = await clock.textContent();
  await page.waitForTimeout(2300);
  // News of the session still arrives: its work did not stop when the sound did.
  expect(await clock.textContent()).not.toBe(before);
  // The line the design asks for is there, and it dates the last news, not the drop of the sound.
  await expect(page.locator('[data-field="last-signal"]')).toBeVisible();
});

test("no countdown to a limit the server has not told", async ({ page }) => {
  await show(page, "listening", "top", false);
  await expect(page.locator('.head [data-field="left"]')).toContainText("resta");
  // A call whose profile could not be read: the same call, minus the limits.
  await page.evaluate(() => {
    const app = (window as unknown as Stage).__raviApp;
    const at = app.controller.now();
    app.controller.dispatch({ type: "reset" });
    app.controller.dispatch({ type: "start", session: "main", at: at - 5000 });
    app.controller.dispatch({ type: "opened", callId: "call_demo", profileId: "longo", lastSeq: 0, at: at - 4000 });
    app.controller.dispatch({ type: "live" });
  });
  await expect(page.locator("[data-panel]")).toHaveAttribute("data-phase", "live");
  await expect(page.locator('.head [data-field="clock"]')).toBeVisible();
  await expect(page.locator('.head [data-field="left"]')).toHaveCount(0);
  await expect(page.locator('.head [data-field="cost"]')).not.toHaveAttribute("title", /2,00/);
  await act(page, { type: "limits", limits: { maxCallMinutes: 10, maxCallCostUsd: 1, maxDailyCostUsd: 10 } });
  await expect(page.locator('.head [data-field="left"]')).toContainText(/resta 9:\d\d/);
});

test("the meters stop while the panel's window is hidden, and start again when it is back", async ({ page }) => {
  await show(page, "listening", "top", false);
  const reads = () =>
    page.evaluate(async () => {
      const stage = window as unknown as Stage & { __reads?: number };
      const call = stage.__raviApp.controller;
      if (stage.__reads === undefined) {
        stage.__reads = 0;
        const levels = call.levels.bind(call);
        call.levels = () => {
          stage.__reads = (stage.__reads ?? 0) + 1;
          return levels();
        };
      }
      const before = stage.__reads;
      await new Promise((resolve) => setTimeout(resolve, 600));
      return stage.__reads - before;
    });
  expect(await reads()).toBeGreaterThan(10);
  await page.evaluate(() => (window as unknown as Stage).__raviShell.command({ type: "hidden" }));
  await page.waitForTimeout(100);
  expect(await reads()).toBe(0);
  await page.evaluate(() => (window as unknown as Stage).__raviShell.command({ type: "shown", by: "tray" }));
  await page.waitForTimeout(100);
  expect(await reads()).toBeGreaterThan(10);
});

for (const anchor of ["top", "bottom"] as const) {
  test(`on a screen with less room than the panel's cap, the panel keeps within the room (anchor ${anchor})`, async ({
    page,
  }) => {
    await show(page, "stress-call", anchor);
    // What the shell says when its window cannot be taller than this where it sits.
    await page.evaluate(() => (window as unknown as Stage).__raviShell.set({ panelRoom: 480 }));
    await expect
      .poll(async () => (await boxOf(page, "[data-panel]")).height, { timeout: 3000 })
      .toBeLessThanOrEqual(480);
    const panel = await boxOf(page, "[data-panel]");
    expectInside(await boxOf(page, APPROVE), panel);
    expectInside(await boxOf(page, DENY), panel);
    expectInside(await boxOf(page, "[data-approval] pre"), panel);
    expectInside(await boxOf(page, '.head [data-field="session"]'), panel);
    expectInside(await boxOf(page, '[data-action="hangup"]'), panel);
    // The request still shows whole lines, and still has to be read to its end.
    const text = page.locator("[data-approval] pre");
    const lines = await text.evaluate((pre) => pre.clientHeight / Number.parseFloat(getComputedStyle(pre).lineHeight));
    expect(lines).toBeGreaterThanOrEqual(2);
    expect(Math.abs(lines - Math.round(lines))).toBeLessThan(0.05);
    await expect(page.locator(APPROVE)).toBeDisabled();
    // With the limit gone the panel has its own cap again.
    await page.evaluate(() => (window as unknown as Stage).__raviShell.set({ panelRoom: undefined }));
    expect(await page.locator("[data-panel]").evaluate((panel) => getComputedStyle(panel).maxHeight)).toBe("640px");
  });
}

// ---------------------------------------------------------------------------
// After the call
// ---------------------------------------------------------------------------

test("after a call that ended with a request open, the panel promises nothing a new call cannot do", async ({
  page,
}) => {
  await show(page, "ended-asking", "top");
  const note = page.locator('[data-field="asked-note"]');
  await expect(note).toHaveText(
    "Este pedido ficou sem resposta. Daqui não dá mais para responder: ele vence sozinho. Depois disso, ligue de novo e peça outra vez.",
  );
  await expect(page.locator("[data-panel]")).not.toContainText("aparece aqui");
});

test("an answer that was sent and never confirmed is not shown as a request nobody answered", async ({ page }) => {
  await show(page, "working", "top", false);
  await ask(page, "ap_1", "Publicar o site");
  await expect(page.locator('[data-approval="ap_1"]')).toBeVisible();
  await page.evaluate(() => {
    const app = (window as unknown as Stage).__raviApp;
    app.controller.dispatch({ type: "approval-sending", approvalId: "ap_1", choice: "approve" });
    app.controller.dispatch({
      type: "ended-locally",
      reason: "connection_lost",
      at: app.controller.now(),
      unconfirmed: true,
    });
  });
  await expect(page.locator("[data-panel]")).toHaveAttribute("data-phase", "ended");
  const line = page.locator('[data-field="end-line"]');
  await expect(line).toContainText("A sua resposta à sessão main foi enviada, mas a confirmação não chegou");
  await expect(line).not.toContainText("esperando a sua permissão");
  const asked = page.locator("[data-asked]");
  await expect(asked).toHaveAttribute("data-status", "sent");
  await expect(page.locator('[data-field="asked-note"]')).not.toContainText("ficou sem resposta");
});

test("what only waited in the call's queue is 'dropped' only when the server is known to have dropped it", async ({
  page,
}) => {
  // The link was lost and the server could not be told: nobody here knows what became of it.
  await show(page, "working", "top", false);
  await page.evaluate(() => {
    const app = (window as unknown as Stage).__raviApp;
    app.controller.dispatch({
      type: "ended-locally",
      reason: "connection_lost",
      at: app.controller.now(),
      unconfirmed: true,
    });
  });
  await expect(page.locator("[data-panel]")).toHaveAttribute("data-phase", "ended");
  await expect(page.locator("[data-unknown]")).toContainText("Daqui não dá para saber se chegou à sessão");
  await expect(page.locator("[data-dropped]")).toHaveCount(0);
  // The server heard the end after all: now it is a fact.
  await act(page, { type: "end-confirmed", callId: "call_demo" });
  await expect(page.locator("[data-dropped]")).toContainText("Não chegou à sessão e foi descartado");
  await expect(page.locator("[data-unknown]")).toHaveCount(0);
});
