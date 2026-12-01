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
