import { useState } from "preact/hooks";
import { clock } from "../../core/budget.js";
import type { TurnView } from "../../core/view.js";
import { CheckMark, CloseIcon, CopyIcon } from "./icons.js";
import { type Env, useAt, useMore } from "./use.js";

const COPIED_MS = 1500;
const BULLET = /^([•-]) (.*)$/;
const isBullet = (line: string | undefined) => line !== undefined && BULLET.test(line);

/**
 * The written answer of the last finished piece of work. `reduced` leaves only its header (while
 * a request for permission is open); `onClose` is absent when it cannot be dismissed.
 */
export function Result({
  env,
  turn,
  session,
  reduced = false,
  onClose,
}: {
  env: Env;
  turn: TurnView;
  session: string;
  reduced?: boolean;
  onClose?: () => void;
}) {
  const { app, words, now } = env;
  const text = turn.fullText ?? turn.spokenText ?? "";
  const [copiedUntil, setCopiedUntil] = useState(0);
  useAt(copiedUntil || undefined, now);
  const copied = now() < copiedUntil;

  const { ref: body, more, measure } = useMore<HTMLDivElement>(text, reduced);

  const took =
    turn.endedAt !== undefined ? clock(Math.max(0, turn.endedAt - (turn.startedAt ?? turn.queuedAt)) / 1000) : "";
  const lines = text.split("\n");
  return (
    <section class="result part" data-reduced={String(reduced)}>
      <div class="result-head">
        <span class="label">{words("label.session")}</span>
        <span class="result-title">
          <CheckMark />
          <b>{session}</b>
          <span class="result-word">{words("work.done")}</span>
          {took && <span class="num">{words("result.took", { time: took })}</span>}
        </span>
        <button
          type="button"
          class="btn btn-small btn-quiet"
          data-action="copy"
          title={words("title.copyResult")}
          onClick={() => {
            // "Copiado" is said once it is true.
            void app.copy(text).then(
              () => setCopiedUntil(now() + COPIED_MS),
              () => undefined,
            );
          }}
        >
          <CopyIcon size={12} />
          <span class="btn-text">{words(copied ? "action.copied" : "action.copy")}</span>
        </button>
        {onClose && (
          <button
            type="button"
            class="ic"
            data-action="close-result"
            aria-label={words("title.closeResult")}
            title={words("title.closeResult")}
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        )}
      </div>
      <div
        ref={body}
        class="result-body"
        data-result={turn.id}
        data-more={String(more)}
        hidden={reduced}
        // In a call the panel has no keyboard; outside one, a long answer scrolls with the arrows.
        tabIndex={more ? 0 : undefined}
        onScroll={measure}
      >
        {lines.map((line, index) => {
          const end = index < lines.length - 1 ? "\n" : "";
          const bullet = BULLET.exec(line);
          // Bullets hang in the margin, so the text of every line starts on the same column.
          return bullet ? (
            <span key={index} class="ln ln-bullet">
              <span class="ln-mark">{bullet[1]} </span>
              {bullet[2]}
              {end}
            </span>
          ) : (
            // A paragraph right after a list would read as the end of its last item.
            <span key={index} class={line && isBullet(lines[index - 1]) ? "ln ln-after" : "ln"}>
              {line}
              {end}
            </span>
          );
        })}
      </div>
    </section>
  );
}
