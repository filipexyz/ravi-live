import { DEMO_APPROVAL, DEMO_REQUEST_1, DEMO_REQUEST_2, DEMO_RESULT_1, DEMO_RESULT_2 } from "../core/demo.js";
import type { CallAction } from "../core/reduce.js";
import { DEMO_DEVICES, DEMO_SESSIONS, type RecentCall, type SessionList } from "../renderer/lib/app.js";
import type { AudioDevices } from "../renderer/lib/devices.js";
import type { SessionTarget } from "../renderer/lib/voice.js";
import { Timeline } from "../renderer/panel/timeline.js";
import type { ShellState } from "../shared/shell.js";
import type { SceneCall } from "./scene-call.js";

/**
 * Every state of the panel, as a scene. A scene is a script: what happened in the call and when,
 * counted in seconds before "now" (negative numbers). The script is played through the real
 * reducer on a clock of its own, so the still frame has the history a real call would have left:
 * captions of the right age, tools with their durations, thirty seconds of levels on the strips.
 */

const SECOND = 1000;

export class Stage {
  private readonly steps: Array<{ at: number; order: number; run: () => void }> = [];

  constructor(
    readonly call: SceneCall,
    /** The moment the scene is looked at. */
    readonly now: number,
  ) {}

  /** Something happens `seconds` from now (negative: it already did). */
  at(seconds: number, run: () => void): this {
    this.steps.push({ at: this.now + seconds * SECOND, order: this.steps.length, run });
    return this;
  }

  action(seconds: number, action: CallAction | ((at: number) => CallAction)): this {
    return this.at(seconds, () => {
      this.call.dispatch(typeof action === "function" ? action(this.now + seconds * SECOND) : action);
    });
  }

  event(seconds: number, type: string, data: Record<string, unknown>): this {
    return this.at(seconds, () => this.call.emit(type, data));
  }

  /** The call opens and goes live: the four steps a real one takes. */
  open(seconds: number, session = "main"): this {
    const at = this.now + seconds * SECOND;
    return this.at(seconds - 2.2, () => this.call.dispatch({ type: "start", session, at: at - 2200 }))
      .action(seconds - 1.55, { type: "step", step: "offer" })
      .action(seconds - 1.2, { type: "step", step: "server" })
      .at(seconds - 0.5, () => {
        this.call.dispatch({ type: "opened", callId: "call_demo", profileId: "default", lastSeq: 0, at });
        this.call.dispatch({ type: "limits", limits: { maxCallMinutes: 30, maxCallCostUsd: 2, maxDailyCostUsd: 10 } });
        this.call.emit("call.snapshot", {
          call: { usage: { engineSeconds: 0, estimatedCostUsd: 0 } },
          openApprovals: [],
        });
        this.call.dispatch({ type: "step", step: "media" });
      })
      .action(seconds, { type: "live" });
  }

  /** The person speaks for a while; the transcript arrives after, whole. */
  you(seconds: number, duration: number, text?: string, turnId?: string): this {
    this.call.youSpeak(this.now + seconds * SECOND, this.now + (seconds + duration) * SECOND);
    if (text) this.event(seconds + duration + 0.35, "user.transcript", { text, ...(turnId ? { turnId } : {}) });
    return this;
  }

  /** Ravi speaks; the caption arrives a little after the voice starts. */
  ravi(seconds: number, duration: number, text?: string): this {
    this.call.raviSpeaks(this.now + seconds * SECOND, this.now + (seconds + duration) * SECOND);
    if (text) this.event(seconds + 0.45, "agent.transcript", { text, source: "live" });
    return this;
  }

  /** A tool the session ran from start to end. */
  tool(seconds: number, duration: number, turnId: string, name: string): this {
    return this.event(seconds, "work.tool", { turnId, phase: "started", name }).event(seconds + duration, "work.tool", {
      turnId,
      phase: "completed",
      name,
    });
  }

  usage(seconds: number, engineSeconds: number, estimatedCostUsd: number): this {
    return this.event(seconds, "usage", { engineSeconds, estimatedCostUsd });
  }

  /**
   * Runs the script up to now. The last half minute goes through the timeline frame by frame, as
   * the panel would have seen it; what came before only needs to have happened.
   */
  play(timeline: Timeline, setClock: (at: number) => void): void {
    const steps = this.steps.filter((step) => step.at <= this.now).sort((a, b) => a.at - b.at || a.order - b.order);
    const watched = this.now - 31 * SECOND;
    let next = 0;
    const runUntil = (limit: number) => {
      while (next < steps.length && steps[next]!.at <= limit) {
        const step = steps[next++]!;
        setClock(step.at);
        step.run();
        timeline.note(step.at, this.call.view);
      }
    };
    runUntil(watched);
    for (let at = watched; at <= this.now; at += 50) {
      runUntil(at);
      setClock(at);
      timeline.frame(at, this.call.levels(), this.call.view);
    }
    runUntil(this.now);
    setClock(this.now);
    timeline.note(this.now, this.call.view);
  }
}

export interface SceneContext {
  root: HTMLElement;
  call: SceneCall;
}

export interface Scene {
  /** Changes to what the stand-in shell reports. */
  shell?: (state: ShellState) => Partial<ShellState>;
  sessions?: SessionList;
  devices?: AudioDevices;
  /** What this Mac remembers of earlier calls; `endedAgo` in seconds. */
  recent?: Record<string, Omit<RecentCall, "endedAt"> & { endedAgo: number }>;
  script?: (stage: Stage) => void;
  /** Starts folded. */
  folded?: boolean;
  /** Once the panel is on screen: a click, or one more event for the panel to see happen. */
  after?: (context: SceneContext) => void;
  /** The looping story: a scripted call that plays by itself. */
  story?: boolean;
}

// ---------------------------------------------------------------------------
// Sample content
// ---------------------------------------------------------------------------

const READY: SessionList = { status: "ready", items: DEMO_SESSIONS, total: DEMO_SESSIONS.length };

const RECENT: Scene["recent"] = {
  main: { endedAgo: 26 * 3600, durationSeconds: 724, costUsd: 0.6, leftRunning: 0 },
  "luis-dm": { endedAgo: 4 * 86_400, durationSeconds: 190, costUsd: 0.16, leftRunning: 0 },
  "convit-omie": { endedAgo: 38 * 60, durationSeconds: 412, costUsd: 0.34, leftRunning: 1 },
};

const MANY_SESSIONS: SessionTarget[] = [
  { name: "main", agentId: "main", activeCalls: 0 },
  { name: "financeiro-conciliacao-omie-2026", agentId: "financeiro", activeCalls: 0 },
  { name: "luis-dm", agentId: "main", activeCalls: 0 },
  { name: "casa", agentId: "casa", activeCalls: 1 },
  { name: "convit-omie", agentId: "convit", activeCalls: 0 },
  { name: "convit-contratos-revisao", agentId: "convit", activeCalls: 0 },
  { name: "estudio-agenda", agentId: "estudio", activeCalls: 0 },
  { name: "estudio-orcamentos-clientes", agentId: "estudio", activeCalls: 0 },
  { name: "familia", agentId: "casa", activeCalls: 0 },
  { name: "viagem-lisboa-marco", agentId: "main", activeCalls: 0 },
  { name: "dev-ravi", agentId: "dev", activeCalls: 0 },
  { name: "suporte-plantao-fim-de-semana", agentId: "suporte", activeCalls: 0 },
];

const LONG_SESSION = "financeiro-conciliacao-omie-2026";
const LONG_DEVICE = "Scarlett 18i20 USB (3rd Gen) Analogue 1+2";

const STRESS_DEVICES: AudioDevices = {
  mics: [
    { id: "default", label: "MacBook Pro Microphone", isDefault: true },
    { id: "mic-builtin", label: "MacBook Pro Microphone", isDefault: false },
    { id: "mic-scarlett", label: LONG_DEVICE, isDefault: false },
    { id: "mic-airpods", label: "AirPods Pro", isDefault: false },
    { id: "mic-studio", label: "Studio Display Microphone", isDefault: false },
    { id: "mic-iphone", label: "iPhone de Luís (Microfone de Continuidade)", isDefault: false },
    { id: "mic-loopback", label: "Loopback Audio 2", isDefault: false },
    { id: "mic-zoom", label: "ZoomAudioDevice", isDefault: false },
  ],
  outputs: [
    { id: "default", label: "RC-505mk2", isDefault: true },
    { id: "out-rc505", label: "RC-505mk2", isDefault: false },
    { id: "out-scarlett", label: LONG_DEVICE, isDefault: false },
    { id: "out-speakers", label: "MacBook Pro Speakers", isDefault: false },
    { id: "out-airpods", label: "AirPods Pro", isDefault: false },
  ],
};

const STRESS_COMMAND = [
  "cd ~/ravi/financeiro && \\",
  "  git fetch origin && git checkout -B conciliacao/2026-11 origin/main && \\",
  "  python3 scripts/conciliar.py --origem omie --destino planilhas/2026-11.xlsx \\",
  '    --contas "Itaú PJ 4471-2,Nubank PJ,Caixa Tesouraria" --periodo 2026-11-01:2026-11-30 \\',
  "    --tolerancia 0.05 --moeda BRL --gravar && \\",
  "  rm -rf ./tmp/conciliacao-* ./cache/omie/*.json && \\",
  '  git add -A && git commit -m "Conciliação de novembro: 214 lançamentos, 3 divergências" && \\',
  "  git push --force-with-lease origin conciliacao/2026-11 && \\",
  '  ravi sessions send financeiro "Conciliação de novembro publicada para revisão"',
].join("\n");

const STRESS_RESULT = [
  "Conciliação de novembro de 2026, contas da Convit no Omie:",
  ...Array.from({ length: 19 }, (_, index) => {
    const day = String(index + 2).padStart(2, "0");
    return `• ${day}/11 NF ${4100 + index * 7} ${["Papelaria Central", "AWS Brasil", "Aluguel Pinheiros", "Contabilidade Souza"][index % 4]}, R$ ${(1240 + index * 386.5).toFixed(2).replace(".", ",")}: conferido`;
  }),
  "",
  "Divergências que precisam de você:",
  "- 07/11 NF 4135, AWS Brasil: o extrato do Itaú mostra R$ 3.172,50 e o Omie R$ 3.127,50. Parece inversão de dígitos no lançamento.",
  "- 14/11 boleto sem nota: R$ 890,00 para “M. Duarte Consultoria”. Não achei NF nem contrato em Documentos/Convit.",
  "- 22/11 NF 4240 lançada duas vezes no Omie (ids 99817 e 99818).",
  "",
  "O que eu fiz:",
  "- Gravei a planilha em planilhas/2026-11.xlsx, com uma aba por conta.",
  "- Abri a branch conciliacao/2026-11 com os ajustes e deixei o commit pronto, sem publicar.",
  "- Marquei as três divergências com a etiqueta “revisar” no Omie.",
  "",
  "O que falta:",
  "- Você decidir se a NF 4135 é corrigida no Omie ou contestada com a AWS.",
  "- A Marina confirmar se o boleto de 14/11 é dela.",
  "- Apagar um dos lançamentos duplicados de 22/11: preciso da sua permissão para isso.",
  "",
  "Os arquivos estão em ~/ravi/financeiro/planilhas e o resumo em ~/ravi/financeiro/relatorios/2026-11-conciliacao-resumo-executivo-para-a-diretoria.md.",
  "Tempo total: 6 min 40 s, 43 passos.",
].join("\n");

const LIMITS_CALL = (s: Stage) => {
  s.usage(-1, 12, 0.03);
};

/** The brief's first request, up to the moment its work is running. Returns when it started. */
function askAboutThursday(s: Stage, at: number): number {
  s.you(at, 2.3, DEMO_REQUEST_1, "t1");
  const heard = at + 2.65;
  s.event(heard, "work.state", { turnId: "t1", state: "queued" });
  s.event(heard, "turn.accepted", {
    turnId: "t1",
    sessionName: s.call.view.session || "main",
    text: "O que eu tenho na quinta?",
  });
  s.ravi(heard + 0.3, 1.7, "Deixa eu olhar tua agenda.");
  const running = heard + 0.8;
  s.event(running, "work.state", { turnId: "t1", state: "running" });
  return running;
}

/** The whole first turn, done `end` seconds from now, and the second one handed over. */
function thursdayDone(s: Stage, start: number, end: number): void {
  const running = askAboutThursday(s, start);
  s.tool(running + 0.5, 3, "t1", "mcp__calendar__list_events");
  s.tool(running + 3.7, 1, "t1", "Read");
  s.tool(running + 4.9, end - running - 5.4, "t1", "mcp__whatsapp__search");
  s.you(end - 9, 2.4, DEMO_REQUEST_2, "t2");
  s.event(end - 6.2, "work.state", { turnId: "t2", state: "queued" });
  s.event(end, "work.state", { turnId: "t1", state: "done" });
  s.event(end, "turn.completed", {
    turnId: "t1",
    spokenText: "Quinta tu tens três compromissos.",
    fullText: DEMO_RESULT_1,
    delivery: "speak",
  });
  s.ravi(end + 0.3, 2, "Quinta tu tens três compromissos.");
}

/** The second turn, up to the request for permission. `asked` is when the request arrives. */
function confirmWithMarina(s: Stage, start: number, asked: number, text = DEMO_APPROVAL): void {
  s.event(start, "turn.accepted", { turnId: "t2", sessionName: "main", text: "Confirma com a Marina às três." });
  s.event(start, "work.state", { turnId: "t2", state: "running" });
  s.tool(start + 0.5, 1.1, "t2", "mcp__contacts__find");
  s.event(start + 1.8, "work.tool", { turnId: "t2", phase: "started", name: "mcp__whatsapp__send" });
  s.at(asked, () =>
    s.call.emit("turn.approval_requested", {
      approvalId: "ap_demo",
      version: 1,
      digest: "sha256:demo",
      text: `📋 *Permissão solicitada*\n\n${text}\n\n_Reaja com 👍 ou ❤️ pra aprovar, ou responda pra rejeitar._`,
      type: "permission",
      expiresAt: s.now + asked * SECOND + 300_000,
    }),
  );
}

const working = (s: Stage) => {
  s.open(-63);
  const running = askAboutThursday(s, -45.45);
  s.tool(running + 0.5, 3, "t1", "mcp__calendar__list_events");
  s.tool(running + 3.7, 1, "t1", "Read");
  s.event(-12, "work.tool", { turnId: "t1", phase: "started", name: "mcp__whatsapp__search" });
  // The person keeps talking while the session works; the second request waits its turn.
  s.you(-21, 2.4, DEMO_REQUEST_2, "t2");
  s.event(-18.2, "work.state", { turnId: "t2", state: "queued" });
  s.usage(-2, 19, 0.05);
};

const approval = (asked: number) => (s: Stage) => {
  const clock = asked - 52;
  s.open(clock);
  thursdayDone(s, clock + 6, asked - 8);
  confirmWithMarina(s, asked - 3.4, asked);
  s.usage(asked - 1, 31, 0.07);
};

const smallTalk = (s: Stage, at: number) => {
  s.you(at, 2.6, "Ravi, só um instante, a Marina está me ligando.");
  s.ravi(at + 3.2, 1.4, "Tudo bem, eu espero.");
};

// ---------------------------------------------------------------------------
// The scenes
// ---------------------------------------------------------------------------

export const SCENES: Record<string, Scene> = {
  story: { story: true, sessions: READY, recent: RECENT },

  picker: { sessions: READY, recent: RECENT },

  "not-paired": {
    shell: () => ({ pairing: { paired: false } }),
    sessions: { status: "failed", items: [], total: 0, failure: { code: "NOT_PAIRED" } },
  },

  "server-down": {
    sessions: {
      status: "failed",
      items: [],
      total: 0,
      failure: { code: "SERVER_UNREACHABLE", detail: "fetch failed" },
    },
  },

  connecting: {
    script: (s) => {
      s.action(-4.3, (at) => ({ type: "start", session: "main", at }))
        .action(-3.6, { type: "step", step: "offer" })
        .action(-2.2, { type: "step", step: "server" });
    },
  },

  listening: {
    script: (s) => {
      s.open(-14);
      LIMITS_CALL(s);
    },
  },

  "user-speaking": {
    script: (s) => {
      s.open(-21);
      s.you(-3.3, 600);
      s.usage(-2, 14, 0.03);
    },
  },

  "ravi-speaking": {
    script: (s) => {
      s.open(-27);
      // Frozen a little more than a second into Ravi's sentence.
      askAboutThursday(s, -4.15);
      s.usage(-1.6, 21, 0.04);
    },
  },

  working: { script: working },

  approval: { script: approval(-0.4) },

  "approval-armed": { script: approval(-29) },

  result: {
    script: (s) => {
      s.open(-132);
      thursdayDone(s, -119, -81);
      confirmWithMarina(s, -80, -77.5);
      s.action(-12, { type: "approval-sending", approvalId: "ap_demo", choice: "approve" });
      s.event(-11.5, "turn.approval_resolved", { approvalId: "ap_demo", decision: "approved" });
      s.event(-9.9, "work.tool", { turnId: "t2", phase: "completed", name: "mcp__whatsapp__send" });
      const spoken = "Pronto: a Marina confirmou, quinta às três na sala 2.";
      s.event(-2, "work.state", { turnId: "t2", state: "done" });
      s.event(-2, "turn.completed", { turnId: "t2", spokenText: spoken, fullText: DEMO_RESULT_2, delivery: "speak" });
      s.usage(-2, 104, 0.11);
      s.ravi(-1.6, 3.4, spoken);
    },
  },

  muted: {
    script: (s) => {
      s.open(-42);
      smallTalk(s, -26);
      s.action(-18, { type: "muted", muted: true });
      // Speaking into a muted microphone still shows on the strip.
      s.you(-9.5, 4.2);
      s.usage(-2, 30, 0.05);
    },
  },

  reconnecting: {
    script: (s) => {
      s.open(-185);
      const running = askAboutThursday(s, -67.45);
      s.tool(running + 0.5, 3, "t1", "mcp__calendar__list_events");
      s.tool(running + 3.7, 1, "t1", "Read");
      s.event(-34, "work.tool", { turnId: "t1", phase: "started", name: "mcp__whatsapp__search" });
      s.usage(-9, 160, 0.15);
      s.action(-8.5, { type: "link", link: "unstable" });
      // As the real call does it: the phase, then the link.
      s.action(-6, { type: "reconnecting" });
      s.action(-6, { type: "link", link: "lost" });
      s.action(-6, { type: "stream", up: false });
    },
  },

  "limit-warning": {
    script: (s) => {
      s.open(-1682);
      s.you(-17, 2.2, "Então fecha assim, obrigado.");
      s.ravi(-14, 2.1, "Fechado. Qualquer coisa é só chamar.");
      s.usage(-3, 1650, 1.41);
    },
  },

  ended: {
    script: (s) => {
      s.open(-724);
      thursdayDone(s, -76, -37);
      s.event(-36, "turn.accepted", { turnId: "t2", sessionName: "main", text: "Confirma com a Marina às três." });
      s.event(-36, "work.state", { turnId: "t2", state: "running" });
      s.tool(-35.5, 1.1, "t2", "mcp__contacts__find");
      s.event(-34, "work.tool", { turnId: "t2", phase: "started", name: "mcp__whatsapp__search" });
      s.usage(-2, 700, 0.6);
      s.action(0, (at) => ({ type: "ended-locally", reason: "ended", at, byYou: true }));
    },
  },

  "ended-limit": {
    script: (s) => {
      s.open(-1800);
      s.you(-40, 2.2, "Então fecha assim, obrigado.");
      s.ravi(-37, 2.1, "Fechado. Qualquer coisa é só chamar.");
      s.event(-0.2, "error", { code: "VOICE_LIMIT_REACHED", limit: "call_minutes" });
      s.event(0, "call.ended", { reason: "limit", usage: { engineSeconds: 1770, estimatedCostUsd: 1.52 } });
    },
  },

  "error-mic": {
    shell: () => ({ micPermission: "denied" }),
    script: (s) => {
      s.action(-1.2, (at) => ({ type: "start", session: "main", at }));
      s.action(0, (at) => ({ type: "failed", code: "MIC_DENIED", at }));
    },
  },

  "error-server": {
    script: (s) => {
      s.action(-6, (at) => ({ type: "start", session: "main", at }));
      s.action(-5.3, { type: "step", step: "offer" });
      s.action(-5, { type: "step", step: "server" });
      s.action(0, (at) => ({ type: "failed", code: "SERVER_UNREACHABLE", detail: "fetch failed", at }));
    },
  },

  folded: { script: working, folded: true },

  // Beyond the list: states the same design has to hold.

  "picker-loading": { sessions: { status: "loading", items: [], total: 0 } },

  "picker-empty": { sessions: { status: "ready", items: [], total: 0 } },

  "picker-mic-blocked": {
    shell: (state) => ({ micPermission: "denied", hotkeyActive: state.hotkeyActive }),
    sessions: READY,
    recent: RECENT,
  },

  "picker-unreadable": {
    shell: () => ({ pairing: { paired: true, unreadable: true } }),
    sessions: { status: "failed", items: [], total: 0, failure: { code: "KEY_INVALID" } },
  },

  "picker-many": {
    shell: () => ({ hotkeyActive: false }),
    sessions: { status: "ready", items: MANY_SESSIONS, total: 30 },
    devices: STRESS_DEVICES,
    recent: {
      ...RECENT,
      [LONG_SESSION]: { endedAgo: 3 * 3600, durationSeconds: 1790, costUsd: 1.47, leftRunning: 2 },
    },
  },

  "device-menu": {
    devices: STRESS_DEVICES,
    script: (s) => {
      s.open(-14);
      LIMITS_CALL(s);
    },
    after: ({ root }) => root.querySelector<HTMLElement>('[data-device="mic"]')?.click(),
  },

  unstable: {
    script: (s) => {
      s.open(-95);
      smallTalk(s, -20);
      s.usage(-4, 80, 0.08);
      s.action(-2.5, { type: "link", link: "unstable" });
    },
  },

  hushed: {
    script: (s) => {
      s.open(-58);
      s.you(-16, 2.3, "Me lê o contrato da Convit inteiro.");
      s.ravi(-12.8, 40, "Claro. Contrato de prestação de serviços entre Convit Tecnologia e Estúdio Automações.");
      s.action(-5, { type: "hushed", hushed: true });
      s.usage(-3, 50, 0.06);
    },
  },

  notice: {
    script: (s) => {
      s.open(-240);
      smallTalk(s, -30);
      s.usage(-4, 220, 0.2);
      s.action(-3, (at) => ({ type: "notice", code: "MIC_SWITCH_FAILED", at }));
    },
  },

  "cost-warning": {
    script: (s) => {
      s.open(-1450);
      s.you(-17, 2.2, "Então fecha assim, obrigado.");
      s.ravi(-14, 2.1, "Fechado. Qualquer coisa é só chamar.");
      s.usage(-3, 1430, 1.72);
    },
  },

  queued: {
    script: (s) => {
      s.open(-20);
      s.you(-3.6, 2.3, DEMO_REQUEST_1, "t1");
      s.event(-0.9, "work.state", { turnId: "t1", state: "queued" });
      s.usage(-1, 15, 0.03);
    },
  },

  "approval-sending": {
    script: approval(-29),
    after: ({ call }) => call.dispatch({ type: "approval-sending", approvalId: "ap_demo", choice: "approve" }),
  },

  "approval-resolved": {
    script: (s) => {
      approval(-29)(s);
      s.action(-0.2, { type: "approval-sending", approvalId: "ap_demo", choice: "approve" });
    },
    after: ({ call }) => call.emit("turn.approval_resolved", { approvalId: "ap_demo", decision: "approved" }),
  },

  "work-failed": {
    script: (s) => {
      s.open(-140);
      askAboutThursday(s, -128);
      s.tool(-122, 3, "t1", "mcp__calendar__list_events");
      s.usage(-4, 120, 0.12);
      // Three seconds ago: its mark is on the strip and its line still on the band.
      s.event(-3, "error", { code: "VOICE_TURN_TIMEOUT", turnId: "t1" });
      s.event(-3, "work.state", { turnId: "t1", state: "failed" });
    },
  },

  "folded-muted": {
    folded: true,
    script: (s) => {
      s.open(-42);
      smallTalk(s, -26);
      s.action(-18, { type: "muted", muted: true });
      s.usage(-2, 30, 0.05);
    },
  },

  "folded-speaking": {
    folded: true,
    script: (s) => {
      s.open(-21);
      smallTalk(s, -19);
      s.you(-3.3, 600);
      s.usage(-2, 14, 0.03);
    },
  },

  "folded-ravi": {
    folded: true,
    script: (s) => {
      s.open(-27);
      askAboutThursday(s, -4.15);
      s.usage(-1.6, 21, 0.04);
    },
  },

  "folded-reconnecting": {
    folded: true,
    script: (s) => {
      s.open(-95);
      smallTalk(s, -20);
      s.usage(-9, 80, 0.08);
      s.action(-8.5, { type: "link", link: "unstable" });
      s.action(-6, { type: "reconnecting" });
      s.action(-6, { type: "link", link: "lost" });
    },
  },

  // Three requests at once, with work running and another request queued behind it.
  requests: {
    script: (s) => {
      working(s);
      for (const [index, text] of [
        DEMO_APPROVAL,
        "Apagar a pasta build do projeto agenda",
        "Publicar o site",
      ].entries()) {
        s.at(-9 + index * 2, () =>
          s.call.emit("turn.approval_requested", {
            approvalId: `ap_${index + 1}`,
            version: 1,
            digest: `sha256:${index + 1}`,
            text: `📋 *Permissão solicitada*\n\n${text}`,
            type: "permission",
            expiresAt: s.now + (index * 2 - 9) * SECOND + (300 - index * 100) * SECOND,
          }),
        );
      }
    },
  },

  // The call ends with a request nobody answered: the session waits, it does not work.
  "ended-asking": {
    script: (s) => {
      approval(-29)(s);
      s.action(0, (at) => ({ type: "ended-locally", reason: "ended", at, byYou: true }));
    },
  },

  // A request still in the call's own queue is dropped by the server when the call ends.
  "ended-dropped": {
    script: (s) => {
      working(s);
      s.event(0, "call.ended", { reason: "daemon_restart", usage: { engineSeconds: 60, estimatedCostUsd: 0.05 } });
    },
  },

  "ended-server": {
    script: (s) => {
      s.open(-312);
      smallTalk(s, -60);
      s.event(0, "call.ended", { reason: "daemon_restart", usage: { engineSeconds: 300, estimatedCostUsd: 0.27 } });
    },
  },

  "error-key": {
    script: (s) => {
      s.action(-2, (at) => ({ type: "start", session: "main", at }));
      s.action(0, (at) => ({ type: "failed", code: "KEY_EXPIRED", at }));
    },
  },

  "error-engine": {
    script: (s) => {
      s.action(-2, (at) => ({ type: "start", session: "main", at }));
      s.action(0, (at) => ({ type: "failed", code: "ENGINE_NOT_READY", detail: "503", at }));
    },
  },

  // Stress: the longest names and the largest contents the design has to survive.

  "stress-call": {
    shell: (state) => ({
      muteHotkeyActive: true,
      settings: {
        ...state.settings,
        micId: "mic-scarlett",
        micLabel: LONG_DEVICE,
        outputId: "out-scarlett",
        outputLabel: LONG_DEVICE,
      },
    }),
    sessions: { status: "ready", items: MANY_SESSIONS, total: 30 },
    devices: STRESS_DEVICES,
    script: (s) => {
      s.open(-1450, LONG_SESSION);
      s.you(
        -70,
        5,
        "Concilia as notas de novembro da Convit no Omie, publica a branch e avisa a sessão do financeiro quando acabar.",
        "t1",
      );
      s.event(-64.6, "work.state", { turnId: "t1", state: "queued" });
      s.event(-64.6, "turn.accepted", {
        turnId: "t1",
        sessionName: LONG_SESSION,
        text: "Concilia as notas de novembro da Convit no Omie, publica a branch e avisa a sessão do financeiro quando acabar.",
      });
      s.event(-64, "work.state", { turnId: "t1", state: "running" });
      s.tool(-63, 4, "t1", "mcp__omie__listar_contas_a_pagar");
      s.tool(-58, 2, "t1", "Read");
      s.tool(-55, 3, "t1", "Grep");
      s.tool(-51, 6, "t1", "mcp__sheets__write_range");
      s.event(-44, "work.tool", {
        turnId: "t1",
        phase: "started",
        name: "mcp__ravi_financeiro_conciliacao__executar_conciliacao_bancaria_completa",
      });
      s.at(-31, () =>
        s.call.emit("turn.approval_requested", {
          approvalId: "ap_stress",
          version: 3,
          digest: "sha256:stress",
          text: `📋 *Permissão solicitada*\n\n${STRESS_COMMAND}\n\n_Reaja com 👍 ou ❤️ pra aprovar, ou responda pra rejeitar._`,
          type: "permission",
          expiresAt: s.now - 31 * SECOND + 300_000,
        }),
      );
      s.you(-24, 3, "E depois me manda o resumo por e-mail, com cópia para a Marina e para o contador.", "t2");
      s.event(-20.5, "work.state", { turnId: "t2", state: "queued" });
      s.action(-12, { type: "muted", muted: true });
      s.usage(-3, 1430, 1.72);
    },
  },

  "stress-result": {
    shell: (state) => ({
      settings: {
        ...state.settings,
        micId: "mic-scarlett",
        micLabel: LONG_DEVICE,
        outputId: "out-scarlett",
        outputLabel: LONG_DEVICE,
      },
    }),
    devices: STRESS_DEVICES,
    script: (s) => {
      s.open(-460, LONG_SESSION);
      s.you(-420, 5, "Concilia as notas de novembro da Convit no Omie.", "t1");
      s.event(-414.6, "work.state", { turnId: "t1", state: "queued" });
      s.event(-414.6, "turn.accepted", {
        turnId: "t1",
        sessionName: LONG_SESSION,
        text: "Concilia as notas de novembro da Convit no Omie.",
      });
      s.event(-414, "work.state", { turnId: "t1", state: "running" });
      s.tool(-413, 30, "t1", "mcp__omie__listar_contas_a_pagar");
      s.tool(-380, 366, "t1", "Bash");
      const spoken =
        "A conciliação de novembro terminou: duzentos e catorze lançamentos conferidos e três divergências que precisam de você; o detalhe está na tela.";
      s.event(-14, "work.state", { turnId: "t1", state: "done" });
      s.event(-14, "turn.completed", { turnId: "t1", spokenText: spoken, fullText: STRESS_RESULT, delivery: "speak" });
      s.usage(-13, 440, 0.41);
      s.ravi(-13.6, 9, spoken);
    },
  },
};

/** The devices and sessions a scene shows when it does not bring its own. */
export const DEFAULT_DEVICES = DEMO_DEVICES;
export const DEFAULT_SESSIONS = READY;
export { Timeline };
