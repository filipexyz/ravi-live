import { type ComponentChildren, render } from "preact";
import type { CallController } from "../core/controller.js";
import { DemoCall } from "../core/demo.js";
import { App, type AppOptions, type RecentCall, type SessionList } from "../renderer/lib/app.js";
import type { CuePlayer } from "../renderer/lib/cues.js";
import type { AudioDevices } from "../renderer/lib/devices.js";
import { Panel } from "../renderer/panel/Panel.js";
import { writeFolded } from "../renderer/panel/use.js";
import type { Language, PanelAnchor } from "../shared/shell.js";
import { SceneCall } from "./scene-call.js";
import { DEFAULT_DEVICES, DEFAULT_SESSIONS, SCENES, type Scene, Stage, Timeline } from "./scenes.js";
import { createDemoShell, type DemoShell } from "./shell.js";

/**
 * One scene of the panel, put into an element of a page: the real panel, the real app behind it,
 * a stand-in shell and a scripted call. The page says where, and gets a way to take it off again.
 */

/**
 * A fixed moment, so a still frame is the same picture every time it is taken. A Tuesday: the
 * rehearsed call asks about Thursday the 3rd as a day still to come.
 */
export const STILL_AT = Date.UTC(2026, 11, 1, 17, 19, 4);

export interface PanelSceneOptions {
  dark: boolean;
  language: Language;
  anchor: PanelAnchor;
  /** A still frame: the clock stands at the scene's moment. */
  frozen: boolean;
  /** What the page draws around the panel. Left out, the panel is all the host holds. */
  frame?: (panel: ComponentChildren) => ComponentChildren;
  /** The stand-in shell before the app has it: a page may listen in, or answer in its place. */
  shell?: (shell: DemoShell) => DemoShell;
  /** More of the script, after the scene's own. */
  more?: (stage: Stage) => void;
  /** A still scene was asked for a call. It has none to give; the page may. */
  onStart?: (session: string) => void;
  /** The story calls this session at once, instead of waiting on the picker. */
  startWith?: string;
}

export interface PanelMount {
  app: App;
  shell: DemoShell;
  /** The scene's clock. */
  now: () => number;
  /** Settles once the scene is on screen and at rest: true if it is still the one on the page. */
  ready: Promise<boolean>;
  /** Takes the scene off the page. */
  leave(): void;
}

const silent: CuePlayer = {
  play: () => undefined,
  setOutput: () => undefined,
  setEnabled: () => undefined,
  close: () => undefined,
};

/** The app, with the sessions and devices the scene says instead of a server's and the machine's. */
class SceneApp extends App {
  constructor(
    options: AppOptions,
    private readonly listed: { sessions: SessionList; devices: AudioDevices },
  ) {
    super(options);
  }

  override async refreshSessions(): Promise<void> {
    this.sessions.value = this.listed.sessions;
  }

  override async refreshDevices(): Promise<void> {
    this.devices.value = this.listed.devices;
  }
}

export function isPanelScene(name: string): boolean {
  return name in SCENES;
}

export async function mountPanelScene(
  host: HTMLElement,
  name: string,
  options: PanelSceneOptions,
): Promise<PanelMount> {
  const { frozen } = options;
  const scene: Scene = SCENES[name]!;

  // The clock: held by the script while it plays, then stopped (a still) or let run.
  let held: number | null = STILL_AT;
  const started = performance.now();
  const now = () => held ?? STILL_AT + (performance.now() - started);

  const inner = createDemoShell();
  const base = await inner.getState();
  inner.set({
    dark: options.dark,
    panelAnchor: options.anchor,
    muteHotkeyActive: true,
    settings: { ...base.settings, language: options.language },
  });
  if (scene.shell) inner.set(scene.shell(await inner.getState()));
  const shell = options.shell ? options.shell(inner) : inner;

  const timeline = new Timeline();
  let controller: (onCue: Parameters<NonNullable<AppOptions["controller"]>>[0]) => CallController;
  let sceneCall: SceneCall | null = null;
  if (scene.story) {
    controller = (onCue) => new DemoCall({ onCue, autoApproveMs: 7000, autoEnd: true, now });
  } else {
    const call = new SceneCall(now, options.onStart && ((request) => options.onStart?.(request.session)));
    sceneCall = call;
    if (scene.script || options.more) {
      const stage = new Stage(call, STILL_AT);
      scene.script?.(stage);
      options.more?.(stage);
      stage.play(timeline, (at) => {
        held = at;
      });
    }
    controller = () => call;
  }
  held = frozen ? STILL_AT : null;

  // The form the scene starts in, set the way the person's own choice is: it holds without storage too.
  writeFolded(scene.folded ?? false);
  const app = new SceneApp(
    { shell, controller, now, cues: silent },
    { sessions: scene.sessions ?? DEFAULT_SESSIONS, devices: scene.devices ?? DEFAULT_DEVICES },
  );
  const recent: Record<string, RecentCall> = {};
  for (const [session, entry] of Object.entries(scene.recent ?? {})) {
    const { endedAgo, ...rest } = entry;
    recent[session] = { ...rest, endedAt: now() - endedAgo * 1000 };
  }
  app.recent.value = recent;
  await app.init();

  let alive = true;
  let loop: ReturnType<typeof setTimeout> | undefined;
  const leave = () => {
    alive = false;
    clearTimeout(loop);
    render(null, host);
    app.dispose();
  };

  const panel = <Panel app={app} now={now} timeline={timeline} still={frozen} />;
  render(options.frame ? options.frame(panel) : panel, host);

  if (scene.story && !frozen) {
    if (options.startWith) void app.startCall(options.startWith);
    // Picker, call, the end, and round again.
    const round = () => {
      if (!alive) return;
      const phase = app.call.value.phase;
      if (phase === "idle") void app.startCall("main");
      else if (phase === "ended" || phase === "failed") app.dismiss();
      loop = setTimeout(round, phase === "idle" ? 1000 : phase === "ended" ? 2600 : 6000);
    };
    loop = setTimeout(round, 2600);
  }

  const settle = async (): Promise<boolean> => {
    await document.fonts.ready;
    await frame();
    const root = host.querySelector<HTMLElement>("[data-panel]");
    if (alive && root && sceneCall && scene.after) scene.after({ root, call: sceneCall });
    await frame();
    await frame();
    return alive;
  };

  return { app, shell, now, ready: settle(), leave };
}

function frame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}
