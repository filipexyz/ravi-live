/**
 * Every word a person reads, in one place. Portuguese is the source; English mirrors it key by key
 * (the compiler refuses a missing or extra key). Nothing here names a vendor, a model or an engine.
 */

import { enSettings, ptSettings } from "./words-settings.js";

export type Language = "pt-BR" | "en";

/** The panel and the call. The settings window keeps its own words in `words-settings.ts`. */
const ptCall = {
  // Opening a call, one step at a time.
  "step.mic": "Pedindo o microfone",
  "step.offer": "Preparando o áudio",
  "step.server": "Chamando o Ravi",
  "step.media": "Conectando a voz",

  // Why a call did not open. `title` says what happened, `body` says what to do.
  "failure.MIC_DENIED.title": "O microfone está bloqueado para o Ravi",
  "failure.MIC_DENIED.body": "Libere em Ajustes do Sistema, Privacidade e Segurança, Microfone.",
  "failure.MIC_NOT_FOUND.title": "Nenhum microfone encontrado",
  "failure.MIC_NOT_FOUND.body": "Conecte um microfone e ligue de novo.",
  "failure.MIC_BUSY.title": "O microfone não abriu",
  "failure.MIC_BUSY.body": "Outro app pode estar usando. Feche-o ou escolha outro microfone.",
  "failure.MIC_TIMEOUT.title": "O pedido do microfone ficou sem resposta",
  "failure.MIC_TIMEOUT.body": "Responda ao aviso do macOS e ligue de novo.",
  "failure.NOT_PAIRED.title": "Este Mac ainda não está pareado",
  "failure.NOT_PAIRED.body": "Informe o endereço e a chave do seu Ravi.",
  "failure.SERVER_UNREACHABLE.title": "O Ravi não respondeu",
  "failure.SERVER_UNREACHABLE.body": "Confira se o servidor está no ar em {address}.",
  "failure.SERVER_RESTARTED.title": "O Ravi reiniciou enquanto a chamada abria",
  "failure.SERVER_RESTARTED.body": "Ligue de novo em instantes.",
  "failure.KEY_EXPIRED.title": "A chave deste Mac venceu",
  "failure.KEY_EXPIRED.body": "Chaves valem 30 dias. Gere outra no terminal e pareie de novo.",
  "failure.KEY_INVALID.title": "A chave deste Mac não vale mais",
  "failure.KEY_INVALID.body": "Ela foi revogada ou é de outro servidor. Pareie de novo.",
  "failure.SESSION_FORBIDDEN.title": "Este Mac não pode ligar para essa sessão",
  "failure.SESSION_FORBIDDEN.body": "A chave foi criada para outras sessões.",
  "failure.SESSION_NOT_FOUND.title": "Essa sessão não atende chamadas",
  "failure.SESSION_NOT_FOUND.body": "Ela pode ter sido apagada. Escolha outra.",
  "failure.ENGINE_NOT_READY.title": "A voz ao vivo não está configurada no servidor",
  "failure.ENGINE_NOT_READY.body": "No servidor, rode ravi voice engines check para ver o que falta.",
  "failure.LIMIT_REACHED.title": "O limite de gasto de hoje foi atingido",
  "failure.LIMIT_REACHED.body": "As chamadas voltam amanhã, ou aumente o limite no perfil de voz.",
  "failure.CALL_ACTIVE.title": "Já há uma chamada aberta nessa sessão",
  "failure.CALL_ACTIVE.body": "Encerre a outra chamada e ligue de novo.",
  "failure.PROFILE_FORBIDDEN.title": "O perfil de voz não está liberado para este Mac",
  "failure.PROFILE_FORBIDDEN.body": "Pareie de novo com um perfil permitido.",
  "failure.LIVE_REFUSED.title": "A voz ao vivo recusou a chamada",
  "failure.LIVE_REFUSED.body": "Ligue de novo. Se continuar, confira a configuração de voz no servidor.",
  "failure.MEDIA_FAILED.title": "O áudio não conectou",
  "failure.MEDIA_FAILED.body": "A chamada abriu, mas o som não passou. Confira a rede e ligue de novo.",
  "failure.CALL_DROPPED.title": "A chamada foi encerrada enquanto abria",
  "failure.CALL_DROPPED.body": "Ligue de novo.",
  "failure.UNKNOWN.title": "Não deu para ligar",
  "failure.UNKNOWN.body": "Ligue de novo. Se continuar, olhe o log do servidor.",

  // Why a call that was open is over.
  "end.ended": "Chamada encerrada",
  "end.limit": "A chamada chegou ao limite",
  "end.device_revoked": "A chave deste Mac foi revogada",
  "end.key_invalid": "A chave deste Mac não vale mais",
  "end.key_expired": "A chave deste Mac venceu",
  "end.daemon_restart": "O Ravi reiniciou e a chamada caiu",
  "end.engine_not_ready": "A voz ao vivo saiu do ar no servidor",
  "end.connect_failed": "A voz ao vivo recusou a chamada",
  "end.provider_closed": "A voz ao vivo fechou a chamada",
  "end.sideband_closed": "A voz ao vivo fechou a chamada",
  "end.connection_lost": "A conexão caiu e não voltou",
  "end.stream_closed": "O Ravi parou de responder",
  "end.other": "Chamada encerrada",

  // Things worth saying during a call that do not end it.
  "notice.AUDIO_BLOCKED": "O som do Ravi está bloqueado. Clique no painel para ouvir.",
  "notice.OUTPUT_FAILED": "Não deu para trocar a saída. O som segue na anterior.",
  "notice.MIC_LOST": "O microfone sumiu e nenhum outro abriu.",
  "notice.MIC_SWITCH_FAILED": "Esse microfone não abriu. A chamada segue no anterior.",
  "notice.VOICE_LIMIT_REACHED": "A chamada chegou ao limite e vai encerrar.",
  "notice.CANCEL_FAILED": "Não deu para cancelar o trabalho.",
  "notice.APPROVAL_GONE": "Esse pedido já foi respondido ou venceu.",
  "notice.APPROVAL_CHANGED": "O pedido mudou. Leia de novo antes de responder.",
  "notice.APPROVAL_FORBIDDEN": "Este Mac não pode responder a esse pedido.",
  "notice.APPROVAL_FAILED": "A resposta não chegou ao Ravi. Tente de novo.",
  "notice.LIMIT_TIME": "Faltam {time} para o limite da chamada.",
  "notice.LIMIT_COST": "A chamada está perto do limite de {limit}.",
  "notice.STREAM_DOWN": "Sem notícias da sessão. A conversa segue; o painel pode estar atrasado.",
  "notice.MUTED_SPEAKING": "Você está no mudo.",

  // What the session is doing, from the raw tool name.
  "tool.command": "Rodando um comando",
  "tool.read": "Lendo arquivos",
  "tool.edit": "Editando arquivos",
  "tool.search": "Procurando nos arquivos",
  "tool.web": "Buscando na web",
  "tool.page": "Mexendo em uma página",
  "tool.calendar": "Consultando a agenda",
  "tool.messages": "Nas mensagens",
  "tool.mail": "No e-mail",
  "tool.tasks": "Nas tarefas",
  "tool.contacts": "Nos contatos",
  "tool.data": "Consultando dados",
  "tool.media": "Trabalhando com mídia",
  "tool.helper": "Chamando um ajudante",
  "tool.plan": "Planejando",
  "tool.other": "Usando {name}",

  // Work the voice handed to the session.
  "work.queued": "Na fila",
  "work.running": "Trabalhando",
  "work.thinking": "Pensando",
  "work.done": "Pronto",
  "work.failed": "Não deu certo",
  "work.cancelled": "Cancelado",
  "work.timeout": "A sessão demorou demais e a voz desistiu de esperar",
  "work.continues": "O trabalho continua na sessão.",

  // Approvals. Always a tap, never a spoken yes.
  "approval.approve": "Aprovar",
  "approval.deny": "Negar",
  "approval.sending": "Enviando",
  "approval.approved": "Aprovado",
  "approval.rejected": "Negado",
  "approval.expired": "Venceu sem resposta",
  "approval.expires": "vence em {time}",

  // Controls.
  "action.call": "Ligar",
  "action.mute": "Mudo",
  "action.unmute": "Voltar o microfone",
  "action.hush": "Calar",
  "action.unhush": "Ouvir de novo",
  "action.cancel": "Cancelar trabalho",
  "action.hangup": "Encerrar",
  "action.retry": "Ligar de novo",
  "action.dismiss": "Fechar",
  "action.copy": "Copiar",
  "action.copied": "Copiado",
  "action.pair": "Parear este Mac",
  "action.openMicSettings": "Abrir Ajustes do Sistema",
  "action.openSettings": "Ajustes",
  "action.refresh": "Atualizar",

  // Link to the voice, in words.
  "link.connecting": "Conectando",
  "link.connected": "Ao vivo",
  "link.unstable": "Conexão instável",
  "link.lost": "Reconectando",

  "who.you": "Você",
  "who.ravi": "Ravi",
  "device.mic": "Microfone",
  "device.output": "Saída",
  "device.default": "Padrão do sistema",
  "sessions.empty": "Este Mac não tem nenhuma sessão liberada.",
  "sessions.loading": "Buscando as sessões",
  "sessions.busy": "em chamada",
  "summary.duration": "{time} de chamada",
  "summary.cost": "cerca de {cost}",
} as const;

const pt = { ...ptCall, ...ptSettings } as const;

export type WordKey = keyof typeof pt;

const enCall: Record<keyof typeof ptCall, string> = {
  "step.mic": "Asking for the microphone",
  "step.offer": "Preparing audio",
  "step.server": "Calling Ravi",
  "step.media": "Connecting the voice",

  "failure.MIC_DENIED.title": "The microphone is blocked for Ravi",
  "failure.MIC_DENIED.body": "Allow it in System Settings, Privacy & Security, Microphone.",
  "failure.MIC_NOT_FOUND.title": "No microphone found",
  "failure.MIC_NOT_FOUND.body": "Connect a microphone and call again.",
  "failure.MIC_BUSY.title": "The microphone did not open",
  "failure.MIC_BUSY.body": "Another app may be using it. Close it or pick another microphone.",
  "failure.MIC_TIMEOUT.title": "The microphone prompt got no answer",
  "failure.MIC_TIMEOUT.body": "Answer the macOS prompt and call again.",
  "failure.NOT_PAIRED.title": "This Mac is not paired yet",
  "failure.NOT_PAIRED.body": "Enter your Ravi's address and key.",
  "failure.SERVER_UNREACHABLE.title": "Ravi did not answer",
  "failure.SERVER_UNREACHABLE.body": "Check that the server is up at {address}.",
  "failure.SERVER_RESTARTED.title": "Ravi restarted while the call was opening",
  "failure.SERVER_RESTARTED.body": "Call again in a moment.",
  "failure.KEY_EXPIRED.title": "This Mac's key expired",
  "failure.KEY_EXPIRED.body": "Keys last 30 days. Create another in the terminal and pair again.",
  "failure.KEY_INVALID.title": "This Mac's key no longer works",
  "failure.KEY_INVALID.body": "It was revoked or belongs to another server. Pair again.",
  "failure.SESSION_FORBIDDEN.title": "This Mac cannot call that session",
  "failure.SESSION_FORBIDDEN.body": "The key was created for other sessions.",
  "failure.SESSION_NOT_FOUND.title": "That session does not take calls",
  "failure.SESSION_NOT_FOUND.body": "It may have been deleted. Pick another.",
  "failure.ENGINE_NOT_READY.title": "Live voice is not set up on the server",
  "failure.ENGINE_NOT_READY.body": "On the server, run ravi voice engines check to see what is missing.",
  "failure.LIMIT_REACHED.title": "Today's spending limit was reached",
  "failure.LIMIT_REACHED.body": "Calls come back tomorrow, or raise the limit in the voice profile.",
  "failure.CALL_ACTIVE.title": "A call is already open on that session",
  "failure.CALL_ACTIVE.body": "End the other call and call again.",
  "failure.PROFILE_FORBIDDEN.title": "The voice profile is not allowed for this Mac",
  "failure.PROFILE_FORBIDDEN.body": "Pair again with an allowed profile.",
  "failure.LIVE_REFUSED.title": "Live voice refused the call",
  "failure.LIVE_REFUSED.body": "Call again. If it keeps happening, check the voice setup on the server.",
  "failure.MEDIA_FAILED.title": "Audio did not connect",
  "failure.MEDIA_FAILED.body": "The call opened, but no sound got through. Check the network and call again.",
  "failure.CALL_DROPPED.title": "The call was ended while it was opening",
  "failure.CALL_DROPPED.body": "Call again.",
  "failure.UNKNOWN.title": "The call could not be placed",
  "failure.UNKNOWN.body": "Call again. If it keeps happening, look at the server log.",

  "end.ended": "Call ended",
  "end.limit": "The call reached its limit",
  "end.device_revoked": "This Mac's key was revoked",
  "end.key_invalid": "This Mac's key no longer works",
  "end.key_expired": "This Mac's key expired",
  "end.daemon_restart": "Ravi restarted and the call dropped",
  "end.engine_not_ready": "Live voice went down on the server",
  "end.connect_failed": "Live voice refused the call",
  "end.provider_closed": "Live voice closed the call",
  "end.sideband_closed": "Live voice closed the call",
  "end.connection_lost": "The connection dropped and did not come back",
  "end.stream_closed": "Ravi stopped answering",
  "end.other": "Call ended",

  "notice.AUDIO_BLOCKED": "Ravi's sound is blocked. Click the panel to hear it.",
  "notice.OUTPUT_FAILED": "Could not switch the output. Sound stays on the previous one.",
  "notice.MIC_LOST": "The microphone went away and no other one opened.",
  "notice.MIC_SWITCH_FAILED": "That microphone did not open. The call stays on the previous one.",
  "notice.VOICE_LIMIT_REACHED": "The call reached its limit and is about to end.",
  "notice.CANCEL_FAILED": "Could not cancel the work.",
  "notice.APPROVAL_GONE": "That request was already answered or expired.",
  "notice.APPROVAL_CHANGED": "The request changed. Read it again before answering.",
  "notice.APPROVAL_FORBIDDEN": "This Mac cannot answer that request.",
  "notice.APPROVAL_FAILED": "The answer did not reach Ravi. Try again.",
  "notice.LIMIT_TIME": "{time} left before the call limit.",
  "notice.LIMIT_COST": "The call is close to its {limit} limit.",
  "notice.STREAM_DOWN": "No news from the session. The conversation goes on; the panel may be behind.",
  "notice.MUTED_SPEAKING": "You are muted.",

  "tool.command": "Running a command",
  "tool.read": "Reading files",
  "tool.edit": "Editing files",
  "tool.search": "Searching files",
  "tool.web": "Searching the web",
  "tool.page": "Working on a page",
  "tool.calendar": "Checking the calendar",
  "tool.messages": "In messages",
  "tool.mail": "In mail",
  "tool.tasks": "In tasks",
  "tool.contacts": "In contacts",
  "tool.data": "Querying data",
  "tool.media": "Working with media",
  "tool.helper": "Calling a helper",
  "tool.plan": "Planning",
  "tool.other": "Using {name}",

  "work.queued": "Queued",
  "work.running": "Working",
  "work.thinking": "Thinking",
  "work.done": "Done",
  "work.failed": "It did not work",
  "work.cancelled": "Cancelled",
  "work.timeout": "The session took too long and the voice stopped waiting",
  "work.continues": "The work continues in the session.",

  "approval.approve": "Approve",
  "approval.deny": "Deny",
  "approval.sending": "Sending",
  "approval.approved": "Approved",
  "approval.rejected": "Denied",
  "approval.expired": "Expired unanswered",
  "approval.expires": "expires in {time}",

  "action.call": "Call",
  "action.mute": "Mute",
  "action.unmute": "Unmute",
  "action.hush": "Hush",
  "action.unhush": "Listen again",
  "action.cancel": "Cancel work",
  "action.hangup": "Hang up",
  "action.retry": "Call again",
  "action.dismiss": "Close",
  "action.copy": "Copy",
  "action.copied": "Copied",
  "action.pair": "Pair this Mac",
  "action.openMicSettings": "Open System Settings",
  "action.openSettings": "Settings",
  "action.refresh": "Refresh",

  "link.connecting": "Connecting",
  "link.connected": "Live",
  "link.unstable": "Unstable connection",
  "link.lost": "Reconnecting",

  "who.you": "You",
  "who.ravi": "Ravi",
  "device.mic": "Microphone",
  "device.output": "Output",
  "device.default": "System default",
  "sessions.empty": "This Mac has no session it can call.",
  "sessions.loading": "Looking for sessions",
  "sessions.busy": "in a call",
  "summary.duration": "{time} on the call",
  "summary.cost": "about {cost}",
};

const en: Record<WordKey, string> = { ...enCall, ...enSettings };

const CATALOGS: Record<Language, Record<WordKey, string>> = { "pt-BR": pt, en };

export type Words = (key: WordKey, values?: Record<string, string | number>) => string;

export function wordsFor(language: Language): Words {
  const catalog = CATALOGS[language] ?? pt;
  return (key, values) => {
    const text = catalog[key] ?? pt[key] ?? key;
    if (!values) return text;
    return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in values ? String(values[name]) : whole));
  };
}

/** `failure.<CODE>.title` when the code is known, the UNKNOWN pair otherwise. */
export function failureWords(words: Words, code: string, values?: Record<string, string | number>) {
  const known = `failure.${code}.title` in pt ? code : "UNKNOWN";
  return {
    title: words(`failure.${known}.title` as WordKey, values),
    body: words(`failure.${known}.body` as WordKey, values),
  };
}

export function endWords(words: Words, reason: string | undefined): string {
  const key = `end.${reason ?? "ended"}`;
  return words((key in pt ? key : "end.other") as WordKey);
}

export function noticeWords(words: Words, code: string, values?: Record<string, string | number>): string | null {
  const key = `notice.${code}`;
  return key in pt ? words(key as WordKey, values) : null;
}

/** US$ 0,60 in Portuguese, $0.60 in English. Costs are estimates: two decimals are enough. */
export function money(language: Language, usd: number): string {
  const amount = Math.max(0, usd);
  if (language === "en") return `$${amount.toFixed(2)}`;
  return `US$ ${amount.toFixed(2).replace(".", ",")}`;
}
