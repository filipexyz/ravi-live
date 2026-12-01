import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { CallView, Caption } from "../../core/view.js";
import { rich } from "./format.js";
import { factsOf } from "./timeline.js";
import { type Env, useAt } from "./use.js";
import { isLongLine, type VoiceState, voiceLine } from "./voice-line.js";

/** The explanation of why the person's words are late is said this many times per call. */
const PENDING_HINTS = 2;
/** Captions kept in the list. Only the settled and the live one are shown. */
const KEPT = 4;

/**
 * The conversation: one settled line and one live line, in a lane whose height never changes.
 * The live line is a caption or a stage direction; `voiceLine` decides which.
 */
export function VoiceLane({
  env,
  call,
  said,
}: {
  env: Env;
  call: CallView;
  /** The count of explanations given in this call. The panel keeps it across a fold. */
  said: { current: { call: string; times: number; pending: boolean } };
}) {
  const { words, now, meter } = env;
  const speaking = meter.speaking.value;
  const line = voiceLine({
    captions: call.captions,
    speaking,
    muted: call.muted,
    linkDown: factsOf(call).linkDown,
    now: now(),
  });
  useAt(line.until, now);

  const state = line.live.kind === "state" ? line.live.state : null;
  const key = `${call.callId ?? ""}:${call.startedAt ?? ""}`;
  if (said.current.call !== key) said.current = { call: key, times: 0, pending: false };
  if (state === "pending" && !said.current.pending) said.current.times += 1;
  said.current.pending = state === "pending";

  const live = line.live.kind === "caption" ? line.live.caption : undefined;
  // The count of characters is a first guess. A sentence that still runs past two lines at the
  // large size (long words break badly) takes the smaller one.
  const liveText = useRef<HTMLSpanElement>(null);
  const [tight, setTight] = useState("");
  const liveKey = live ? `${live.id}:${live.text.length}` : "";
  useLayoutEffect(() => {
    const text = liveText.current;
    if (text && liveKey && text.scrollHeight > text.clientHeight + 1) setTight(liveKey);
  }, [liveKey]);
  const label = (who: Caption["who"]) => words(who === "you" ? "who.you" : "who.ravi");
  const meta =
    state === "muted"
      ? words("voice.mutedMeta")
      : state === "reconnecting"
        ? words("voice.reconnectingMeta")
        : state === "pending" && said.current.times <= PENDING_HINTS
          ? words("voice.pendingMeta")
          : "";
  return (
    <ol class="voice part" data-lane="voice">
      {call.captions.length === 0 && (
        <p class="line hint">
          <span class="text">{rich(words("voice.hint"), { session: <code>{call.session}</code> })}</span>
        </p>
      )}
      {call.captions.slice(-KEPT).map((caption) => {
        const isLive = caption.id === live?.id;
        const shown = isLive || caption.id === line.settled?.id;
        return (
          <li
            key={caption.id}
            class={`line ${isLive ? "live" : "settled"}${isLive && (isLongLine(caption.text) || tight === liveKey) ? " long" : ""}`}
            data-who={caption.who}
            data-label={label(caption.who)}
            hidden={!shown}
          >
            <span ref={isLive ? liveText : undefined} class="text" data-field="text" title={caption.text}>
              {caption.text}
            </span>
          </li>
        );
      })}
      {state && <Direction state={state} env={env} />}
      {meta && <p class="voice-meta">{meta}</p>}
    </ol>
  );
}

/** What the voice is doing when nothing said is on the line: in brackets, like a stage direction. */
function Direction({ state, env }: { state: VoiceState; env: Env }) {
  const { words } = env;
  if (state === "pending") {
    // Nothing of what the person says is known yet: a dash and a caret, never made-up words.
    return (
      <p class="line live pending" data-voice-state="pending" data-label={words("who.you")}>
        <span class="text">
          <span class="sr">{words("voice.pending")}</span>
          <span class="dash" aria-hidden="true">
            — …
          </span>
          <i class="caret" aria-hidden="true" />
        </span>
      </p>
    );
  }
  const word =
    state === "ravi"
      ? words("voice.ravi")
      : state === "muted"
        ? words("voice.muted")
        : state === "reconnecting"
          ? words("voice.reconnecting")
          : words("voice.listening");
  return (
    <p class={`line live state${state === "muted" ? " is-stop" : ""}`} data-voice-state={state}>
      <span class="text">
        <span class="br">[</span>
        {word}
        <span class="br">]</span>
      </span>
    </p>
  );
}
