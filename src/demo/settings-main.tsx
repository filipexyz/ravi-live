import { render } from "preact";
import { SettingsWindow } from "../renderer/settings/SettingsWindow.js";
import type { Language } from "../shared/shell.js";
import "../renderer/styles/fonts.css";
import "../renderer/styles/tokens.css";
import "./settings-demo.css";
import { createSceneShell, SETTINGS_SCENES, type Stage, sceneDevices } from "./settings-scenes.js";

/**
 * The settings window on the web: the real window, a stand-in shell, one scene per state.
 *
 *   settings.html?theme=dark|light&lang=pt-BR|en&freeze=1#scene=<name>
 *
 * `window.__scenes` lists the scenes; `window.__sceneReady` turns true once the scene is on
 * screen and settled.
 */
declare global {
  interface Window {
    __scenes?: string[];
    __sceneReady?: boolean;
  }
}

const query = new URLSearchParams(window.location.search);
const theme = query.get("theme");
const dark = theme ? theme === "dark" : (window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false);
const language: Language = query.get("lang") === "en" ? "en" : "pt-BR";
// A frozen page always shows the same day, so two pictures of one scene are the same picture.
const FROZEN_AT = Date.UTC(2026, 11, 3, 14, 5);
const now = query.get("freeze") === "1" ? () => FROZEN_AT : () => Date.now();

const names = Object.keys(SETTINGS_SCENES);
window.__scenes = names;
document.documentElement.dataset.theme = dark ? "dark" : "light";
document.documentElement.lang = language;

const root = document.getElementById("root")!;

function sceneName(): string {
  const wanted = new URLSearchParams(window.location.hash.replace(/^#/, "")).get("scene") ?? "";
  return wanted in SETTINGS_SCENES ? wanted : "unpaired";
}

const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

function stageOn(page: HTMLElement): Stage {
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
      input.focus();
      input.value = text;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await frame();
    },
    async click(selector) {
      await until((panel) => panel.querySelector(selector) !== null);
      // A real click takes the keyboard away from the field that had it.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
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

let run = 0;

async function show(): Promise<void> {
  const mine = ++run;
  window.__sceneReady = false;
  const name = sceneName();
  const scene = SETTINGS_SCENES[name]!;
  const shell = await createSceneShell(scene, { dark, language, now });
  if (mine !== run) return;
  render(
    <div class="backdrop">
      <div class="window">
        <div class="lights" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
        <SettingsWindow
          key={`${name}:${mine}`}
          shell={shell}
          tab={scene.tab}
          devices={sceneDevices(scene, shell)}
          now={now}
        />
      </div>
      <nav class="scenes" aria-label="Scenes">
        {names.map((scene) => (
          <a key={scene} href={`#scene=${scene}`} aria-current={scene === name}>
            {scene}
          </a>
        ))}
      </nav>
    </div>,
    root,
  );
  const stage = stageOn(root);
  try {
    await stage.until((panel) => panel.querySelector(".part") !== null);
    await scene.play?.(stage);
  } catch (error) {
    console.error(error);
  }
  await document.fonts.ready;
  await frame();
  await frame();
  if (mine === run) window.__sceneReady = true;
}

window.addEventListener("hashchange", () => void show());
void show();
