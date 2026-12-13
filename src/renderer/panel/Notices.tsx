import { type Budget, clock } from "../../core/budget.js";
import type { Notice } from "../../core/view.js";
import { money, noticeWords } from "../lib/words.js";
import { CloseIcon } from "./icons.js";
import type { Env } from "./use.js";

/** Something worth saying that does not end the call. One slim row; the person can dismiss it. */
export function NoticeRow({ env, notice }: { env: Env; notice: Notice }) {
  const { app, words } = env;
  const text = noticeWords(words, notice.code);
  // A code with no words here has nothing a person could act on.
  if (!text) return null;
  return (
    <div class="notice part" role="status" data-notice={notice.code}>
      <span class="label">{words("label.notice")}</span>
      <span class="notice-text">{text}</span>
      <button
        type="button"
        class="ic"
        data-action="dismiss-notice"
        aria-label={words("title.dismissNotice")}
        title={words("title.dismissNotice")}
        onClick={() => app.clearNotice()}
      >
        <CloseIcon />
      </button>
    </div>
  );
}

/**
 * A cap is close. Calm on purpose: no yellow, no red. The server cuts the call with no warning of
 * its own, so this is the only one there is.
 */
export function LimitWarning({
  env,
  budget,
  reduced = false,
  onAck,
}: {
  env: Env;
  budget: Budget;
  /** Only the first line: a request for permission needs the room. */
  reduced?: boolean;
  onAck: () => void;
}) {
  const { words, language } = env;
  const first =
    budget.warning === "cost"
      ? words("notice.LIMIT_COST", { limit: money(language, budget.costLimitUsd) })
      : words("notice.LIMIT_TIME", { time: clock(budget.remainingSeconds) });
  return (
    <div class="warn part" role="status" data-warning={budget.warning ?? ""} data-reduced={String(reduced)}>
      <span class="label">{words("label.limit")}</span>
      <p class="warn-first">{first}</p>
      <button
        type="button"
        class="btn btn-small"
        data-action="ack-limit"
        title={words("title.ackLimit")}
        onClick={onAck}
      >
        {words("limit.ack")}
      </button>
      {!reduced && <p class="warn-second">{words("limit.body")}</p>}
    </div>
  );
}
