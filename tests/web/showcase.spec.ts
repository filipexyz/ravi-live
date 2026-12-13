import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { build, createServer, type ViteDevServer } from "vite";
import { GROUPS, PAGE, SCENE_LIST } from "../../src/demo/showcase-words.js";

/**
 * The page that shows the app, as it is published: built into its one file and served at an
 * address with no extension and no trailing slash. The app on its stage is the real panel and the
 * real settings window; these tests are about the page around them.
 */

let server: Server;
let origin = "";
let out = "";

test.beforeAll(async () => {
  out = mkdtempSync(join(tmpdir(), "ravi-live-showcase-"));
  process.env.DEMO_PAGE = "showcase";
  try {
    await build({ configFile: resolve("vite.web.config.ts"), logLevel: "error", build: { outDir: out } });
  } finally {
    delete process.env.DEMO_PAGE;
  }
  const html = readFileSync(join(out, "showcase.html"));
  server = createHttpServer((request, response) => {
    if (request.url?.split("?")[0] !== "/voz-mac") {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
});

test.afterAll(async () => {
  await new Promise((done) => server?.close(done));
  if (out) rmSync(out, { recursive: true, force: true });
});

const settled = (page: Page) =>
  page.waitForFunction(() => (window as { __sceneReady?: boolean }).__sceneReady === true);

/** The page with its clock stopped, so a scene reads the same every time. */
async function still(page: Page, scene = "", query = ""): Promise<void> {
  await page.goto("about:blank");
  await page.goto(`${origin}/voz-mac?theme=dark&freeze=1${query}${scene ? `#scene=${scene}` : ""}`);
  await settled(page);
}

/** The page as a person finds it: clocks running. */
async function live(page: Page, scene = ""): Promise<void> {
  await page.goto("about:blank");
  await page.goto(`${origin}/voz-mac${scene ? `#scene=${scene}` : ""}`);
  await settled(page);
}

async function choose(page: Page, scene: string): Promise<void> {
  await page.locator(`[data-scene="${scene}"]`).click();
  await settled(page);
}

const stage = (page: Page) => page.locator(".sc-stage");
const panel = (page: Page) => page.locator(".sc-slot [data-panel]");
const settings = (page: Page) => page.locator(".sc-settings-host [data-panel]");
const item = (page: Page) => page.locator(".sc-item");
const trayTitle = (page: Page) => page.locator('[data-field="tray-title"]');

const box = async (page: Page, selector: string) => {
  const found = await page.locator(selector).first().boundingBox();
  if (!found) throw new Error(`${selector} is not on the page`);
  return found;
};

/**
 * What each scene must put on the stage, in the app's own account of itself: a hook of the panel
 * or of the window, and where scenes differ only by their moment, the call's clock at that moment.
 */
const SHOWS: Record<string, { has: string; clock?: string; beside?: string }> = {
  // With the clock stopped the rehearsed call waits at its first screen.
  story: { has: '.sc-slot [data-panel][data-view="idle"][data-sessions-failure=""]' },
  picker: { has: '.sc-slot [data-panel][data-view="idle"][data-sessions-failure=""]' },
  "not-paired": { has: '.sc-slot [data-panel][data-sessions-failure="NOT_PAIRED"]' },
  connecting: { has: '.sc-slot [data-panel][data-view="starting"]' },
  listening: { has: '.sc-slot [data-field="session-state"]', clock: "0:14" },
  "user-speaking": { has: '.sc-slot [data-panel][data-view="call"]', clock: "0:21" },
  "ravi-speaking": { has: '.sc-slot [data-turn][data-state="running"]', clock: "0:27" },
  muted: { has: '.sc-slot [data-panel][data-muted="true"]', clock: "0:42" },
  working: { has: '.sc-slot [data-turn][data-state="running"]', clock: "1:03" },
  approval: { has: '.sc-slot [data-panel][data-asking="true"] [data-approval][data-status="open"]' },
  result: { has: ".sc-slot [data-result]", clock: "2:12" },
  reconnecting: { has: '.sc-slot [data-panel][data-phase="reconnecting"]' },
  "limit-warning": { has: '.sc-slot [data-warning="time"]' },
  folded: { has: '.sc-slot [data-panel][data-folded="true"]' },
  ended: { has: '.sc-slot [data-panel][data-view="ended"]' },
  "error-server": { has: '.sc-slot [data-panel][data-failure="SERVER_UNREACHABLE"]' },
  "error-mic": { has: '.sc-slot [data-panel][data-failure="MIC_DENIED"]' },
  unpaired: {
    has: '.sc-settings-host [data-panel][data-tab="pairing"][data-paired="false"]',
    beside: '.sc-slot [data-panel][data-sessions-failure="NOT_PAIRED"]',
  },
  "checking-ok": {
    has: '.sc-settings-host [data-panel][data-check="OK"][data-paired="true"]',
    beside: '.sc-slot [data-panel][data-view="idle"][data-sessions-failure=""]',
  },
  "key-expired": {
    has: '.sc-settings-host [data-panel][data-check="KEY_EXPIRED"]',
    beside: '.sc-slot [data-panel][data-sessions-failure="NOT_PAIRED"]',
  },
  paired: {
    has: '.sc-settings-host [data-panel][data-tab="pairing"][data-paired="true"]',
    beside: '.sc-slot [data-panel][data-view="idle"][data-sessions-failure=""]',
  },
  audio: { has: '.sc-settings-host [data-panel][data-tab="audio"]' },
  general: { has: '.sc-settings-host [data-panel][data-tab="general"]' },
};

test("it is one file: it loads without an error and asks the network for nothing else", async ({ page }) => {
  const asked: string[] = [];
  const problems: string[] = [];
  page.on("request", (request) => {
    // What the page carries inside itself is not asked of anyone.
    if (!/^(data|blob|about):/.test(request.url())) asked.push(request.url());
  });
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));

  await page.setViewportSize({ width: 1440, height: 900 });
  await live(page);
  await expect(page.locator("h1")).toHaveText("Ravi Live");
  // The panel's glass is there in the built file too: both spellings of the property survived the build.
  expect(
    await page.locator(".sc-slot .glass-tint").evaluate((glass) => getComputedStyle(glass).backdropFilter),
  ).toContain("blur(24px)");
  // Through a scene of each kind and down to the last picture, so everything the page shows was drawn.
  await choose(page, "approval");
  await choose(page, "general");
  await page.locator(".sc-dir img:visible").last().scrollIntoViewIfNeeded();
  await page.locator('[data-set="theme-light"]').first().click();
  await expect(page.locator(".sc-dir img:visible")).toHaveCount(4);
  for (const picture of await page.locator(".sc-dir img:visible").all()) {
    expect(await picture.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth)).toBe(520);
  }
  // Every face the page uses came from inside the file.
  const faces = await page.evaluate(async () => {
    await document.fonts.ready;
    return [...document.fonts].filter((face) => face.status === "loaded").map((face) => face.family.replace(/"/g, ""));
  });
  expect(new Set(faces)).toEqual(new Set(["Literata", "IBM Plex Sans", "IBM Plex Mono"]));

  expect(problems).toEqual([]);
  expect(asked).toEqual([`${origin}/voz-mac`]);
  // The scenes and the switches left the address alone.
  expect(page.url()).toBe(`${origin}/voz-mac`);
});

test("every scene button puts its scene on the stage, and nothing around the stage moves", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await still(page);
  const buttons = await page
    .locator("[data-scene]")
    .evaluateAll((all) => all.map((one) => one.getAttribute("data-scene")));
  expect(buttons).toEqual(SCENE_LIST.map((scene) => scene.name));
  expect(Object.keys(SHOWS).sort()).toEqual([...buttons].sort());

  // At this size the stage and everything that chooses a scene are on the first screen.
  const view = page.viewportSize()!;
  const strip = await box(page, ".sc-top");
  expect(strip.height).toBeLessThanOrEqual(64);
  const fold = Math.max(
    (await box(page, ".sc-stage")).y + (await box(page, ".sc-stage")).height,
    (await box(page, ".sc-rail")).y + (await box(page, ".sc-rail")).height,
    (await box(page, ".sc-caption")).y + (await box(page, ".sc-caption")).height,
  );
  expect(fold).toBeLessThanOrEqual(view.height);

  const rest = await page.evaluate(() => [
    document.querySelector(".sc-figure")!.getBoundingClientRect().height,
    document.documentElement.scrollHeight,
  ]);
  for (const scene of SCENE_LIST) {
    await choose(page, scene.name);
    const shows = SHOWS[scene.name]!;
    await expect(page.locator(shows.has).first(), scene.name).toBeVisible();
    if (shows.clock) await expect(page.locator('.sc-slot [data-field="clock"]'), scene.name).toHaveText(shows.clock);
    if (shows.beside) await expect(page.locator(shows.beside), scene.name).toBeVisible();
    // A scene of the panel leaves no settings window behind, and one of the window brings it.
    await expect(settings(page)).toHaveCount(scene.settings ? 1 : 0);
    await expect(page.locator('[data-scene][aria-current="true"]')).toHaveAttribute("data-scene", scene.name);
    await expect(page.locator('[data-field="note"]')).toHaveText(scene.note);
    const now = await page.evaluate(() => [
      document.querySelector(".sc-figure")!.getBoundingClientRect().height,
      document.documentElement.scrollHeight,
    ]);
    expect(now, scene.name).toEqual(rest);
  }
});

test("the scene asked for in the address is the one on the stage, with its look, language and edge", async ({
  page,
}) => {
  await page.goto(`${origin}/voz-mac?theme=light&lang=en&anchor=bottom&freeze=1#scene=muted`);
  await settled(page);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(panel(page)).toHaveAttribute("data-muted", "true");
  await expect(panel(page)).toHaveAttribute("data-anchor", "bottom");
  await expect(trayTitle(page)).toHaveText("muted 0:42");
  await expect(page.locator('[data-scene="muted"]')).toHaveAttribute("aria-current", "true");
  for (const hook of ["theme-light", "lang-en", "anchor-bottom"]) {
    await expect(page.locator(`[data-set="${hook}"]`).last()).toHaveAttribute("aria-pressed", "true");
  }
});

test("the three switches change the app in place, and the page keeps speaking Portuguese", async ({ page }) => {
  await still(page, "listening");
  await page.evaluate(() => {
    (window as { __kept?: boolean }).__kept = true;
  });
  const ink = () => panel(page).evaluate((element) => getComputedStyle(element).color);

  // The look: the page's own, and the app's with it.
  const darkInk = await ink();
  await page.locator('[data-set="theme-light"]').first().click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect.poll(ink).not.toBe(darkInk);
  await expect(page.locator('[data-set="theme-light"]').last()).toHaveAttribute("aria-pressed", "true");
  await page.locator('[data-set="theme-dark"]').last().click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect.poll(ink).toBe(darkInk);

  // The language: only the app's. The page around it is written for one reader.
  await expect(panel(page).locator('[data-action="hangup"]')).toHaveText("Encerrar");
  await page.locator('[data-set="lang-en"]').click();
  await expect(panel(page).locator('[data-action="hangup"]')).toHaveText("Hang up");
  await expect(page.locator(".sc-desk")).toHaveAttribute("lang", "en");
  await expect(page.locator(".sc")).toHaveAttribute("lang", "pt-BR");
  await expect(page.locator('[data-scene="listening"]')).toHaveText("Ouvindo");
  await expect(page.locator(".sc-caption .sc-label")).toHaveText(PAGE.notice);
  await page.locator('[data-set="lang-pt"]').click();
  await expect(panel(page).locator('[data-action="hangup"]')).toHaveText("Encerrar");

  // The edge: 14 px under the menu bar, or 14 px above the bottom, at the stage's scale.
  const scale = Number(await stage(page).getAttribute("data-scale"));
  const gap = async (edge: "top" | "bottom") => {
    const outer = await box(page, ".sc-stage");
    const inner = await box(page, ".sc-slot [data-panel]");
    return edge === "top" ? inner.y - outer.y : outer.y + outer.height - (inner.y + inner.height);
  };
  expect(await gap("top")).toBeCloseTo((28 + 14) * scale, 0);
  await page.locator('[data-set="anchor-bottom"]').click();
  await expect(panel(page)).toHaveAttribute("data-anchor", "bottom");
  await expect.poll(() => gap("bottom")).toBeCloseTo(14 * scale, 0);
  await page.locator('[data-set="anchor-top"]').click();
  await expect(panel(page)).toHaveAttribute("data-anchor", "top");
  await expect.poll(() => gap("top")).toBeCloseTo((28 + 14) * scale, 0);

  // The settings window follows the same switches.
  await choose(page, "general");
  await page.locator('[data-set="lang-en"]').click();
  await expect(settings(page).locator(".title")).toHaveText("General");
  await page.locator('[data-set="lang-pt"]').click();
  await expect(settings(page).locator(".title")).toHaveText("Geral");

  // None of it loaded the page again.
  expect(await page.evaluate(() => (window as { __kept?: boolean }).__kept)).toBe(true);
  expect(new URL(page.url()).hash).toBe("#scene=listening");
});

/** A glyph's drawing as the app ships it, in `resources/tray`. One with no file of its own yet wears the level. */
function shipped(glyph: string): string {
  const file = (name: string) => resolve(`resources/tray/${name}Template@2x.png`);
  return readFileSync(existsSync(file(glyph)) ? file(glyph) : file("call")).toString("base64");
}

test("the menu-bar item says what the app's own would say", async ({ page }) => {
  await still(page, "picker");
  const says = async (scene: string, glyph: string, title: string) => {
    await choose(page, scene);
    await expect(item(page), scene).toHaveAttribute("data-glyph", glyph);
    // The drawing is the app's own file, byte for byte: the page keeps no copy that could go stale.
    const worn = await item(page)
      .locator(".sc-glyph")
      .evaluate((drawing) => (drawing as HTMLElement).style.getPropertyValue("--glyph"));
    expect(worn, scene).toBe(`url("data:image/png;base64,${shipped(glyph)}")`);
    if (title) await expect(trayTitle(page), scene).toHaveText(title);
    else await expect(trayTitle(page), scene).toHaveCount(0);
  };
  // No call: the glyph alone.
  await says("picker", "idle", "");
  // No sound flows while the link is made or put back: the item says so, not the level.
  await says("connecting", "link", "conectando");
  await says("listening", "call", "0:14");
  await says("muted", "muted", "mudo 0:42");
  await says("reconnecting", "link", "reconectando");
  // A request waiting for a tap: the word and the time it has left, the same the panel counts.
  await says("approval", "attention", "aprovar 5:00");
  await expect(panel(page).locator('[data-field="expires"]')).toContainText("5:00");
  await says("ended", "idle", "");

  // In the app's other language, the app's other words.
  await choose(page, "muted");
  await page.locator('[data-set="lang-en"]').click();
  await expect(trayTitle(page)).toHaveText("muted 0:42");
});

test("the desk's clock reads a day before the one the call talks about", async ({ page }) => {
  await still(page, "approval");
  // A Tuesday afternoon: "na quinta" and "quinta às 15h" are still to come.
  await expect(page.locator(".sc-clock")).toHaveText("ter. 1 de dez. 14:19");
  await expect(panel(page).locator("[data-approval]")).toContainText("quinta às 15h");
});

test("the rehearsed call plays by itself and the menu-bar item follows it", async ({ page }) => {
  await live(page);
  await expect(page.locator('[data-scene="story"]')).toHaveAttribute("aria-current", "true");
  await expect(item(page)).toHaveAttribute("data-glyph", "idle");
  // The call is placed without a click, and the item tells each step of it. The word and the
  // drawing are read at one moment: connecting is over in a second or two.
  const connecting = await page.waitForFunction(
    () => {
      const bar = document.querySelector(".sc-item");
      const word = bar?.querySelector('[data-field="tray-title"]')?.textContent;
      return word === "conectando" ? bar?.getAttribute("data-glyph") : null;
    },
    null,
    { timeout: 8000 },
  );
  expect(await connecting.jsonValue()).toBe("link");
  await expect(trayTitle(page)).toHaveText(/^0:0\d$/, { timeout: 8000 });
  await expect(item(page)).toHaveAttribute("data-glyph", "call");
  await expect(panel(page)).toHaveAttribute("data-phase", "live");
  // The panel's own clock and the item's are one clock.
  const [inPanel, inBar] = await page.evaluate(() => [
    document.querySelector('.sc-slot [data-field="clock"]')?.textContent,
    document.querySelector('[data-field="tray-title"]')?.textContent,
  ]);
  expect(inBar).toBe(inPanel);
});

test("holding Aprovar approves; a short click does not", async ({ page }) => {
  await live(page, "approval");
  const card = panel(page).locator("[data-approval]");
  const approve = card.locator('[data-action="approve"]');
  await expect(trayTitle(page)).toHaveText(/^aprovar \d:\d\d$/);
  // A request can be approved only after it had time to be read.
  await expect(approve).toBeEnabled();

  await approve.click();
  await expect(card.locator('[data-action="approve-confirm"]')).toBeVisible();
  await expect(card).toHaveAttribute("data-status", "open");

  await approve.click({ delay: 900 });
  await expect(card).toHaveAttribute("data-status", "approved");
  // Nothing waits for a tap any more: the item goes back to the call's clock.
  await expect(trayTitle(page)).toHaveText(/^\d+:\d\d$/);
  await expect(item(page)).toHaveAttribute("data-glyph", "call");
});

test("the gear opens the real settings window beside the panel, and its button closes it", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await still(page, "picker");
  await expect(settings(page)).toHaveCount(0);
  await panel(page).locator('[data-action="settings"]').click();
  await expect(settings(page)).toHaveAttribute("data-tab", "pairing");
  await expect(settings(page)).toHaveAttribute("data-paired", "true");
  await expect(panel(page)).toBeVisible();
  // At its real size, whole, and not under the panel.
  const shown = await box(page, ".sc-settings-host");
  const beside = await box(page, ".sc-slot [data-panel]");
  expect([shown.width, shown.height]).toEqual([560, 660]);
  expect(shown.x + shown.width).toBeLessThanOrEqual(beside.x);

  await page.getByRole("button", { name: PAGE.closeSettings }).click();
  await expect(settings(page)).toHaveCount(0);
  await expect(page.locator('[data-scene="picker"]')).toHaveAttribute("aria-current", "true");
});

test("a key pressed on the page is the page's, and the arrows leaf through the scenes", async ({ page }) => {
  await still(page, "picker");
  const marked = () => panel(page).locator('[aria-selected="true"]').getAttribute("data-session");
  const before = await marked();
  expect(before).toBeTruthy();
  // The panel's list listens for the arrows and Return on the whole document. Not from out here.
  await page.locator('[data-set="lang-pt"]').focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  expect(await marked()).toBe(before);
  await expect(panel(page)).toHaveAttribute("data-view", "idle");
  await expect(page.locator('[data-scene="picker"]')).toHaveAttribute("aria-current", "true");

  // Return on a scene's button shows that scene, and nothing else.
  const scene = page.locator('[data-scene="listening"]');
  await scene.focus();
  await page.keyboard.press("Enter");
  await settled(page);
  await expect(scene).toHaveAttribute("aria-current", "true");
  await expect(panel(page)).toHaveAttribute("data-view", "call");

  // The arrows leaf through the scenes: the one after, the one before, and round the ends.
  await page.keyboard.press("ArrowRight");
  await settled(page);
  await expect(page.locator('[data-scene="user-speaking"]')).toBeFocused();
  await expect(page.locator('[data-scene="user-speaking"]')).toHaveAttribute("aria-current", "true");
  await expect(panel(page).locator('[data-field="clock"]')).toHaveText("0:21");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await settled(page);
  await expect(page.locator('[data-scene="connecting"]')).toHaveAttribute("aria-current", "true");
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowUp");
  await settled(page);
  await expect(page.locator('[data-scene="general"]')).toBeFocused();
  await expect(settings(page)).toHaveAttribute("data-tab", "general");
  // The window that came up did not take the keyboard from the list.
  await expect(page.locator('[data-scene="general"]')).toBeFocused();
});

const note = (name: string) => SCENE_LIST.find((scene) => scene.name === name)!.note;
const marked = (page: Page) => page.locator('[data-scene][aria-current="true"]');

test("a key pressed in the settings window stays in that window", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await still(page, "audio");
  // The arrows are the list's own, as in the app: they do not walk the panel's sessions beside it.
  const mic = settings(page).locator('select[name="mic"]');
  await mic.focus();
  await expect(mic).toHaveValue("");
  await page.keyboard.press("ArrowDown");
  await expect(mic).not.toHaveValue("");
  await expect(mic).toBeFocused();
  // Esc in the window is not the panel's "hide" either.
  await page.keyboard.press("Escape");
  await expect(page.locator(".sc-slot")).toHaveAttribute("data-hidden", "false");

  // Return in a field of the window answers the field. It places no call in the panel.
  await choose(page, "paired");
  await settings(page).locator('[data-action="change"]').click();
  const key = settings(page).locator('input[name="key"]');
  await key.fill("rctx_live_0000");
  await key.press("Enter");
  await expect(settings(page)).toHaveAttribute("data-check", /.+/);
  await expect(panel(page)).toHaveAttribute("data-view", "idle");
  await expect(trayTitle(page)).toHaveCount(0);
  await expect(marked(page)).toHaveAttribute("data-scene", "paired");
});

test("with no storage to keep it, the scene's fold still shows", async ({ page }) => {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new DOMException("denied", "SecurityError");
      },
    });
  });
  await still(page, "folded");
  await expect(panel(page)).toHaveAttribute("data-folded", "true");
  await choose(page, "working");
  await expect(panel(page)).toHaveAttribute("data-folded", "false");
  await choose(page, "folded");
  await expect(panel(page)).toHaveAttribute("data-folded", "true");
  expect(problems).toEqual([]);
});

test("a still scene left on the stage goes back to its moment", async ({ page }) => {
  await live(page, "connecting");
  const running = panel(page).locator(".step.is-running .when");
  await expect(running).toHaveText(/^0:0\d$/);
  await panel(page).evaluate((element) => {
    (element as { __first?: boolean }).__first = true;
  });
  // The moment lasts eight seconds: then the same scene goes up again, its clock back where it began.
  await expect
    .poll(() => panel(page).evaluate((element) => (element as { __first?: boolean }).__first === true), {
      timeout: 15_000,
    })
    .toBe(false);
  await settled(page);
  await expect(marked(page)).toHaveAttribute("data-scene", "connecting");
  await expect(panel(page)).toHaveAttribute("data-view", "starting");
  await expect(running).toHaveText(/^0:0[0-5]$/);
});

test("the item and the panel count a request down on one tick", async ({ page }) => {
  // Both are read together on every frame, from the first one the page draws.
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as { __counted?: string[] }).__counted = seen;
    const look = () => {
      const bar = document.querySelector('[data-field="tray-title"]')?.textContent ?? "";
      const inPanel = document.querySelector('.sc-slot [data-field="expires"]')?.textContent ?? "";
      if (bar.includes(":") && inPanel) seen.push(`${bar} | ${inPanel}`);
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  await live(page, "approval");
  await expect(trayTitle(page)).toHaveText(/^aprovar 4:5\d$/);
  const seen = await page.evaluate(() => (window as { __counted?: string[] }).__counted ?? []);
  expect(seen.length).toBeGreaterThan(30);
  // A request of five minutes starts at 5:00, and the two never read a second apart.
  expect(seen[0]).toMatch(/^aprovar 5:00 \| .*5:00/);
  const apart = seen.filter((both) => {
    const [bar, inPanel] = both.split(" | ");
    return !inPanel!.includes(/\d:\d\d/.exec(bar!)![0]);
  });
  expect(apart).toEqual([]);
});

test("what is saved in one window shows in the other", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await still(page, "audio");
  const inWindow = settings(page).locator('select[name="mic"]');
  const inPanel = panel(page).locator('[data-device="mic"]');
  await inWindow.selectOption({ label: "AirPods Pro" });
  await expect(inPanel).toContainText("AirPods Pro");
  // And the other way: a microphone chosen in the panel is the one the window shows.
  await inPanel.click();
  await panel(page)
    .locator('[data-menu="mic"] button', { hasText: /^MacBook Pro Microphone$/ })
    .click();
  await expect(inPanel).toContainText("MacBook Pro Microphone");
  await expect(inWindow.locator("option:checked")).toHaveText("MacBook Pro Microphone");
  await expect(marked(page)).toHaveAttribute("data-scene", "audio");

  // A shortcut recorded in the window is the one the panel's hint names.
  await choose(page, "general");
  await expect(panel(page).locator(".hints").first()).toContainText("⌥⇧Space");
  await settings(page).locator('[data-action="record"]').first().click();
  await page.keyboard.press("Control+Shift+K");
  await expect(panel(page).locator(".hints").first()).toContainText("⌃⇧K");
  // The keys went to the recorder alone.
  await expect(page.locator(".sc-slot")).toHaveAttribute("data-hidden", "false");
});

test("the window's own tabs move the mark and the line to the part on screen", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await still(page, "paired");
  await settings(page).evaluate((element) => {
    (element as { __kept?: boolean }).__kept = true;
  });
  for (const [tab, scene] of [
    ["audio", "audio"],
    ["general", "general"],
    ["pairing", "paired"],
  ] as const) {
    await settings(page).locator(`[role="tab"][data-tab="${tab}"]`).click();
    await expect(settings(page)).toHaveAttribute("data-tab", tab);
    await expect(marked(page)).toHaveAttribute("data-scene", scene);
    await expect(page.locator('[data-field="note"]')).toHaveText(note(scene));
  }
  // The window was not put up again: it is the one the person was in.
  expect(await settings(page).evaluate((element) => (element as { __kept?: boolean }).__kept)).toBe(true);
});

test("a hidden panel is told under the stage, with the way back", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await still(page, "picker");
  const slot = page.locator(".sc-slot");
  const tall = () => page.evaluate(() => document.querySelector(".sc-figure")!.getBoundingClientRect().height);
  const before = await tall();
  await expect(item(page)).toHaveAttribute("data-back", "false");

  await panel(page).locator('[data-action="hide"]').click();
  await expect(slot).toHaveAttribute("data-hidden", "true");
  await expect(page.locator('[data-field="hidden-note"]')).toContainText(PAGE.hidden);
  await expect(page.locator('[data-field="note"]')).toHaveCount(0);
  await expect(item(page)).toHaveAttribute("data-back", "true");
  // The keyboard was in the panel: it is now on the item that brings the panel back.
  await expect(item(page)).toBeFocused();
  expect(await tall()).toBe(before);

  await page.getByRole("button", { name: PAGE.showPanel }).click();
  await expect(slot).toHaveAttribute("data-hidden", "false");
  await expect(page.locator('[data-field="note"]')).toHaveText(note("picker"));
  await expect(item(page)).toHaveAttribute("data-back", "false");
  // The button is gone: the keyboard is on the item, which does the same.
  await expect(item(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(slot).toHaveAttribute("data-hidden", "true");
  await page.keyboard.press("Enter");
  await expect(slot).toHaveAttribute("data-hidden", "false");
});

test("closing the settings window gives the keyboard back to what opened it", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await still(page, "picker");
  const close = page.getByRole("button", { name: PAGE.closeSettings });
  // Opened from a scene's button.
  await page.locator('[data-scene="general"]').focus();
  await page.keyboard.press("Enter");
  await settled(page);
  await close.focus();
  await page.keyboard.press("Enter");
  await expect(settings(page)).toHaveCount(0);
  await expect(page.locator('[data-scene="general"]')).toBeFocused();
  // Opened from the panel's gear.
  const gear = panel(page).locator('[data-action="settings"]');
  await gear.click();
  await settled(page);
  await close.focus();
  await page.keyboard.press("Enter");
  await expect(settings(page)).toHaveCount(0);
  await expect(gear).toBeFocused();
});

test("after a click on a scene the arrows scroll the page, as anywhere else", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await still(page, "picker");
  await page.locator('[data-scene="listening"]').click();
  await settled(page);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await expect(marked(page)).toHaveAttribute("data-scene", "listening");
  // Reached with the keyboard, the same button takes the arrows again.
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(page.locator('[data-scene="listening"]')).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await settled(page);
  await expect(marked(page)).toHaveAttribute("data-scene", "user-speaking");
});

test("a window shorter than the stage draws the desktop smaller, and the first screen holds", async ({ page }) => {
  // The last is a 1280 x 800 screen with the browser's bars on: the smallest the desktop is drawn.
  for (const [width, height, least] of [
    [1440, 790, 0.78],
    [1470, 835, 0.78],
    [1280, 720, 0.78],
    [1280, 680, 0.74],
  ] as const) {
    await page.setViewportSize({ width, height });
    await still(page, "approval");
    const scale = Number(await stage(page).getAttribute("data-scale"));
    expect(scale, `${width}x${height}`).toBeLessThan(1);
    expect(scale, `${width}x${height}`).toBeGreaterThanOrEqual(least);
    for (const part of [".sc-stage", ".sc-caption", ".sc-rail"]) {
      const at = await box(page, part);
      expect(at.y + at.height, `${part} at ${width}x${height}`).toBeLessThanOrEqual(height);
    }
    // Drawn smaller, not laid out again, and still filling its column.
    expect(await panel(page).evaluate((element) => (element as HTMLElement).offsetWidth)).toBe(440);
    const outer = await box(page, ".sc-stage");
    const inner = await box(page, ".sc-desk");
    expect(inner.width).toBeCloseTo(outer.width, 0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  }
  // Given the room back, the desktop is at its own size again.
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(stage(page)).toHaveAttribute("data-scale", "1.000");
});

test("the windows drawn behind the app keep out of its way", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await still(page, "folded");
  const desk = await box(page, ".sc-stage");
  for (const one of [".sc-doc", ".sc-term"]) {
    const at = await box(page, one);
    expect(at.x, one).toBeGreaterThanOrEqual(desk.x);
    expect(at.x + at.width, one).toBeLessThanOrEqual(desk.x + desk.width);
    expect(at.y + at.height, one).toBeLessThanOrEqual(desk.y + desk.height);
  }
  // The request's lower edge falls between two lines of the terminal, not through one.
  await choose(page, "approval");
  const edge = (await box(page, ".sc-slot [data-panel]")).y + (await box(page, ".sc-slot [data-panel]")).height;
  const lines = await page.locator(".sc-term").evaluate((terminal) => {
    const range = document.createRange();
    const found: [number, number][] = [];
    const walker = document.createTreeWalker(terminal, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      range.selectNodeContents(node);
      for (const at of range.getClientRects()) if (at.width > 2) found.push([at.top, at.bottom]);
    }
    return found;
  });
  expect(lines.length).toBeGreaterThan(10);
  expect(lines.filter(([top, bottom]) => top + 1 < edge && edge < bottom - 1)).toEqual([]);

  // Beside the settings window there is no room for them: the desktop is cleared.
  await choose(page, "audio");
  await expect(page.locator(".sc-doc, .sc-term")).toHaveCount(0);
  await choose(page, "folded");
  await expect(page.locator(".sc-doc, .sc-term")).toHaveCount(2);
});

test("the fourth prototype's picture is cut to its own outline, and its large card matches the page", async ({
  page,
}) => {
  await still(page, "picker");
  const read = await page.locator('[data-direction="d4"] img').evaluateAll((all) =>
    Promise.all(
      all.map(async (one) => {
        const image = one as HTMLImageElement;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const paper = canvas.getContext("2d")!;
        paper.drawImage(image, 0, 0);
        const at = (x: number, y: number) => [...paper.getImageData(x, y, 1, 1).data];
        // A corner of the picture, the gap between its two small blocks, and the large card's margin.
        return { look: image.dataset.look, corner: at(0, 0), gap: at(150, 72), card: at(8, 250) };
      }),
    ),
  );
  expect(read.map((one) => one.look).sort()).toEqual(["dark", "light"]);
  for (const one of read) {
    expect(one.corner[3], one.look).toBe(0);
    // The gap is a few pixels wide: bringing the picture down to size leaves a breath of its edges in it.
    expect(one.gap[3], one.look).toBeLessThan(16);
    expect(one.card[3], one.look).toBe(255);
    const light = (one.card[0]! + one.card[1]! + one.card[2]!) / 3 > 128;
    expect(light, one.look).toBe(one.look === "light");
  }
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("nothing scrolls sideways and the stage fits, with the app drawn whole", async ({ page }) => {
    // No glide when the page brings the stage back: what is measured must stand still.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await still(page, "approval");
    const sideways = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(await sideways()).toBeLessThanOrEqual(0);

    // A 16 px gutter on both sides, and the panel whole inside the stage, scaled, not reflowed.
    const outer = await box(page, ".sc-stage");
    expect(outer.x).toBe(16);
    expect(outer.x + outer.width).toBe(390 - 16);
    const scale = Number(await stage(page).getAttribute("data-scale"));
    expect(scale).toBeGreaterThan(0.75);
    expect(scale).toBeLessThan(1);
    const inner = await box(page, ".sc-slot [data-panel]");
    expect(inner.width).toBeCloseTo(440 * scale, 0);
    expect(inner.x).toBeGreaterThanOrEqual(outer.x);
    expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width + 0.5);
    expect(inner.y + inner.height).toBeLessThanOrEqual(outer.y + outer.height + 0.5);
    expect(await panel(page).evaluate((element) => (element as HTMLElement).offsetWidth)).toBe(440);

    // Everything of the page there is to tap is at least 40 px tall.
    const heights = await page
      .locator(".sc-chip, .sc-seg-item, .sc-step-btn")
      .evaluateAll((all) => all.map((one) => one.getBoundingClientRect().height));
    expect(heights.length).toBeGreaterThan(SCENE_LIST.length);
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(40);

    // The settings window takes the stage alone, whole, and the stage keeps its size.
    await page.locator('[data-step="next"]').click();
    await settled(page);
    await expect(page.locator(".sc-step-name b")).toHaveText("Resultado");
    // Chosen from the list, a screen below the stage: the stage comes back into view.
    await choose(page, "paired");
    await expect(stage(page)).toBeInViewport({ ratio: 0.99 });
    expect(await sideways()).toBeLessThanOrEqual(0);
    await expect(stage(page)).toHaveAttribute("data-alone", "true");
    const now = await box(page, ".sc-stage");
    expect([now.x, now.width, now.height]).toEqual([outer.x, outer.width, outer.height]);
    const shown = await box(page, ".sc-settings-host");
    expect(shown.x).toBeGreaterThanOrEqual(now.x);
    expect(shown.x + shown.width).toBeLessThanOrEqual(now.x + now.width + 0.5);
    expect(shown.y + shown.height).toBeLessThanOrEqual(now.y + now.height + 0.5);
    expect(await settings(page).evaluate((element) => (element as HTMLElement).offsetWidth)).toBe(560);
    // Its close button gives a finger room, and gives the stage back to the panel.
    const close = await box(page, ".sc-close");
    expect(Math.min(close.width, close.height)).toBeGreaterThanOrEqual(40);
    await page.locator(".sc-close").tap();
    await expect(settings(page)).toHaveCount(0);
    await expect(stage(page)).toHaveAttribute("data-alone", "false");
  });

  test("no scene's line moves what is under the stage", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await still(page, "story");
    const measure = () =>
      page.evaluate(() => [
        document.querySelector(".sc-figure")!.getBoundingClientRect().height,
        document.documentElement.scrollHeight,
      ]);
    const rest = await measure();
    for (const scene of SCENE_LIST.slice(1)) {
      await page.locator('[data-step="next"]').click();
      await settled(page);
      await expect(page.locator(".sc-step-name b")).toHaveText(scene.label);
      await expect(page.locator('[data-field="note"]')).toHaveText(scene.note);
      expect(await measure(), scene.name).toEqual(rest);
    }
  });

  test("behind the app there is one sheet, whole, and nothing cut at the edges", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await still(page, "folded");
    await expect(page.locator(".sc-term")).toHaveCount(0);
    const desk = await box(page, ".sc-stage");
    const sheet = await box(page, ".sc-doc");
    const folded = await box(page, ".sc-slot [data-panel]");
    expect(sheet.x).toBeGreaterThan(desk.x);
    expect(sheet.x + sheet.width).toBeLessThan(desk.x + desk.width);
    expect(sheet.y + sheet.height).toBeLessThan(desk.y + desk.height);
    // Under the folded panel, not behind it: the sheet cannot be taken for the panel's own body.
    expect(sheet.y).toBeGreaterThanOrEqual(folded.y + folded.height);
  });

  test("a hidden panel has a way back a thumb can hit", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await still(page, "picker");
    const slot = page.locator(".sc-slot");
    await panel(page).locator('[data-action="hide"]').tap();
    await expect(slot).toHaveAttribute("data-hidden", "true");
    await expect(page.locator('[data-field="hidden-note"]')).toContainText(PAGE.hidden);
    expect((await box(page, '[data-action="show-panel"]')).height).toBeGreaterThanOrEqual(40);
    // The item is drawn small, as in a menu bar. What answers the finger around it is not.
    const drawn = await box(page, ".sc-item");
    const under = [drawn.x + drawn.width / 2, drawn.y + drawn.height + 12] as const;
    expect(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest(".sc-item") !== null, under)).toBe(
      true,
    );
    await page.touchscreen.tap(...under);
    await expect(slot).toHaveAttribute("data-hidden", "false");
    await page.touchscreen.tap(...under);
    await expect(slot).toHaveAttribute("data-hidden", "true");
    await page.getByRole("button", { name: PAGE.showPanel }).tap();
    await expect(slot).toHaveAttribute("data-hidden", "false");

    // While the settings window has the stage to itself, the item gives the stage back to the panel.
    await choose(page, "audio");
    await expect(stage(page)).toHaveAttribute("data-alone", "true");
    await item(page).tap();
    await expect(settings(page)).toHaveCount(0);
    await expect(stage(page)).toHaveAttribute("data-alone", "false");
    await expect(panel(page)).toBeVisible();
  });
});

test.describe("on a tablet held in the hand", () => {
  test.use({ viewport: { width: 834, height: 1112 }, hasTouch: true });

  test("what there is to tap is 40 px tall, and the sheet behind ends under the panel", async ({ page }) => {
    await still(page, "approval");
    const heights = await page
      .locator(".sc-chip, .sc-seg-item, .sc-step-btn")
      .evaluateAll((all) =>
        all
          .filter((one) => (one as HTMLElement).offsetParent !== null)
          .map((one) => one.getBoundingClientRect().height),
      );
    expect(heights.length).toBeGreaterThan(SCENE_LIST.length);
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(40);

    // One sheet, no terminal: its lines wrap inside it and it is tucked a little under the panel.
    await expect(page.locator(".sc-term")).toHaveCount(0);
    const desk = await box(page, ".sc-stage");
    const sheet = await box(page, ".sc-doc");
    const beside = await box(page, ".sc-slot [data-panel]");
    expect(sheet.x).toBeGreaterThanOrEqual(desk.x);
    expect(sheet.x + sheet.width).toBeGreaterThan(beside.x);
    expect(sheet.x + sheet.width).toBeLessThanOrEqual(beside.x + 28);
    const words = await page
      .locator(".sc-doc p")
      .evaluateAll((all) => Math.max(...all.map((one) => one.getBoundingClientRect().right)));
    expect(words).toBeLessThanOrEqual(beside.x);

    // Turned on its side, or one size up: the list is narrow again, and the taller switches still end inside it.
    for (const [width, height] of [
      [1024, 768],
      [1366, 1024],
    ] as const) {
      await page.setViewportSize({ width, height });
      await still(page, "picker");
      const rail = await box(page, ".sc-rail");
      const ends = await page
        .locator(".sc-rail .sc-seg, .sc-rail .sc-chip")
        .evaluateAll((all) => Math.max(...all.map((one) => one.getBoundingClientRect().right)));
      expect(ends, `${width}x${height}`).toBeLessThanOrEqual(rail.x + rail.width + 0.5);
    }
  });
});

test.describe("beside the bare pages", () => {
  let vite: ViteDevServer;
  let bare = "";

  test.beforeAll(async () => {
    vite = await createServer({ configFile: resolve("vite.web.config.ts"), logLevel: "error", server: { port: 0 } });
    await vite.listen();
    const address = vite.httpServer?.address();
    bare = `http://localhost:${typeof address === "object" && address ? address.port : 0}`;
  });

  test.afterAll(async () => {
    await vite?.close();
  });

  /** Where every part of a window sits inside it. */
  const shape = (page: Page, root: string) =>
    page.locator(root).evaluate((element) => {
      const frame = element.getBoundingClientRect();
      const round = (value: number) => Math.round(value * 2) / 2;
      return (
        [...element.querySelectorAll("*")]
          .map((part) => ({ part, at: part.getBoundingClientRect() }))
          // What has no box (the options of a closed list) sits nowhere.
          .filter(({ at }) => at.width > 0 || at.height > 0)
          .map(({ part, at }) =>
            [
              `${part.tagName.toLowerCase()}.${String(part.getAttribute("class") ?? "")}`,
              round(at.left - frame.left),
              round(at.top - frame.top),
              round(at.width),
              round(at.height),
            ].join(" "),
          )
      );
    });

  test("each window is laid out on this page exactly as it is alone", async ({ page }) => {
    // The two windows never share a page in the app: here their sheets do, and neither may bend the other.
    await page.setViewportSize({ width: 1440, height: 900 });
    for (const scene of GROUPS.flatMap((group) => group.scenes).filter((one) => one.settings)) {
      await page.goto("about:blank");
      await page.goto(`${bare}/settings.html?theme=dark&lang=pt-BR&freeze=1#scene=${scene.name}`);
      await settled(page);
      const alone = await shape(page, "[data-panel]");
      await still(page, scene.name);
      expect(await shape(page, ".sc-settings-host [data-panel]"), scene.name).toEqual(alone);
    }
    for (const name of ["picker", "not-paired", "working", "approval", "result", "ended", "folded"]) {
      await page.goto("about:blank");
      await page.goto(`${bare}/index.html?theme=dark&lang=pt-BR&anchor=top&freeze=1#scene=${name}`);
      await settled(page);
      const alone = await shape(page, "[data-panel]");
      await still(page, name);
      expect(await shape(page, ".sc-slot [data-panel]"), name).toEqual(alone);
    }
  });
});
