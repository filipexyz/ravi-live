import { type ComponentChildren, render } from "preact";
import { SettingsWindow } from "../renderer/settings/SettingsWindow.js";
import { createSceneShell, type SceneSetup, SETTINGS_SCENES, type Stage, sceneDevices } from "./settings-scenes.js";
import type { DemoShell } from "./shell.js";

/**
 * One scene of the settings window, put into an element of a page: the real window in front of a
 * stand-in shell whose answers are scripted, then the person's own moves played on it.
 */

export interface SettingsSceneOptions {
  /** The look, the language and the clock the scene starts with. */
  setup: SceneSetup;
  /** What the page draws around the window. Left out, the window is all the host holds. */
  frame?: (settings: ComponentChildren) => ComponentChildren;
  /** The stand-in shell before the window has it: a page may listen in, or answer in its place. */
  shell?: (shell: DemoShell) => DemoShell;
  /** The scene's moves leave the keyboard where the person had it on the page. */
  keepFocus?: boolean;
  /** False once the page wants another scene: this one must not paint over it. */
  wanted?: () => boolean;
}

export interface SettingsMount {
  shell: DemoShell;
  /** Settles once the scene is on screen and at rest: true if it is still the one wanted. */
  ready: Promise<boolean>;
  /** Takes the window off the page. */
  leave(): void;
}

export function isSettingsScene(name: string): boolean {
  return name in SETTINGS_SCENES;
}

const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

function stageOn(page: HTMLElement, keepFocus: boolean): Stage {
  const find = <T extends HTMLElement>(selector: string): T => {
    const element = page.querySelector<T>(selector);
    if (!element) throw new Error(`the scene looked for ${selector} and it is not there`);
    return element;
  };
  const until: Stage["until"] = async (check) => {
    const deadline = performance.now() + 4000;
    for (;;) {
      const panel = page.querySelector<HTMLElement>("[data-panel]");
      if (panel && check(panel)) return;
      if (performance.now() > deadline) throw new Error("the scene waited for something that never came");
      await frame();
    }
  };
  return {
    until,
    async type(selector, text) {
      await until((panel) => panel.querySelector(selector) !== null);
      const input = find<HTMLInputElement>(selector);
      if (!keepFocus) input.focus();
      input.value = text;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await frame();
    },
    async click(selector) {
      await until((panel) => panel.querySelector(selector) !== null);
      // A real click takes the keyboard away from the field that had it.
      if (!keepFocus && document.activeElement instanceof HTMLElement) document.activeElement.blur();
      find(selector).click();
      await frame();
    },
    press(selector, code, held = {}) {
      find(selector).dispatchEvent(
        new KeyboardEvent("keydown", {
          code,
          bubbles: true,
          cancelable: true,
          altKey: held.alt,
          shiftKey: held.shift,
          ctrlKey: held.ctrl,
          metaKey: held.meta,
        }),
      );
    },
  };
}

/** Each mount is a new window: the one before it is thrown away, state and all. */
let mounts = 0;

/** Nothing is drawn, and nothing comes back, when the page moved on while the shell was built. */
export async function mountSettingsScene(
  host: HTMLElement,
  name: string,
  options: SettingsSceneOptions,
): Promise<SettingsMount | null> {
  const wanted = options.wanted ?? (() => true);
  const scene = SETTINGS_SCENES[name]!;
  const inner = await createSceneShell(scene, options.setup);
  if (!wanted()) return null;
  const shell = options.shell ? options.shell(inner) : inner;
  const view = (
    <SettingsWindow
      key={`${name}:${++mounts}`}
      shell={shell}
      tab={scene.tab}
      devices={sceneDevices(scene, shell)}
      now={options.setup.now}
    />
  );
  render(options.frame ? options.frame(view) : view, host);

  const settle = async (): Promise<boolean> => {
    const stage = stageOn(host, options.keepFocus ?? false);
    try {
      await stage.until((panel) => panel.querySelector(".part") !== null);
      await scene.play?.(stage);
    } catch (error) {
      console.error(error);
    }
    await document.fonts.ready;
    await frame();
    await frame();
    return wanted();
  };

  return { shell, ready: settle(), leave: () => render(null, host) };
}
