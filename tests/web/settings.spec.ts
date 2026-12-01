import { resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";

/**
 * The settings window in a real browser, one scene of the web demo at a time. Each scene is the
 * real window in front of a scripted shell (`src/demo/settings-scenes.ts`).
 */

let server: ViteDevServer;
let origin = "";

test.beforeAll(async () => {
  server = await createServer({ configFile: resolve("vite.web.config.ts"), logLevel: "error", server: { port: 0 } });
  await server.listen();
  const address = server.httpServer?.address();
  origin = `http://localhost:${typeof address === "object" && address ? address.port : 0}`;
});

test.afterAll(async () => {
  await server?.close();
});

async function scene(page: Page, name: string, language = "pt-BR"): Promise<void> {
  await page.goto("about:blank");
  await page.goto(`${origin}/settings.html?theme=dark&lang=${language}&freeze=1#scene=${name}`);
  await page.waitForFunction(() => (window as { __sceneReady?: boolean }).__sceneReady === true);
}

const root = (page: Page) => page.locator("[data-panel]");

/** Where the keyboard is, by the hook of the element that has it. */
const focus = (page: Page) =>
  page.evaluate(() => {
    const active = document.activeElement;
    if (!active || active === document.body) return "nowhere";
    return active.getAttribute("data-action") ?? active.getAttribute("name") ?? active.tagName.toLowerCase();
  });

test("a key that opens fourteen sessions fits the window, with the next step in view", async ({ page }) => {
  await scene(page, "many-sessions");
  const seen = await page.evaluate(() => {
    const content = document.querySelector(".content")!;
    const frame = content.getBoundingClientRect();
    const edge = frame.right - Number.parseFloat(getComputedStyle(content).paddingRight);
    const names = [...document.querySelectorAll(".check-name")].map((name) => name.getBoundingClientRect());
    const open = document.querySelector('[data-action="open-panel"]')!.getBoundingClientRect();
    return {
      names: names.length,
      lines: new Set(names.map((name) => Math.round(name.top))).size,
      sideways: content.scrollWidth - content.clientWidth,
      past: Math.max(...names.map((name) => name.right)) - edge,
      before: frame.left - Math.min(...names.map((name) => name.left)),
      openBelow: open.bottom - frame.bottom,
      openAbove: frame.top - open.top,
    };
  });
  expect(seen.names).toBe(14);
  expect(seen.lines).toBeGreaterThan(2);
  // No name leaves the content column, on either side, and the page does not scroll sideways.
  expect(seen.sideways).toBeLessThanOrEqual(0);
  expect(seen.past).toBeLessThanOrEqual(0.5);
  expect(seen.before).toBeLessThanOrEqual(0);
  // The verdict and "Abrir o painel" were brought into view.
  expect(seen.openBelow).toBeLessThanOrEqual(0);
  expect(seen.openAbove).toBeLessThanOrEqual(0);
  await expect(page.locator('[data-action="open-panel"]')).toBeVisible();
});

test("the form that paired tests the stored key instead of asking for it again", async ({ page }) => {
  await scene(page, "checking-ok");
  const button = page.locator('[data-action="pair"]');
  await expect(button).toHaveText("Testar conexão");
  await expect(page.locator('input[name="key"]')).toHaveValue("");
  // Nothing under a title that says "paired" puts the pairing in doubt.
  await expect(page.locator(".steps .aside")).toHaveCount(0);

  await button.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator('[data-verdict="ok"]')).toBeVisible();
  await expect(root(page)).toHaveAttribute("data-check", "OK");
  await expect(root(page)).toHaveAttribute("data-paired", "true");
  await expect(page.locator('[data-verdict="stopped"]')).toHaveCount(0);
  await expect(page.locator('.check[data-step="key"]')).toHaveCount(1);
  expect(await focus(page)).toBe("pair");

  // A new key typed in the same form is a new pairing.
  await page.locator('input[name="key"]').fill("rctx_another_key_0001");
  await expect(button).toHaveText("Testar e parear");
});

test("after a pairing that stopped at the live voice, the same button tests again", async ({ page }) => {
  await scene(page, "live-not-ready");
  await expect(root(page)).toHaveAttribute("data-check", "LIVE_NOT_READY");
  await expect(page.locator('[data-action="pair"]')).toHaveText("Testar conexão");
  await expect(page.locator('[data-action="pair"]')).toHaveClass(/primary/);

  await scene(page, "live-not-ready-again");
  await expect(root(page)).toHaveAttribute("data-check", "OK");
  await expect(page.locator(".title")).toHaveText("Este Mac está pareado");
  await expect(page.locator('[data-verdict="stopped"]')).toHaveCount(0);
});

test("the live voice gets a tick only when the server said it is ready", async ({ page }) => {
  await scene(page, "checking-ok");
  await expect(page.locator('.check[data-step="live"]')).toHaveCount(1);
  await expect(page.locator('[data-verdict="ok"]')).toBeVisible();

  await scene(page, "live-unconfirmed");
  await expect(root(page)).toHaveAttribute("data-paired", "true");
  await expect(page.locator('.check[data-step="sessions"]')).toHaveCount(1);
  await expect(page.locator('.check[data-step="live"]')).toHaveCount(0);
  await expect(page.locator('[data-verdict="ok"]')).toHaveCount(0);
  await expect(page.locator('[data-verdict="unconfirmed"] .fix').first()).toContainText("ravi voice engines check");
  await expect(page.locator('[data-action="open-panel"]')).toBeVisible();
});

test("the notes of the search never contradict the test under them", async ({ page }) => {
  // Nothing was found, and nothing was tested yet: the hint stands.
  await scene(page, "unpaired");
  await expect(page.locator('[data-row="server"] .hint')).toHaveCount(1);

  // Found, then that address went quiet.
  await scene(page, "found-then-down");
  await expect(root(page)).toHaveAttribute("data-check", "SERVER_UNREACHABLE");
  await expect(page.locator("[data-found]")).toHaveCount(0);
  await expect(page.locator('[data-row="server"] .hint')).toHaveCount(0);

  // Not found, then a test reached a Ravi at that very address.
  await scene(page, "none-then-up");
  await expect(root(page)).toHaveAttribute("data-check", "OK");
  await expect(page.locator('[data-row="server"] .hint')).toHaveCount(0);
  await expect(page.locator("[data-found]")).toHaveCount(1);
});

test("a key this Mac could not store is not told as the server's words", async ({ page }) => {
  await scene(page, "not-saved");
  const verdict = page.locator('[data-verdict="stopped"]');
  await expect(verdict.locator(".say")).toHaveText("O Ravi aceitou a chave, mas este Mac não conseguiu guardá-la.");
  await expect(verdict.locator(".detail")).toHaveCount(0);
  await expect(root(page)).toHaveAttribute("data-paired", "false");
});

test("a missing key is asked for where the field is, in both languages", async ({ page }) => {
  for (const [language, field] of [
    ["pt-BR", "campo acima"],
    ["en", "field above"],
  ] as const) {
    await scene(page, "paired-change-no-key", language);
    const fix = page.locator('[data-verdict="stopped"] .fix');
    await expect(fix).toContainText(field);
    await expect(fix).not.toContainText(/\d/);
    // No step carries a number in this view.
    await expect(page.locator(".steps .row-number")).toHaveCount(0);
    expect(await focus(page)).toBe("key");
  }
});

test("the keyboard is never left nowhere in the pairing part", async ({ page }) => {
  await scene(page, "paired");
  await page.locator('[data-action="test"]').focus();
  await page.keyboard.press("Enter");
  await expect(root(page)).toHaveAttribute("data-check", "OK");
  expect(await focus(page)).toBe("test");

  // The question opens on the safe answer, and Esc gives it.
  await page.locator('[data-action="forget"]').focus();
  await page.keyboard.press("Enter");
  expect(await focus(page)).toBe("forget-cancel");
  await page.keyboard.press("Escape");
  await expect(page.locator('[role="alertdialog"]')).toHaveCount(0);
  await expect(root(page)).toHaveAttribute("data-paired", "true");
  expect(await focus(page)).toBe("forget");

  // Forgetting takes the buttons away: the keyboard goes to where the next key is typed.
  await page.keyboard.press("Enter");
  await page.keyboard.press("Shift+Tab");
  expect(await focus(page)).toBe("forget-confirm");
  await page.keyboard.press("Enter");
  await expect(root(page)).toHaveAttribute("data-paired", "false");
  await expect(page.locator('input[name="key"]')).toBeFocused();
});

test("recording a shortcut, or a key it refuses, moves nothing under it", async ({ page }) => {
  await scene(page, "general");
  const below = [
    '[data-shortcut="muteHotkey"] [data-action="record"]',
    '[data-action="clear-shortcut"]',
    'input[name="theme"]',
    'input[name="language"]',
    'input[name="launchAtLogin"]',
    '[data-action="quit"]',
  ];
  const tops = () =>
    page.evaluate(
      (selectors) => selectors.map((selector) => document.querySelector(selector)!.getBoundingClientRect().top),
      below,
    );
  const rest = await tops();

  const hotkey = page.locator('[data-shortcut="hotkey"]');
  await hotkey.locator('[data-action="record"]').click();
  await expect(hotkey).toHaveAttribute("data-recording", "true");
  await expect(page.locator(".shortcut-notes")).toContainText("Esc cancela");
  expect(await tops()).toEqual(rest);

  // Shift alone is not enough: the refusal takes the two lines that were already there.
  await page.keyboard.press("Shift+KeyM");
  await expect(page.locator(".shortcut-notes .refusal")).toBeVisible();
  expect(await tops()).toEqual(rest);

  await page.keyboard.press("Escape");
  await expect(hotkey).toHaveAttribute("data-recording", "false");
  await expect(page.locator(".shortcut-notes .refusal")).toHaveCount(0);
  expect(await tops()).toEqual(rest);
});

test("clearing the mute shortcut leaves the keyboard on its recorder", async ({ page }) => {
  await scene(page, "general");
  await page.locator('[data-action="clear-shortcut"]').focus();
  await page.keyboard.press("Enter");
  const mute = page.locator('[data-shortcut="muteHotkey"]');
  await expect(mute.locator("kbd")).toHaveCount(0);
  await expect(mute.locator('[data-action="record"]')).toBeFocused();
  // Focus alone starts nothing.
  await expect(mute).toHaveAttribute("data-recording", "false");
});

test("a mute shortcut another app holds is said during a call, and only then", async ({ page }) => {
  await scene(page, "general");
  await expect(page.locator('[data-warning="mute-taken"]')).toHaveCount(0);
  await expect(page.locator(".shortcut-notes")).toContainText("só existe enquanto há uma chamada aberta");

  await scene(page, "general-mute-taken");
  await expect(page.locator('[data-warning="mute-taken"]')).toHaveText("Outro app já usa esse atalho. Grave outro.");
});

test("a permission the system does not tell still comes with its action", async ({ page }) => {
  await scene(page, "audio-unknown");
  await expect(page.locator('[data-row="permission"] .say')).toHaveText(
    "Não deu para saber se o Ravi Live pode usar o microfone.",
  );
  await page.locator('[data-action="ask-mic"]').click();
  await expect(page.locator('[data-row="permission"]')).toHaveCount(0);
  await expect(page.locator('select[name="mic"]')).toBeVisible();
});
