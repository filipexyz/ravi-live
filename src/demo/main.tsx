import { type ComponentChildren, render } from "preact";
import type { CallController } from "../core/controller.js";
import { DemoCall } from "../core/demo.js";
import { App, type AppOptions, type RecentCall, type SessionList } from "../renderer/lib/app.js";
import type { CuePlayer } from "../renderer/lib/cues.js";
import type { AudioDevices } from "../renderer/lib/devices.js";
import { Panel } from "../renderer/panel/Panel.js";
import { FOLDED_KEY } from "../renderer/panel/use.js";
import type { Language, PanelAnchor } from "../shared/shell.js";
import { SceneCall } from "./scene-call.js";
import { DEFAULT_DEVICES, DEFAULT_SESSIONS, SCENES, type Scene, Stage, Timeline } from "./scenes.js";
import { createDemoShell } from "./shell.js";
import "../renderer/styles/fonts.css";
import "../renderer/styles/tokens.css";
import "./demo.css";

/**
 * The real panel on a page, driven by scenes. The address says what to show:
 * `?theme=dark|light&lang=pt-BR|en&anchor=top|bottom&freeze=1#scene=<name>`.
 */

declare global {
  interface Window {
    __scenes: string[];
    __sceneReady: boolean;
    __raviApp?: App;
  }
}

const params = new URLSearchParams(location.search);
const systemDark = window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? true;
const dark = params.has("theme") ? params.get("theme") !== "light" : systemDark;
const language: Language = params.get("lang") === "en" ? "en" : "pt-BR";
const anchor: PanelAnchor = params.get("anchor") === "bottom" ? "bottom" : "top";
const frozen = params.get("freeze") === "1";

/** A fixed moment, so a still frame is the same picture every time it is taken. */
const STILL_AT = Date.UTC(2026, 11, 3, 17, 19, 4);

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
  const scene: Scene = SCENES[name]!;

  // The clock: held by the script while it plays, then stopped (a still) or let run.
  let held: number | null = STILL_AT;
  const started = performance.now();
  const now = () => held ?? STILL_AT + (performance.now() - started);

  const shell = createDemoShell();
  const base = await shell.getState();
  shell.set({ dark, panelAnchor: anchor, muteHotkeyActive: true, settings: { ...base.settings, language } });
  if (scene.shell) shell.set(scene.shell(await shell.getState()));

  const timeline = new Timeline();
  let controller: (onCue: Parameters<NonNullable<AppOptions["controller"]>>[0]) => CallController;
  let sceneCall: SceneCall | null = null;
  if (scene.story) {
    controller = (onCue) => new DemoCall({ onCue, autoApproveMs: 7000, autoEnd: true, now });
  } else {
    const call = new SceneCall(now);
    sceneCall = call;
    if (scene.script) {
      const stage = new Stage(call, STILL_AT);
      scene.script(stage);
      stage.play(timeline, (at) => {
        held = at;
      });
    }
    controller = () => call;
  }
  held = frozen ? STILL_AT : null;

  try {
    localStorage.setItem(FOLDED_KEY, scene.folded ? "true" : "false");
  } catch {
    // Without storage the panel simply starts unfolded.
  }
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
  window.__raviApp = app;

  let alive = true;
  let loop: ReturnType<typeof setTimeout> | undefined;
  leave = () => {
    alive = false;
    clearTimeout(loop);
    render(null, host);
    app.dispose();
  };

  render(<Page scene={name} panel={<Panel app={app} now={now} timeline={timeline} still={frozen} />} />, host);

  if (scene.story && !frozen) {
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

  await document.fonts.ready;
  await frame();
  const panel = host.querySelector<HTMLElement>("[data-panel]");
  if (panel && sceneCall && scene.after) scene.after({ root: panel, call: sceneCall });
  await frame();
  await frame();
  if (alive) window.__sceneReady = true;
}

function frame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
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
        <b>Contrato de prestação de serviços · Convit</b>
        <p>
          Cláusula 4ª. Os serviços serão prestados de segunda a sexta, das 9h às 18h, e as horas excedentes serão
          apuradas no dia 10 do mês seguinte ao da prestação, com base na média dos doze meses anteriores.
        </p>
        <p>
          Cláusula 5ª. As notas fiscais serão emitidas todo dia 1º e enviadas à contratante até as 18h do mesmo dia;
          atrasos na emissão não contam para o prazo da cláusula 7ª, parágrafo único.
        </p>
        <p>
          Cláusula 6ª. A contratada responde pela guarda dos dados recebidos e não os repassa a terceiros sem pedido
          escrito, salvo ordem judicial, antes do início do trabalho ou depois do seu fim.
        </p>
        <p>
          Cláusula 7ª. O pagamento será feito em até dez dias corridos do recebimento da nota, por transferência para a
          conta indicada no anexo II deste contrato.
        </p>
      </div>
      <div class="term" aria-hidden="true">
        <span class="dim">luis@estudio automacoes % </span>bun test agenda{"\n"}
        <span class="ok">✓</span> agenda &gt; lista a semana [2.1ms]{"\n"}
        <span class="ok">✓</span> agenda &gt; junta duplicados [0.8ms]{"\n"}
        <span class="ok">✓</span> agenda &gt; respeita o fuso [1.4ms]{"\n"}
        {"\n"} 3 pass{"\n"} 0 fail{"\n"} Ran 3 tests across 1 file. [48ms]{"\n"}
        {"\n"}
        <span class="dim">luis@estudio automacoes % </span>git status --short{"\n"} M src/agenda/semana.ts{"\n"} M
        src/agenda/semana.test.ts{"\n"}?? notas/quinta.md{"\n"}
        {"\n"}
        <span class="dim">luis@estudio automacoes % </span>git log --oneline -4{"\n"}9f3a1c2 agenda: junta eventos
        duplicados{"\n"}71be0d4 agenda: fuso de São Paulo{"\n"}c04e77a notas da reunião de quinta{"\n"}2a9d5f0 contrato
        v3 da Convit{"\n"}
        {"\n"}
        <span class="dim">luis@estudio automacoes % </span>▍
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
