import { useState } from "preact/hooks";
import { clock } from "../../core/budget.js";
import { type ApprovalView, answersOut, type CallView, latestResult, takenTurns } from "../../core/view.js";
import { endWords, failureWords, type WordKey } from "../lib/words.js";
import { estimate, rich } from "./format.js";
import { PlainHeader } from "./Header.js";
import { CopyIcon } from "./icons.js";
import { Result } from "./Result.js";
import { SETTLE_MS } from "./Starting.js";
import { type Env, useAt } from "./use.js";
import { isLongLine } from "./voice-line.js";
import { WorkBand } from "./WorkBand.js";

const PAIR_AGAIN = new Set(["NOT_PAIRED", "KEY_EXPIRED", "KEY_INVALID", "PROFILE_FORBIDDEN"]);
const ENGINE_CHECK = "ravi voice engines check";

/**
 * A view that replaces the panel by itself (a failure a blink after the click that started the
 * call, an end nobody asked for) takes no click in its first half second: one already on its way
 * was meant for what was there before.
 */
function useSettled(env: Env): () => boolean {
  const { now, meter } = env;
  const armedAt = (meter.timeline.since("phase") ?? now()) + SETTLE_MS;
  useAt(armedAt, now);
  return () => now() >= armedAt;
}

/** A command to run on the server, in a field that can be copied. */
function Command({ env, text }: { env: Env; text: string }) {
  const { app, words, now } = env;
  const [copiedUntil, setCopiedUntil] = useState(0);
  useAt(copiedUntil || undefined, now);
  const copied = now() < copiedUntil;
  return (
    <p class="command">
      <code>{text}</code>
      <button
        type="button"
        class="btn btn-small btn-quiet"
        data-action="copy"
        onClick={() => {
          // "Copiado" is said once it is true.
          void app.copy(text).then(
            () => setCopiedUntil(now() + 1500),
            () => undefined,
          );
        }}
      >
        <CopyIcon size={12} />
        <span class="btn-text">{words(copied ? "action.copied" : "action.copy")}</span>
      </button>
    </p>
  );
}

/** The call did not open: what happened, what to do, and the one action that fixes it. */
export function Failed({ env, call }: { env: Env; call: CallView }) {
  const { app, words } = env;
  const shell = app.shellState.value;
  const code = call.failure?.code ?? "UNKNOWN";
  const explain = failureWords(words, code, { address: shell?.settings.serverUrl ?? "" });
  const settled = useSettled(env);
  const fix =
    code === "MIC_DENIED"
      ? {
          label: words("action.openMicSettings"),
          action: "open-mic-settings",
          run: () => void app.shell.openMicrophoneSettings(),
        }
      : PAIR_AGAIN.has(code)
        ? { label: words("action.pairAgain"), action: "pair", run: () => void app.openSettings("pairing") }
        : null;
  return (
    <>
      <PlainHeader env={env} name={call.session} shape="square" state={words("head.failed")} />
      <div class="report part">
        <p class={`report-line is-stop${isLongLine(explain.title) ? " long" : ""}`} data-field="failure-title">
          {explain.title}
        </p>
        <p class="report-body">{explain.body}</p>
        {code === "ENGINE_NOT_READY" && <Command env={env} text={ENGINE_CHECK} />}
        {call.failure?.detail && (
          <p class="report-detail" title={call.failure.detail}>
            {call.failure.detail}
          </p>
        )}
      </div>
      <div class="controls part">
        {fix && (
          <button type="button" class="btn btn-primary" data-action={fix.action} onClick={fix.run}>
            <span class="btn-text">{fix.label}</span>
          </button>
        )}
        <button
          type="button"
          class={`btn${fix ? "" : " btn-primary"}`}
          data-action="retry"
          aria-disabled={!settled()}
          onClick={() => {
            if (settled()) void app.startCall(call.session);
          }}
        >
          <span class="btn-text">{words("action.retry")}</span>
        </button>
        <span class="grow" />
        <button
          type="button"
          class="btn"
          data-action="dismiss"
          aria-disabled={!settled()}
          onClick={() => {
            if (settled()) app.dismiss();
          }}
        >
          <span class="btn-text">{words("action.dismiss")}</span>
        </button>
      </div>
    </>
  );
}

function reasonKey(call: CallView): WordKey {
  switch (call.endReason) {
    case "ended":
      return call.endedByYou ? "reason.you" : "reason.server";
    case "limit":
      return "reason.limit";
    case "connection_lost":
    case "stream_closed":
      return "reason.connection";
    case "daemon_restart":
      return "reason.restart";
    case "device_revoked":
    case "key_invalid":
    case "key_expired":
      return "reason.key";
    case "engine_not_ready":
    case "connect_failed":
    case "provider_closed":
    case "sideband_closed":
      return "reason.voice";
    default:
      return "reason.other";
  }
}

/**
 * Ends after which the server is known to be up: the work the session had taken goes on. After
 * any other end (a restart, a lost connection, a key that stopped working) this Mac cannot know.
 */
const SESSION_GOES_ON = new Set([
  "ended",
  "limit",
  "engine_not_ready",
  "connect_failed",
  "provider_closed",
  "sideband_closed",
]);

/** What to say of a request by the answers that left with no word back: one of them may have counted. */
const SENT_NOTE: Record<"approve" | "deny" | "both", WordKey> = {
  approve: "end.sentApprove",
  deny: "end.sentDeny",
  both: "end.sentBoth",
};

/** The call is over: why, what it took, and what the session was still doing. */
export function Ended({ env, call }: { env: Env; call: CallView }) {
  const { app, words, language } = env;
  const budget = app.budget.value;
  // What only waited in the call's queue is not known to be the session's work.
  const working = takenTurns(call).length > 0;
  // A request nobody answered: the session is not working, it waits.
  const asked = call.approvals.find((item) => item.status === "open");
  // One the person did answer, with no word back before the end: neither answered nor unanswered.
  const sent = call.approvals.find((item) => item.status === "sent");
  // One whose answer the server refused after the end because the request was no longer open.
  const gone = call.approvals.find((item) => item.status === "gone");
  const goesOn = call.endedByYou === true || SESSION_GOES_ON.has(call.endReason ?? "");
  const result = latestResult(call);
  const settled = useSettled(env);
  const taken = () => call.endedByYou === true || settled();
  const plain =
    call.endReason === "ended" && !call.endedByYou ? words("end.byServer") : endWords(words, call.endReason);
  const about: WordKey | null = asked
    ? "end.waitsForYou"
    : sent
      ? "end.answerSent"
      : working
        ? goesOn
          ? "end.workContinues"
          : "end.workUnknown"
        : null;
  const line = about ? rich(words(about), { session: <code>{call.session}</code> }) : plain;
  const long = isLongLine(about ? words(about, { session: call.session }) : plain);
  return (
    <>
      <PlainHeader env={env} name={call.session} shape="square" state={words("end.ended")} />
      <div class="report part">
        <p class={`report-line state${long ? " long" : ""}`} data-field="end-line">
          <span class="br">[</span>
          {line}
          <span class="br">]</span>
        </p>
        <dl class="figures">
          <div>
            <dt class="label">{words("figure.duration")}</dt>
            <dd class="num" data-field="duration">
              {clock(budget.elapsedSeconds)}
            </dd>
          </div>
          <div>
            <dt class="label">{words("figure.cost")}</dt>
            <dd class="num" data-field="cost">
              {estimate(language, budget.costUsd)}
            </dd>
          </div>
          <div>
            <dt class="label">{words("figure.reason")}</dt>
            <dd data-field="reason">{words(reasonKey(call))}</dd>
          </div>
        </dl>
      </div>
      <WorkBand
        env={env}
        call={call}
        ended
        endNote={asked ? undefined : words(goesOn ? "end.workNote" : "end.workNoteUnknown")}
      />
      {asked && <Asked env={env} call={call} item={asked} note={words("end.askNote")} />}
      {sent && <Asked env={env} call={call} item={sent} note={words(SENT_NOTE[answersOut(sent) ?? "approve"])} />}
      {gone && <Asked env={env} call={call} item={gone} note={words("end.goneNote")} />}
      {result && <Result env={env} turn={result} session={call.session} />}
      <div class="controls part">
        <button
          type="button"
          class="btn btn-primary"
          data-action="retry"
          aria-disabled={!taken()}
          onClick={() => {
            if (taken()) void app.startCall(call.session);
          }}
        >
          <span class="btn-text">{words("action.retry")}</span>
        </button>
        <span class="grow" />
        <button
          type="button"
          class="btn"
          data-action="dismiss"
          aria-disabled={!taken()}
          onClick={() => {
            if (taken()) app.dismiss();
          }}
        >
          <span class="btn-text">{words("action.dismiss")}</span>
        </button>
      </div>
    </>
  );
}

/** A request the call ended on: what it asked, and what became of it as far as this Mac knows. */
function Asked({ env, call, item, note }: { env: Env; call: CallView; item: ApprovalView; note: string }) {
  const { words } = env;
  return (
    <section class="asked part" data-asked={item.id} data-status={item.status}>
      <span class="label">{words("label.session")}</span>
      <p class="asked-title">
        <b>{call.session}</b> {item.title || words("approval.asks")}
        {item.from && <> {words("approval.from", { agent: item.from })}</>}
      </p>
      <pre class="asked-text">{item.text}</pre>
      <p class="asked-note" data-field="asked-note">
        {note}
      </p>
    </section>
  );
}
