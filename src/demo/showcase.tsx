import { computed, effect, signal } from "@preact/signals";
import { render } from "preact";
import { useEffect, useLayoutEffect, useRef } from "preact/hooks";
import { IDLE_BADGE, type TrayGlyph, trayGlyph, trayTitle } from "../main/badge.js";
import type { App } from "../renderer/lib/app.js";
import type { AppSettings, CallBadge, Language, PanelAnchor, SettingsTab } from "../shared/shell.js";
import { SheetText, TermText } from "./backdrop.js";
import { keepToStage } from "./guest.js";
import { mountPanelScene, type PanelMount, STILL_AT } from "./mount-panel.js";
import { mountSettingsScene, type SettingsMount } from "./mount-settings.js";
import type { Stage as Script } from "./scenes.js";
import { SETTINGS_SCENES } from "./settings-scenes.js";
import type { DemoShell } from "./shell.js";
import d1Dark from "./showcase/d1-dark.webp";
import d1Light from "./showcase/d1-light.webp";
import d2Dark from "./showcase/d2-dark.webp";
import d2Light from "./showcase/d2-light.webp";
import d3Dark from "./showcase/d3-dark.webp";
import d3Light from "./showcase/d3-light.webp";
import d4Dark from "./showcase/d4-dark.webp";
import d4Light from "./showcase/d4-light.webp";
import { DIRECTIONS, GROUPS, ON_THE_MAC, PAGE, type Part, PRINCIPLES, SCENE_LIST } from "./showcase-words.js";
import "../renderer/styles/fonts.css";
import "../renderer/styles/tokens.css";
import "./showcase.css";

/**
 * The page that shows the app to its owner: the real panel and the real settings window on a drawn
 * desktop, with the scenes as buttons. A normal document that scrolls; nothing on it leaves the page.
 *
 * The address is read once, on load: `?theme=dark|light&lang=pt-BR|en&anchor=top|bottom&freeze=1`
 * and `#scene=<name>`. After that the controls change the page in place and the address is left alone.
 */

declare global {
  interface Window {
    __raviApp?: App;
  }
}

// ---------------------------------------------------------------------------
// What is on the stage
// ---------------------------------------------------------------------------

const params = new URLSearchParams(location.search);
const systemDark = window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? true;
const frozen = params.get("freeze") === "1";

const dark = signal(params.has("theme") ? params.get("theme") !== "light" : systemDark);
const language = signal<Language>(params.get("lang") === "en" ? "en" : "pt-BR");
const anchor = signal<PanelAnchor>(params.get("anchor") === "bottom" ? "bottom" : "top");

/** The panel shown beside each scene of the settings window: what the app would show with that pairing. */
const PANEL_BESIDE: Record<string, string> = Object.fromEntries(
  SCENE_LIST.filter((scene) => scene.settings).map((scene) => [
    scene.name,
    (SETTINGS_SCENES[scene.name]?.pairing?.paired ?? true) ? "picker" : "not-paired",
  ]),
);

/**
 * A scene is one moment, and a moment passes. Where the scene is named after something that would
 * be over in half a second, its script goes on: Ravi keeps talking.
 */
const GOES_ON: Record<string, (script: Script) => void> = {
  "ravi-speaking": (script) => script.ravi(0.5, 600),
};

/**
 * How long a still scene may run on, in seconds, before the page puts it back at its moment. Past
 * that the app itself would have moved on (a call that connects or fails, a link given up, a call
 * cut at its limit, a request that expires), and the stage would show what never happens.
 */
const MOMENT: Record<string, number> = {
  connecting: 8,
  reconnecting: 12,
  "limit-warning": 60,
  approval: 120,
  listening: 180,
  "user-speaking": 180,
  "ravi-speaking": 180,
  muted: 180,
  working: 180,
  result: 180,
  folded: 180,
};
/** A scene is not put back under the person's hand: this long after the last key or tap on the stage. */
const HANDS_OFF_MS = 6000;

const asked = /scene=([\w-]+)/.exec(location.hash)?.[1] ?? "";
const first = SCENE_LIST.find((scene) => scene.name === asked) ?? SCENE_LIST[0]!;

/** What the page wants on the stage. Each count goes up when its window must be put up anew. */
const want = {
  panel: first.settings ? PANEL_BESIDE[first.name]! : first.name,
  panelRun: 0,
  startWith: undefined as string | undefined,
  /** The same scene, put back at its moment: what the person left around it stays as it is. */
  again: false,
  settings: first.settings ? first.name : (null as string | null),
  settingsRun: 0,
};
const have = { panelRun: -1, settingsRun: -1 };

const onStage = signal({ panel: want.panel, settings: want.settings });
const current = computed(() => onStage.value.settings ?? onStage.value.panel);
/** What the app last reported about its call: the menu-bar item is drawn from this alone. */
const badge = signal<CallBadge>(IDLE_BADGE);
/** The person hid the panel (its own close button, Esc, or the menu-bar item). The call goes on. */
const panelHidden = signal(false);
/** The panel on the stage. The menu bar reads the app's own clock from it, the one the panel counts by. */
const staged = signal<PanelMount | null>(null);
/** How wide the page lets the stage be, and how tall where the stage must fit the window. */
const column = signal(0);
const room = signal(Number.POSITIVE_INFINITY);

const guest = keepToStage(".sc-desk", ".sc-slot");

let hosts: { slot: HTMLElement; frame: HTMLElement } | null = null;
let panelMount: PanelMount | null = null;
let settingsMount: SettingsMount | null = null;
let unhear: (() => void) | null = null;
let applying = false;
/** When the panel's scene went up, and when the person last had a hand on the stage. */
let stagedAt = 0;
let handledAt = Number.NEGATIVE_INFINITY;
let pressing = false;
/** Where the keyboard was when the settings window came up. */
let cameFrom: Element | null = null;

window.__scenes = SCENE_LIST.map((scene) => scene.name);
window.__sceneReady = false;

function stagePanel(name: string, startWith?: string): void {
  want.panel = name;
  want.startWith = startWith;
  want.again = false;
  want.panelRun += 1;
  publish();
}

function stageSettings(name: string | null): void {
  if (name !== null && want.settings === null) cameFrom = document.activeElement;
  want.settings = name;
  want.settingsRun += 1;
  publish();
}

/** The window is closed, and the keyboard goes back to where it was when the window came up. */
function closeSettings(): void {
  const from = cameFrom;
  cameFrom = null;
  stageSettings(null);
  // On the next frame: on a phone the panel is out of reach until the stage is drawn without the window.
  requestAnimationFrame(() => {
    const back =
      from instanceof HTMLElement && from.isConnected && from !== document.body
        ? from
        : document.querySelector<HTMLElement>(`[data-scene="${want.panel}"]`);
    guest.invite();
    back?.focus({ preventScroll: true });
  });
}

/**
 * The scene on the stage has run past its moment: it goes up again, as it was first shown. Never
 * while the page is out of sight (it is put back when the person returns) and never under the
 * person's hand, unless the scene has run half as long again.
 */
function keepToMoment(): void {
  const lasts = MOMENT[want.panel];
  if (frozen || !lasts || !panelMount || applying || document.hidden) return;
  const ran = performance.now() - stagedAt;
  if (ran < lasts * 1000) return;
  const inHand = pressing || performance.now() - handledAt < HANDS_OFF_MS;
  if (inHand && ran < lasts * 1500) return;
  want.again = true;
  want.panelRun += 1;
  void apply();
}

function publish(): void {
  onStage.value = { panel: want.panel, settings: want.settings };
  void apply();
}

/** A scene button: a scene of the panel takes the stage alone, one of the window brings the panel that fits it. */
function choose(name: string): void {
  const scene = SCENE_LIST.find((item) => item.name === name);
  if (!scene) return;
  if (scene.settings) {
    const beside = PANEL_BESIDE[name]!;
    if (want.panel !== beside) stagePanel(beside);
    stageSettings(name);
  } else {
    if (want.settings !== null) stageSettings(null);
    stagePanel(name);
  }
}

/** Puts up what is wanted, one window at a time; a choice made meanwhile is picked up on the way. */
async function apply(): Promise<void> {
  if (applying || !hosts) return;
  applying = true;
  window.__sceneReady = false;
  try {
    while (have.panelRun !== want.panelRun || have.settingsRun !== want.settingsRun) {
      if (have.panelRun !== want.panelRun) {
        have.panelRun = want.panelRun;
        await putPanel(hosts.slot, want.panel, want.startWith, want.again);
      } else {
        have.settingsRun = want.settingsRun;
        await putSettings(hosts.frame, want.settings, want.settingsRun);
      }
    }
  } catch (error) {
    console.error(error);
  } finally {
    applying = false;
  }
  window.__sceneReady = true;
}

/** In the app the two windows read one shell: what is saved through one, the other is told. */
function share(settings: AppSettings, other: DemoShell | undefined): void {
  if (other && JSON.stringify(other.peek().settings) !== JSON.stringify(settings)) other.set({ settings });
}

/** A way to find again, in a panel put up anew, the control that had the keyboard. */
function heldIn(slot: HTMLElement): string | null {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || !slot.contains(active)) return null;
  for (const hook of ["action", "device", "session"] as const) {
    const value = active.dataset[hook];
    if (value !== undefined) return `[data-${hook}="${CSS.escape(value)}"]`;
  }
  return null;
}

async function putPanel(slot: HTMLElement, name: string, startWith: string | undefined, again: boolean): Promise<void> {
  const held = again ? heldIn(slot) : null;
  panelMount?.leave();
  panelMount = null;
  // A scene the person chose comes up in sight. One only put back stays as hidden as they left it.
  if (!again) panelHidden.value = false;
  const mount = await mountPanelScene(slot, name, {
    dark: dark.value,
    language: language.value,
    anchor: anchor.value,
    frozen,
    more: GOES_ON[name],
    startWith,
    // A session row, or "Ligar de novo", in a scene that has no call to give: the rehearsed one starts.
    onStart: (session) => stagePanel("story", session),
    shell: (inner) => {
      // Beside the settings window, the panel starts from what the window has saved.
      const beside = want.settings === null ? undefined : settingsMount?.shell.peek().settings;
      if (beside) inner.set({ settings: beside });
      inner.onState((state) => share(state.settings, settingsMount?.shell));
      return {
        ...inner,
        reportCall: (next) => {
          badge.value = next;
        },
        openSettings: async (tab) => openSettings(tab, inner.peek().pairing.paired),
        hidePanel: async () => {
          // The keyboard cannot stay in a panel that is gone: it moves to the item that brings the panel back.
          const inside = slot.contains(document.activeElement);
          panelHidden.value = true;
          if (!inside) return;
          guest.invite();
          document.querySelector<HTMLElement>(".sc-item")?.focus({ preventScroll: true });
        },
        showPanel: async () => {
          panelHidden.value = false;
        },
      };
    },
  });
  panelMount = mount;
  staged.value = mount;
  stagedAt = performance.now();
  window.__raviApp = mount.app;
  if (held) {
    guest.invite();
    slot.querySelector<HTMLElement>(held)?.focus({ preventScroll: true });
  }
  await mount.ready;
}

async function putSettings(frame: HTMLElement, name: string | null, run: number): Promise<void> {
  unhear?.();
  unhear = null;
  settingsMount?.leave();
  settingsMount = null;
  if (!name) return;
  let paired = SETTINGS_SCENES[name]?.pairing?.paired ?? true;
  const mount = await mountSettingsScene(frame, name, {
    setup: {
      // "Igual ao sistema" is the look the page has: the drawn Mac has no other.
      get dark() {
        return dark.value;
      },
      language: language.value,
      now: () => (frozen ? STILL_AT : Date.now()),
    },
    keepFocus: true,
    wanted: () => run === want.settingsRun,
    shell: (inner) => {
      // The window starts from what the panel beside it has saved: a microphone chosen there, say.
      const beside = panelMount?.shell.peek().settings;
      if (beside) inner.set({ settings: beside });
      // What the person changes in the window, the panel is told first, then the rest of the page.
      const unshare = inner.onState((state) => {
        share(state.settings, panelMount?.shell);
        dark.value = state.dark;
        language.value = state.settings.language;
        if (state.pairing.paired !== paired) {
          paired = state.pairing.paired;
          stagePanel(paired ? "picker" : "not-paired");
        }
      });
      // The window's own tabs change its part: the scene marked on the page is the part on screen.
      const parts = new MutationObserver(() => followPart(frame, name));
      parts.observe(frame, { subtree: true, attributes: true, attributeFilter: ["data-tab"] });
      unhear = () => {
        unshare();
        parts.disconnect();
      };
      return {
        ...inner,
        showPanel: async () => {
          panelHidden.value = false;
          // Where the window has the stage to itself, showing the panel means giving it back.
          if (!layout.value.both) stageSettings(null);
        },
      };
    },
  });
  if (!mount) return;
  settingsMount = mount;
  await mount.ready;
}

/**
 * The scene that names the part of the window now on screen. The pairing part is the scene that
 * was put up, if it was one of pairing: what the person did in it since is theirs.
 */
function followPart(frame: HTMLElement, put: string): void {
  if (want.settings === null) return;
  const root = frame.querySelector<HTMLElement>("[data-panel]");
  const part = root?.dataset.tab;
  if (!root || !part) return;
  const name =
    part !== "pairing"
      ? part
      : SETTINGS_SCENES[put]?.tab === "pairing"
        ? put
        : root.dataset.paired === "true"
          ? "paired"
          : "unpaired";
  if (name === want.settings) return;
  // Only the mark moves: the window stays the one the person is in.
  want.settings = name;
  onStage.value = { panel: want.panel, settings: name };
}

/** The gear, or "Parear este Mac": the window comes up on that part, as the shell would open it. */
function openSettings(tab: SettingsTab | undefined, paired: boolean): void {
  const part = tab ?? "pairing";
  const up = want.settings === null ? undefined : hosts?.frame.querySelector<HTMLElement>("[data-panel]")?.dataset.tab;
  if (up === part) return;
  stageSettings(part === "pairing" ? (paired ? "paired" : "unpaired") : part);
}

// The switches reach the app through its shell, the way the system would tell it.
effect(() => {
  const look = dark.value;
  const speaks = language.value;
  const edge = anchor.value;
  document.documentElement.dataset.theme = look ? "dark" : "light";
  const panel = panelMount?.shell;
  if (panel) {
    const state = panel.peek();
    if (state.dark !== look || state.settings.language !== speaks || state.panelAnchor !== edge) {
      panel.set({ dark: look, panelAnchor: edge, settings: { ...state.settings, language: speaks } });
    }
  }
  const settings = settingsMount?.shell;
  if (settings) {
    const state = settings.peek();
    if (state.dark !== look || state.settings.language !== speaks) {
      // A look chosen by hand in the window is no longer the one on screen: the window says the new one.
      const theme = state.settings.theme === "system" ? "system" : look ? "dark" : "light";
      settings.set({ dark: look, settings: { ...state.settings, language: speaks, theme } });
    }
  }
});

// ---------------------------------------------------------------------------
// The stage's measures
// ---------------------------------------------------------------------------

const PANEL_WIDTH = 440;
const PANEL_TALLEST = 640;
const WINDOW = { width: 560, height: 660 };
const BAR = 28;
/** Space the app keeps between the panel and the edge of the screen (`EDGE` in the shell). */
const EDGE = 14;
/** The narrowest desktop that shows the whole panel, and the widest column the page gives it. */
const NARROWEST = PANEL_WIDTH + 2 * EDGE;
const WIDEST = 1180;
/** From here up the window and the panel fit side by side. */
const SIDE_BY_SIDE = 1040;
/** The least height that holds the settings window, whole, under the menu bar. */
const LEAST = 720;
/**
 * A short browser window draws the desktop smaller, down to this: under it the app is too small to
 * read. It is what a window 680 px tall asks for, a 1280 x 800 screen less the browser's own bars.
 */
const SMALLEST = 0.74;
/** Left free under the stage's line, so the first screen does not end on the last pixel. */
const SPARE = 8;

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface Layout {
  /** The desktop's own size, before it is scaled to the column. */
  width: number;
  height: number;
  scale: number;
  /** The stage's height on the page. It does not change with the scene. */
  outer: number;
  /** Room for the window and the panel together. */
  both: boolean;
  /** The window has the stage to itself. */
  alone: boolean;
  /** Where the settings window sits. */
  window: { left: number; top: number };
  /** The scenery: a sheet of text and a terminal, each only where the desktop has room for it. */
  sheet: Box | null;
  term: Box | null;
}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/**
 * Where the two plain windows sit, from where the panel sits. They are there for the panel's glass
 * to have something behind it, so each goes a little way under the panel: by less than its own
 * margin where there is room, so that no line of text ends cut by the panel's edge.
 */
function scenery(width: number, settingsUp: boolean): Pick<Layout, "sheet" | "term"> {
  // With the settings window up the desktop is cleared: the window is what stands beside the panel.
  if (settingsUp) return { sheet: null, term: null };
  const size = { width: 440, height: 404 };
  // A phone: the sheet alone, whole inside the desktop, its top clear of the folded panel.
  if (width < 720) return { sheet: { ...size, left: 34, top: 124, width: Math.min(440, width - 68) }, term: null };
  const panelLeft = width - EDGE - PANEL_WIDTH;
  if (width < SIDE_BY_SIDE) {
    const left = Math.max(EDGE, panelLeft + 24 - size.width);
    return { sheet: { ...size, left, top: 74, width: clamp(panelLeft + 24 - left, 276, size.width) }, term: null };
  }
  // Its top is set so the panel's lower edge, at the heights the panel takes, falls between its lines.
  const term = { left: panelLeft - 142, top: 380, width: 400, height: 300 };
  const left = clamp(Math.round(width * 0.06), EDGE, term.left + 24 - size.width);
  return { sheet: { ...size, left, top: 74 }, term };
}

/** `available` is the column's width; `tall` the height the stage may take, where it has to fit a window. */
function measure(available: number, tall: number, settingsUp: boolean): Layout {
  const wide = available || WIDEST;
  let width = clamp(wide, NARROWEST, WIDEST);
  let scale = Math.min(1, wide / width);
  // Tall enough for the panel at its tallest, and for the window where it fits at full size.
  const narrow = width < WINDOW.width + 2 * EDGE;
  const least = narrow ? BAR + 2 * EDGE + PANEL_TALLEST : LEAST;
  let height = narrow ? least : Math.max(least, Math.round(width / 1.6));
  if (scale === 1 && tall < height) {
    // A short window: the desktop first gives up the height it can spare, then is drawn smaller,
    // and laid out wider by as much, so that it still fills its column.
    height = Math.max(least, Math.floor(tall));
    scale = clamp(tall / height, SMALLEST, 1);
    width = Math.round(wide / scale);
  }
  const outer = Math.round(height * scale);
  const both = width >= SIDE_BY_SIDE;
  if (!settingsUp || both) {
    const free = width - PANEL_WIDTH - EDGE;
    return {
      width,
      height,
      scale,
      outer,
      both,
      alone: false,
      window: {
        left: Math.max(EDGE, Math.round((free - WINDOW.width) / 2)),
        top: BAR + Math.round((height - BAR - WINDOW.height) / 2),
      },
      ...scenery(width, settingsUp),
    };
  }
  // Too narrow for both: the window takes the stage, drawn as small as it must be to fit whole.
  const whole = Math.max(width, WINDOW.width + 2 * EDGE);
  const small = wide / whole;
  const high = outer / small;
  return {
    width: whole,
    height: high,
    scale: small,
    outer,
    both,
    alone: true,
    window: {
      left: Math.round((whole - WINDOW.width) / 2),
      top: BAR + Math.round(Math.max(4, (high - BAR - WINDOW.height) / 2)),
    },
    sheet: null,
    term: null,
  };
}

const layout = computed(() => measure(column.value, room.value, onStage.value.settings !== null));

// ---------------------------------------------------------------------------
// The drawn desktop
// ---------------------------------------------------------------------------

/**
 * The item's drawings, each read from `resources/tray` under its glyph's name, as the app reads
 * them: a file replaced or added there is the one the page shows.
 */
const drawn = import.meta.glob<string>("../../resources/tray/*Template@2x.png", { eager: true, import: "default" });
const drawing = (glyph: TrayGlyph) => drawn[`../../resources/tray/${glyph}Template@2x.png`];

const DAY = new Intl.DateTimeFormat("pt-BR", {
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
  timeZone: "America/Sao_Paulo",
});

function deskClock(at: number): string {
  const part = Object.fromEntries(DAY.formatToParts(at).map((item) => [item.type, item.value]));
  return `${part.weekday} ${part.day} de ${part.month} ${part.hour}:${part.minute}`;
}

/** The menu bar. Its item says exactly what the app's own would: same glyph rule, same words. */
function MenuBar({ wide }: { wide: boolean }) {
  // The app's own tick: the item and the panel count by the same second, so they never disagree.
  const now = staged.value?.app.now.value ?? STILL_AT;
  const title = trayTitle(badge.value, now, language.value);
  const glyph = trayGlyph(badge.value);
  const alone = layout.value.alone;
  return (
    <div class="sc-bar">
      {wide && (
        <div class="sc-menus" aria-hidden="true">
          {PAGE.menus.map((word, index) => (index === 0 ? <b key={word}>{word}</b> : <span key={word}>{word}</span>))}
        </div>
      )}
      <span class="sc-grow" />
      <button
        type="button"
        class="sc-item"
        data-glyph={glyph}
        data-back={String(panelHidden.value && !alone)}
        aria-label={`${PAGE.item} ${title || PAGE.itemIdle}`}
        aria-pressed={!panelHidden.value && !alone}
        title={PAGE.item}
        onClick={() => {
          // Where the window has the stage to itself, the panel is shown by giving the stage back.
          if (alone) closeSettings();
          else panelHidden.value = !panelHidden.value;
        }}
      >
        {/* A glyph with no file of its own yet wears the level. */}
        <i class="sc-glyph" style={{ "--glyph": `url("${drawing(glyph) ?? drawing("call")}")` }} />
        {title && (
          <span class="sc-item-title" data-field="tray-title">
            {title}
          </span>
        )}
      </button>
      <span class="sc-clock" aria-hidden="true">
        {deskClock(now)}
      </span>
    </div>
  );
}

function Stage() {
  const outer = useRef<HTMLElement>(null);
  const slot = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const box = outer.current!;
    const figure = box.parentElement!;
    const beside = window.matchMedia("(min-width: 1200px)");
    const read = () => {
      column.value = box.clientWidth;
      // With the scenes beside it (a laptop), the stage and the line under it fit the window's
      // height: what is above the stage and what is under it are taken off, whatever they are.
      const at = box.getBoundingClientRect();
      const above = at.top + window.scrollY;
      const under = figure.getBoundingClientRect().bottom - at.bottom;
      room.value = beside.matches
        ? document.documentElement.clientHeight - above - under - SPARE
        : Number.POSITIVE_INFINITY;
    };
    read();
    // On the next frame: the stage's own height follows this, and an observer must not chase itself.
    let next = 0;
    const later = () => {
      cancelAnimationFrame(next);
      next = requestAnimationFrame(read);
    };
    const watch = new ResizeObserver(later);
    watch.observe(box);
    // The line under the stage changes height with the column, and once when the faces arrive.
    const line = figure.querySelector(".sc-caption");
    if (line) watch.observe(line);
    window.addEventListener("resize", later);
    return () => {
      cancelAnimationFrame(next);
      watch.disconnect();
      window.removeEventListener("resize", later);
    };
  }, []);

  useEffect(() => {
    hosts = { slot: slot.current!, frame: frame.current! };
    void apply();
    // A hand on the stage: a key, a tap, the wheel. A scene is not put back under it.
    const desk = slot.current!.parentElement!;
    const handled = (event: Event) => {
      if (!(event.target instanceof Node) || !desk.contains(event.target)) return;
      handledAt = performance.now();
      if (event.type === "pointerdown") pressing = true;
    };
    const released = () => {
      pressing = false;
    };
    const kinds = ["pointerdown", "keydown", "wheel"] as const;
    for (const kind of kinds) document.addEventListener(kind, handled, { capture: true, passive: true });
    document.addEventListener("pointerup", released, true);
    document.addEventListener("pointercancel", released, true);
    document.addEventListener("visibilitychange", keepToMoment);
    const watch = setInterval(keepToMoment, 1000);
    return () => {
      for (const kind of kinds) document.removeEventListener(kind, handled, true);
      document.removeEventListener("pointerup", released, true);
      document.removeEventListener("pointercancel", released, true);
      document.removeEventListener("visibilitychange", keepToMoment);
      clearInterval(watch);
    };
  }, []);

  const size = layout.value;
  const settingsUp = onStage.value.settings !== null;
  const panelOff = panelHidden.value || size.alone;
  const place = (box: Box) => ({
    left: `${box.left}px`,
    top: `${box.top}px`,
    width: `${box.width}px`,
    height: `${box.height}px`,
  });
  return (
    <section
      ref={outer}
      class="sc-stage"
      aria-label={PAGE.stage}
      data-anchor={anchor.value}
      data-settings={String(settingsUp)}
      data-alone={String(size.alone)}
      data-scale={size.scale.toFixed(3)}
      style={{ height: `${size.outer}px`, "--sc-scale": size.scale.toFixed(4) }}
    >
      <div
        class="sc-desk"
        lang={language.value}
        style={{ width: `${size.width}px`, height: `${size.height}px`, transform: `scale(${size.scale})` }}
      >
        <div class="sc-wall" aria-hidden="true" />
        <MenuBar wide={size.width >= 720} />
        {size.sheet && (
          <div class="sc-win sc-doc" aria-hidden="true" style={place(size.sheet)}>
            <div class="sc-win-bar">
              <i />
              <i />
              <i />
              <span>{PAGE.sheetTitle}</span>
            </div>
            <div class="sc-win-body">
              <SheetText />
            </div>
          </div>
        )}
        {size.term && (
          <div class="sc-win sc-term" aria-hidden="true" style={place(size.term)}>
            <div class="sc-win-bar">
              <i />
              <i />
              <i />
              <span>{PAGE.termTitle}</span>
            </div>
            <div class="sc-win-body">
              <TermText />
            </div>
          </div>
        )}
        <div
          class="sc-settings"
          hidden={!settingsUp}
          style={{ left: `${size.window.left}px`, top: `${size.window.top}px` }}
        >
          {/* Before the window, as the keyboard meets it: the button that closes comes first. */}
          <button
            type="button"
            class="sc-close"
            aria-label={PAGE.closeSettings}
            title={PAGE.closeSettings}
            onClick={closeSettings}
          >
            <i />
          </button>
          <i class="sc-light" aria-hidden="true" />
          <i class="sc-light" aria-hidden="true" />
          <div class="sc-settings-host" ref={frame} />
        </div>
        <div class="sc-slot" data-hidden={String(panelOff)} inert={panelOff} ref={slot} />
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// The page around it
// ---------------------------------------------------------------------------

const icons = import.meta.glob<string>("../../build/icon.png", { eager: true, query: "?small=72", import: "default" });
const icon = Object.values(icons)[0];

function Segment<T extends string | boolean>({
  label,
  value,
  options,
  onChoose,
}: {
  label: string;
  value: T;
  options: Array<{ value: T; label: string; hook: string }>;
  onChoose: (value: T) => void;
}) {
  return (
    <fieldset class="sc-seg">
      <legend class="sc-legend">{label}</legend>
      {options.map((option) => (
        <button
          key={option.hook}
          type="button"
          class="sc-seg-item"
          data-set={option.hook}
          aria-pressed={option.value === value}
          onClick={() => onChoose(option.value)}
        >
          {option.label}
        </button>
      ))}
    </fieldset>
  );
}

function ThemeSwitch() {
  return (
    <Segment
      label={PAGE.theme}
      value={dark.value}
      options={[
        { value: false, label: PAGE.light, hook: "theme-light" },
        { value: true, label: PAGE.dark, hook: "theme-dark" },
      ]}
      onChoose={(value) => {
        dark.value = value;
      }}
    />
  );
}

function Top() {
  return (
    <header class="sc-top">
      {icon && <img class="sc-icon" src={icon} alt="" width="36" height="36" />}
      <h1 class="sc-name">{PAGE.name}</h1>
      <p class="sc-tagline">{PAGE.tagline}</p>
      <p class="sc-truth">{PAGE.truth}</p>
      <ThemeSwitch />
    </header>
  );
}

/** One step back or forward through the scenes, right under the stage, for when the list is out of view. */
function Stepper() {
  const at = SCENE_LIST.findIndex((scene) => scene.name === current.value);
  const step = (by: number) => choose(SCENE_LIST[(at + by + SCENE_LIST.length) % SCENE_LIST.length]!.name);
  return (
    <div class="sc-step">
      <button
        type="button"
        class="sc-step-btn"
        data-step="previous"
        aria-label={PAGE.previous}
        onClick={() => step(-1)}
      >
        <Arrow back />
      </button>
      <p class="sc-step-name" aria-live="polite">
        <b>{SCENE_LIST[at]?.label}</b>
        <span>{PAGE.place(at + 1, SCENE_LIST.length)}</span>
      </p>
      <button type="button" class="sc-step-btn" data-step="next" aria-label={PAGE.next} onClick={() => step(1)}>
        <Arrow />
      </button>
    </div>
  );
}

function Arrow({ back = false }: { back?: boolean }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      aria-hidden="true"
      style={back ? { transform: "scaleX(-1)" } : undefined}
    >
      <path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
    </svg>
  );
}

/** The mark of the one scene that plays by itself, round and round. */
function Loop() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
      <path d="M4.5 3.2v7.6L11 7z" fill="currentColor" />
    </svg>
  );
}

/** Every line the place under the stage may hold, once each. */
const NOTES = [...new Set(SCENE_LIST.map((scene) => scene.note))];

function Hidden({ live }: { live: boolean }) {
  return (
    <p class="sc-away" data-field={live ? "hidden-note" : undefined}>
      <span>{PAGE.hidden}</span>
      <button
        type="button"
        class="sc-chip sc-back"
        data-action={live ? "show-panel" : undefined}
        tabIndex={live ? undefined : -1}
        onClick={() => {
          panelHidden.value = false;
          // This button goes with the line it is on: the keyboard moves to the item that does the same.
          guest.invite();
          document.querySelector<HTMLElement>(".sc-item")?.focus({ preventScroll: true });
        }}
      >
        {PAGE.showPanel}
      </button>
    </p>
  );
}

function Caption() {
  const scene = SCENE_LIST.find((item) => item.name === current.value);
  // Hidden by the person. Where the window has the stage to itself, the scene's line still holds.
  const hidden = panelHidden.value && !layout.value.alone;
  return (
    <figcaption class="sc-caption">
      <span class="sc-label">{PAGE.notice}</span>
      <div class="sc-says">
        {/* All the lines lie in the one place, unseen: it keeps the room of the longest, and nothing under it moves. */}
        <div class="sc-says-all" aria-hidden="true">
          {NOTES.map((note) => (
            <p key={note}>{note}</p>
          ))}
          <Hidden live={false} />
        </div>
        {hidden ? <Hidden live /> : <p data-field="note">{scene?.note}</p>}
      </div>
    </figcaption>
  );
}

/**
 * A scene chosen with the stage out of sight (on a phone the list is a screen below it) brings the
 * stage back into view, or the tap would seem to do nothing.
 */
function bringStage(): void {
  const figure = document.querySelector(".sc-figure");
  const box = document.querySelector(".sc-stage")?.getBoundingClientRect();
  if (!figure || !box) return;
  const seen = Math.min(box.bottom, window.innerHeight) - Math.max(box.top, 0);
  if (seen >= box.height * 0.6) return;
  const calm = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  figure.scrollIntoView({ block: "start", behavior: calm ? "auto" : "smooth" });
}

/**
 * How the keyboard came to be on a scene's button: by a key, or by a click that left it there.
 * The browser's own account (`:focus-visible`) changes its mind at the first key pressed after a
 * click, so the page keeps its own, taken when the button is reached.
 */
let lastWasKey = true;
let reachedByKey = false;
document.addEventListener("keydown", () => (lastWasKey = true), true);
document.addEventListener("pointerdown", () => (lastWasKey = false), true);

/**
 * With the keyboard on a scene, the arrows go to the scene before or after it and show it at once:
 * a way to leaf through all of them without leaving the keys. Every button is still a tab stop.
 * Only when the keyboard was brought there by a key: after a click the arrows scroll the page.
 */
function leaf(event: KeyboardEvent): void {
  if (!reachedByKey || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const here = event.currentTarget as HTMLButtonElement;
  const buttons = [...(here.closest(".sc-rail")?.querySelectorAll<HTMLButtonElement>("[data-scene]") ?? [])];
  const at = buttons.indexOf(here);
  if (at < 0) return;
  const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
  const to = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : step ? at + step : Number.NaN;
  const next = buttons[(to + buttons.length) % buttons.length];
  if (!next) return;
  event.preventDefault();
  next.focus();
  choose(next.dataset.scene ?? "");
}

function Rail() {
  const here = current.value;
  return (
    <nav class="sc-rail" aria-labelledby="sc-scenes">
      <h2 class="sc-label sc-rail-title" id="sc-scenes">
        {PAGE.scenes}
      </h2>
      <div class="sc-groups">
        {GROUPS.map((group, index) => (
          <div key={group.label ?? "lead"} class="sc-group" data-lead={group.label ? undefined : "true"}>
            {group.label && (
              <span class="sc-label" id={`sc-group-${index}`}>
                {group.label}
              </span>
            )}
            <ul class="sc-chips" aria-labelledby={group.label ? `sc-group-${index}` : "sc-scenes"}>
              {group.scenes.map((scene) => (
                <li key={scene.name} class="sc-cell">
                  <button
                    type="button"
                    class={group.label ? "sc-chip" : "sc-chip sc-first"}
                    data-scene={scene.name}
                    aria-current={scene.name === here ? "true" : undefined}
                    onFocus={() => {
                      reachedByKey = lastWasKey;
                    }}
                    onKeyDown={leaf}
                    onClick={() => {
                      choose(scene.name);
                      bringStage();
                    }}
                  >
                    {!group.label && <Loop />}
                    {scene.label}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <div class="sc-switches">
        <div class="sc-switch">
          <span class="sc-label">{PAGE.theme}</span>
          <ThemeSwitch />
        </div>
        <div class="sc-switch">
          <span class="sc-label">{PAGE.language}</span>
          <Segment
            label={PAGE.language}
            value={language.value}
            options={[
              { value: "pt-BR", label: PAGE.portuguese, hook: "lang-pt" },
              { value: "en", label: PAGE.english, hook: "lang-en" },
            ]}
            onChoose={(value) => {
              language.value = value;
            }}
          />
        </div>
        <div class="sc-switch">
          <span class="sc-label">{PAGE.anchor}</span>
          <Segment
            label={PAGE.anchor}
            value={anchor.value}
            options={[
              { value: "top", label: PAGE.top, hook: "anchor-top" },
              { value: "bottom", label: PAGE.bottom, hook: "anchor-bottom" },
            ]}
            onChoose={(value) => {
              anchor.value = value;
            }}
          />
        </div>
      </div>
    </nav>
  );
}

function Line({ parts }: { parts: Part[] }) {
  return (
    <>
      {parts.map((part) =>
        part.face || part.tone ? (
          <span key={part.text} class="sc-show" data-face={part.face} data-tone={part.tone}>
            {part.text}
          </span>
        ) : (
          part.text
        ),
      )}
    </>
  );
}

const PICTURES: Record<string, { dark: string; light: string; height: number }> = {
  d1: { dark: d1Dark, light: d1Light, height: 291 },
  d2: { dark: d2Dark, light: d2Light, height: 392 },
  d3: { dark: d3Dark, light: d3Light, height: 450 },
  // The fourth turned its request card over, so each look carries the picture whose large card matches the page.
  d4: { dark: d4Dark, light: d4Light, height: 337 },
};

function Notes() {
  return (
    <div class="sc-notes">
      <section class="sc-note" aria-labelledby="sc-principles">
        <h2 class="sc-title" id="sc-principles">
          {PRINCIPLES.title}
        </h2>
        <ol class="sc-lines">
          {PRINCIPLES.lines.map((parts, index) => (
            <li key={parts[0]!.text}>
              <span class="sc-count" aria-hidden="true">
                {index + 1}
              </span>
              <p>
                <Line parts={parts} />
              </p>
            </li>
          ))}
        </ol>
      </section>
      <section class="sc-note" aria-labelledby="sc-directions">
        <h2 class="sc-title" id="sc-directions">
          {DIRECTIONS.title}
        </h2>
        <div class="sc-body">
          <p class="sc-lead">{DIRECTIONS.lead}</p>
          <div class="sc-dirs">
            {DIRECTIONS.items.map((item) => {
              const picture = PICTURES[item.key]!;
              return (
                <figure key={item.key} class="sc-dir" data-direction={item.key}>
                  <div class="sc-mat">
                    {(["dark", "light"] as const).map((look) => (
                      <img
                        key={look}
                        data-look={look}
                        src={picture[look]}
                        alt={item.alt}
                        width="520"
                        height={picture.height}
                        decoding="async"
                      />
                    ))}
                  </div>
                  <figcaption>
                    <b>{item.name}</b>
                    <p>{item.kept}</p>
                  </figcaption>
                </figure>
              );
            })}
          </div>
        </div>
      </section>
      <section class="sc-note" aria-labelledby="sc-mac">
        <h2 class="sc-title" id="sc-mac">
          {ON_THE_MAC.title}
        </h2>
        <p class="sc-lead">{ON_THE_MAC.text}</p>
      </section>
    </div>
  );
}

function Showcase() {
  return (
    <div class="sc" lang="pt-BR">
      <Top />
      <main>
        <div class="sc-show-row">
          <figure class="sc-figure">
            <Stage />
            <Stepper />
            <Caption />
          </figure>
          <Rail />
        </div>
        <Notes />
      </main>
    </div>
  );
}

if (icon) document.querySelector<HTMLLinkElement>('link[rel="icon"]')?.setAttribute("href", icon);

render(<Showcase />, document.getElementById("showcase")!);
