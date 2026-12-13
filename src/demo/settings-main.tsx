import type { Language } from "../shared/shell.js";
import "../renderer/styles/fonts.css";
import "../renderer/styles/tokens.css";
import "./settings-demo.css";
import { mountSettingsScene } from "./mount-settings.js";
import { SETTINGS_SCENES } from "./settings-scenes.js";

/**
 * The settings window on the web: the real window, a stand-in shell, one scene per state.
 *
 *   settings.html?theme=dark|light&lang=pt-BR|en&freeze=1#scene=<name>
 *
 * `window.__scenes` lists the scenes; `window.__sceneReady` turns true once the scene is on
 * screen and settled.
 */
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

let run = 0;

async function show(): Promise<void> {
  const mine = ++run;
  window.__sceneReady = false;
  const name = sceneName();
  const mount = await mountSettingsScene(root, name, {
    setup: { dark, language, now },
    wanted: () => mine === run,
    frame: (settings) => (
      <div class="backdrop">
        <div class="window">
          <div class="lights" aria-hidden="true">
            <i />
            <i />
            <i />
          </div>
          {settings}
        </div>
        <nav class="scenes" aria-label="Scenes">
          {names.map((scene) => (
            <a key={scene} href={`#scene=${scene}`} aria-current={scene === name}>
              {scene}
            </a>
          ))}
        </nav>
      </div>
    ),
  });
  if (mount && (await mount.ready)) window.__sceneReady = true;
}

window.addEventListener("hashchange", () => void show());
void show();
