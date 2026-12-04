import { useRef, useState } from "preact/hooks";
import { clock } from "../../core/budget.js";
import { describeTool } from "../../core/tools.js";
import { activeTurns, type CallView, type TurnView, takenTurns } from "../../core/view.js";
import type { WordKey } from "../lib/words.js";
import { since, stepTime } from "./format.js";
import { CheckMark, CrossMark, DotMark, PlayMark, RingMark } from "./icons.js";
import { SETTLE_MS } from "./Starting.js";
import { factsOf, lastNewsAt, sessionClock } from "./timeline.js";
import { type Env, useAt } from "./use.js";
import { SLOTS, type Slot, slotsOf } from "./work-steps.js";

/** A turn that failed or was cancelled leaves one line for this long. */
const GONE_MS = 8000;
/** A cancel the server took, with the work still listed this long after: the button comes back. */
const CANCEL_WAIT_MS = 6000;

/**
 * The session's work: the request as the session received it, then three step slots. Present
 * while there is work; its height is fixed, so the panel does not move while the session works.
 * `ended` is the same band after the call: last known, nothing ticking, nothing to press.
 * `reduced` leaves only its first row, while a request for permission needs the room.
 */
export function WorkBand({
  env,
  call,
  ended = false,
  reduced = false,
  endNote,
}: {
  env: Env;
  call: CallView;
  ended?: boolean;
  reduced?: boolean;
  /** After the call: what is said under the frozen steps, if anything. */
  endNote?: string;
}) {
  const { app, words, meter } = env;
  const tick = app.now.value;
  // After the call only what the session took is known to be its work.
  const active = ended ? takenTurns(call) : activeTurns(call);
  const current = active[0];
  const gone = useGone(env, call, ended);
  const cancel = useCancel(env, call, current);
  // The server drops what never reached the session when it ends the call, and says nothing about it.
  const dropped = ended
    ? call.turns.filter((turn) => turn.state === "cancelled" && turn.endedAt === call.endedAt && !turn.accepted)
    : [];
  // The end did not reach the server: it still holds the call, and may hand these to the session yet.
  const unknown = ended ? call.turns.filter((turn) => turn.state === "queued" && !turn.accepted) : [];
  if (!current && gone.length === 0 && dropped.length === 0 && unknown.length === 0) return null;

  const facts = factsOf(call);
  // The cursor stands still and the line is there whenever either road is down (the voice, the
  // news). The clocks only stop with the news: the session's events do not travel with the voice.
  const quiet = !ended && facts.quiet;
  const staleSince = meter.timeline.since("stale");
  const newsAt = lastNewsAt(call, staleSince);
  // Nothing ticks past the last thing known: the end of the call, or the moment the news stopped.
  const at = ended ? (call.endedAt ?? tick) : sessionClock(call, tick, staleSince);
  const still = ended || quiet;
  // With no news, the last of the three rows says so: the band keeps its height when a link flaps.
  const slots = current ? slotsOf(current, quiet ? SLOTS - 1 : SLOTS) : [];
  return (
    <section class="work part" data-lane="work" data-still={String(still)} data-reduced={String(reduced)}>
      {current && (
        <div class="turn" data-turn={current.id} data-state={current.state}>
          <div class="work-head">
            <span class="label">{words("label.request")}</span>
            <span class="request" title={current.request}>
              {current.request || words("work.noRequest")}
            </span>
            {!ended && (
              <button
                type="button"
                class="btn btn-small slot-cancel"
                data-action="cancel"
                aria-disabled={cancel.pending || !cancel.armed}
                data-pending={String(cancel.pending)}
                title={words("title.cancel")}
                onClick={cancel.run}
              >
                {words(cancel.pending ? "action.cancelling" : "action.cancelShort")}
              </button>
            )}
          </div>
          {!reduced && (
            <ol class="steps">
              {slots.map((slot, index) => (
                <Step key={index} env={env} slot={slot} at={at} still={still} />
              ))}
              {quiet && (
                <li class="step step-note" data-field="last-signal">
                  {words("work.lastSignal", { time: since(tick, newsAt) })}
                </li>
              )}
            </ol>
          )}
        </div>
      )}
      {!reduced &&
        active.slice(1).map((turn) => (
          <p key={turn.id} class="work-line" data-queued={turn.id}>
            <span class="when">{words("work.queued")}</span>
            <span class="request" title={turn.request}>
              {turn.request || words("work.noRequest")}
            </span>
          </p>
        ))}
      {gone.map((turn) => (
        <p key={turn.id} class={`work-line${turn.state === "failed" ? " is-stop" : ""}`} data-gone={turn.state}>
          <span class="when">{turn.state === "failed" ? <CrossMark /> : <RingMark />}</span>
          <span class="gone-text" title={turn.request}>
            {turn.state === "failed"
              ? turn.errorCode === "VOICE_TURN_TIMEOUT"
                ? `${words("work.failed")}: ${words("work.timeout")}`
                : words("work.failed")
              : words("work.cancelled")}
          </span>
        </p>
      ))}
      {ended && current && endNote && <p class="work-note">{endNote}</p>}
      {dropped.map((turn) => (
        <p key={turn.id} class="work-line" data-dropped={turn.id}>
          <span class="when">
            <RingMark />
          </span>
          <span class="gone-text">
            {words("end.dropped")}
            {turn.request && (
              <>
                : <i class="request-inline">{turn.request}</i>
              </>
            )}
          </span>
        </p>
      ))}
      {unknown.map((turn) => (
        <p key={turn.id} class="work-line" data-unknown={turn.id}>
          <span class="when">
            <DotMark />
          </span>
          <span class="gone-text">
            {words("end.droppedUnknown")}
            {turn.request && (
              <>
                : <i class="request-inline">{turn.request}</i>
              </>
            )}
          </span>
        </p>
      ))}
    </section>
  );
}

function Step({ env, slot, at, still }: { env: Env; slot: Slot; at: number; still: boolean }) {
  const { words } = env;
  if (slot.kind === "empty") return <li class="step" aria-hidden="true" />;
  if (slot.kind === "earlier") {
    return (
      <li class="step is-done">
        <span class="when" />
        <span class="what">
          <span class="what-text">
            {slot.count === 1 ? words("work.earlier.one") : words("work.earlier.many", { n: slot.count })}
          </span>
        </span>
      </li>
    );
  }
  if (slot.kind === "call-queue" || slot.kind === "accepted") {
    return (
      <li class="step is-wait">
        <span class="when" />
        <span class="what">
          {slot.kind === "accepted" ? <CheckMark /> : <DotMark />}
          <span class="what-text">{words(slot.kind === "accepted" ? "work.accepted" : "work.callQueue")}</span>
        </span>
      </li>
    );
  }
  if (slot.kind === "thinking") {
    return (
      <li class="step is-running">
        <span class="when num">{since(at, slot.since)}</span>
        <span class="what">
          <PlayMark />
          <span class="what-text">{words("work.thinking")}</span>
          <i class={`cursor${still ? " is-still" : ""}`} aria-hidden="true" />
        </span>
      </li>
    );
  }
  const tool = describeTool(slot.step.name);
  const text = words(`tool.${tool.activity}` as WordKey, { name: tool.plain });
  if (!slot.running) {
    return (
      <li class="step is-done">
        <span class="when num">{stepTime((slot.step.endedAt ?? at) - slot.step.startedAt)}</span>
        <span class="what">
          <CheckMark />
          <span class="what-text" title={tool.plain}>
            {text}
          </span>
        </span>
      </li>
    );
  }
  return (
    <li class="step is-running">
      <span class="when num">{clock(Math.max(0, (at - slot.step.startedAt) / 1000))}</span>
      <span class="what">
        <PlayMark />
        <span class="what-text">{text}</span>
        <i class={`cursor${still ? " is-still" : ""}`} aria-hidden="true" />
        {tool.activity !== "other" && (
          <span class="raw" title={tool.plain}>
            {tool.plain}
          </span>
        )}
      </span>
    </li>
  );
}

/**
 * Turns that ended badly a moment ago. The eight seconds count from when the panel learned of it
 * (the timeline keeps that, folded or not), so a failure is never gone before it could be read.
 */
function useGone(env: Env, call: CallView, ended: boolean): TurnView[] {
  const { now, meter } = env;
  const moment = now();
  const seenAt = (turn: TurnView) => meter.timeline.endSeen(turn.id) ?? Number.NEGATIVE_INFINITY;
  const shown = ended
    ? []
    : call.turns.filter(
        (turn) => (turn.state === "failed" || turn.state === "cancelled") && moment - seenAt(turn) < GONE_MS,
      );
  useAt(shown.length ? Math.min(...shown.map(seenAt)) + GONE_MS : undefined, now);
  return shown;
}

/**
 * "Cancelar" keeps its place while the work it acts on changes under it. One click is taken and
 * shown as taken; a second one, or one that was on its way to something else, cancels nothing.
 */
function useCancel(
  env: Env,
  call: CallView,
  current: TurnView | undefined,
): { pending: boolean; armed: boolean; run: () => void } {
  const { app, now } = env;
  const [asked, setAsked] = useState<{ id: string; at: number; until?: number } | null>(null);
  const under = useRef({ id: "", since: 0 });
  // The band just appeared (where another part's buttons were a moment ago), or another piece of
  // work slid under the button: a click already on its way was not meant for this one.
  if ((current?.id ?? "") !== under.current.id) under.current = { id: current?.id ?? "", since: now() };
  const armedAt = under.current.since + SETTLE_MS;
  useAt(armedAt, now);
  useAt(asked?.until, now);

  const refused = asked !== null && call.notice?.code === "CANCEL_FAILED" && call.notice.at >= asked.at;
  const pending =
    asked !== null && asked.id === current?.id && !refused && (asked.until === undefined || now() < asked.until);
  const run = () => {
    if (!current || pending || now() < armedAt) return;
    const id = current.id;
    setAsked({ id, at: now() });
    const settle = () => setAsked((last) => (last?.id === id ? { ...last, until: now() + CANCEL_WAIT_MS } : last));
    void app.cancelWork(id).then(settle, settle);
  };
  return { pending, armed: now() >= armedAt, run };
}
