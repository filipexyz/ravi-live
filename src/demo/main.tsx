import type { ComponentChildren } from "preact";
import type { App } from "../renderer/lib/app.js";
import type { Language, PanelAnchor } from "../shared/shell.js";
import { SheetText, TermText } from "./backdrop.js";
import { mountPanelScene } from "./mount-panel.js";
import { SCENES } from "./scenes.js";
import type { DemoShell } from "./shell.js";
import "../renderer/styles/fonts.css";
import "../renderer/styles/tokens.css";
import "./demo.css";

/**
 * The real panel on a page, driven by scenes. The address says what to show:
 * `?theme=dark|light&lang=pt-BR|en&anchor=top|bottom&freeze=1#scene=<name>`.
 */

declare global {
  interface Window {
    __raviApp?: App;
    /** The stand-in shell of the scene on the page: a test hides the panel or changes what the shell says. */
    __raviShell?: DemoShell;
  }
}

const params = new URLSearchParams(location.search);
const systemDark = window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? true;
const dark = params.has("theme") ? params.get("theme") !== "light" : systemDark;
const language: Language = params.get("lang") === "en" ? "en" : "pt-BR";
const anchor: PanelAnchor = params.get("anchor") === "bottom" ? "bottom" : "top";
const frozen = params.get("freeze") === "1";

window.__scenes = Object.keys(SCENES);
window.__sceneReady = false;

const host = document.getElementById("demo")!;
let leave: (() => void) | null = null;

function sceneName(): string {
  const name = /scene=([\w-]+)/.exec(location.hash)?.[1] ?? "";
  return name in SCENES ? name : "story";
}

async function show(name: string): Promise<void> {
  window.__sceneReady = false;
  leave?.();
  leave = null;
  const mount = await mountPanelScene(host, name, {
    dark,
    language,
    anchor,
    frozen,
    frame: (panel) => <Page scene={name} panel={panel} />,
  });
  window.__raviApp = mount.app;
  window.__raviShell = mount.shell;
  leave = mount.leave;
  if (await mount.ready) window.__sceneReady = true;
}

function Page({ scene, panel }: { scene: string; panel: ComponentChildren }) {
  const link = (name: string) => `${location.pathname}${location.search}#scene=${name}`;
  const variant = (change: Record<string, string>) => {
    const next = new URLSearchParams(location.search);
    for (const [key, value] of Object.entries(change)) next.set(key, value);
    return `${location.pathname}?${next.toString()}${location.hash}`;
  };
  return (
    <div class="desk" data-anchor={anchor}>
      <div class="sheet" aria-hidden="true">
        <SheetText />
      </div>
      <div class="term" aria-hidden="true">
        <TermText />
      </div>
      <div class="slot">{panel}</div>
      <nav class="switch" aria-label="Cenas">
        {window.__scenes.map((name) => (
          <a key={name} href={link(name)} aria-current={name === scene ? "true" : undefined}>
            {name}
          </a>
        ))}
        <hr />
        <a href={variant({ theme: dark ? "light" : "dark" })}>{dark ? "claro" : "escuro"}</a>
        <a href={variant({ lang: language === "en" ? "pt-BR" : "en" })}>
          {language === "en" ? "português" : "english"}
        </a>
        <a href={variant({ anchor: anchor === "top" ? "bottom" : "top" })}>
          {anchor === "top" ? "preso embaixo" : "preso em cima"}
        </a>
        <a href={variant({ freeze: frozen ? "0" : "1" })}>{frozen ? "soltar o relógio" : "parar o relógio"}</a>
      </nav>
    </div>
  );
}

window.addEventListener("hashchange", () => void show(sceneName()));
void show(sceneName());
