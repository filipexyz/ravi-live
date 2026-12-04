import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { type Budget, clock } from "../../core/budget.js";
import { type CallView, openApprovals } from "../../core/view.js";
import { money } from "../lib/words.js";
import { amount, estimate, hostOf, since } from "./format.js";
import { sessionState } from "./Instruments.js";
import { ChevronIcon, CloseIcon, GearIcon, HangUpIcon, MicIcon, MicOffIcon } from "./icons.js";
import { keysText } from "./keys.js";
import { factsOf } from "./timeline.js";
import type { Env } from "./use.js";

/** The mark before the state word: full while live, hollow while not, square when it is over. */
function LinkMark({ shape }: { shape: "full" | "hollow" | "square" }) {
  return <i class="dot" data-shape={shape} aria-hidden="true" />;
}

/** The header of a call: which session, how the link is, the clock, what is left, what it cost. */
export function CallHeader({
  env,
  call,
  budget,
  folded,
  onFold,
}: {
  env: Env;
  call: CallView;
  budget: Budget;
  folded: boolean;
  onFold: (folded: boolean) => void;
}) {
  const { app, words, language, meter } = env;
  const tick = app.now.value;
  const shell = app.shellState.value;
  const facts = factsOf(call);
  const timeline = meter.timeline;
  const session = sessionState(env, call);
  const waiting = openApprovals(call);
  const due = Math.min(...waiting.map((item) => item.expiresAt ?? Number.POSITIVE_INFINITY));

  // One slot says how the call is. Folded, it is all the words there are, so it says the most
  // important thing: a request that waits, then silence the person did not mean, then the link.
  let state: ComponentChildren;
  if (folded && waiting.length > 0) {
    state = (
      <span class="link" data-field="link" data-state="waiting">
        <span class="chip chip-mark">{session.text}</span>
        {Number.isFinite(due) && (
          <span class="link-more num drop-1">
            {words("approval.expires", { time: clock(Math.max(0, Math.ceil((due - tick) / 1000))) })}
          </span>
        )}
      </span>
    );
  } else if (folded && call.muted) {
    state = (
      <span class="link is-stop" data-field="link" data-state="muted">
        <LinkMark shape="full" />
        <span class="link-word">{words("state.muted")}</span>
        <span class="num">{since(tick, timeline.since("muted"))}</span>
      </span>
    );
  } else if (facts.linkDown) {
    // Nobody hears anybody: loud, and neither yellow nor red.
    state = (
      <span class="chip chip-ink" data-field="link" data-state="reconnecting">
        <LinkMark shape="hollow" />
        <span class="link-word">{words("link.lost")}</span>
        {!folded && (
          <span class="num drop-1">{words("link.since", { time: since(tick, timeline.since("linkDown")) })}</span>
        )}
      </span>
    );
  } else if (folded && session.tone === "work") {
    state = (
      <span class="link is-work" data-field="link" data-state="working">
        <LinkMark shape="full" />
        <span class="link-word">{session.text}</span>
        <span class="num">{session.time}</span>
      </span>
    );
  } else if (folded && session.tone === "stale") {
    // The voice is fine and the panel knows nothing new: folded, this slot is the only place to say it.
    state = (
      <span class="link" data-field="link" data-state="stale">
        <LinkMark shape="hollow" />
        <span class="link-word">{session.text}</span>
        <span class="num">{session.time}</span>
      </span>
    );
  } else if (call.link === "unstable") {
    state = (
      <span class="link" data-field="link" data-state="unstable">
        <LinkMark shape="hollow" />
        <span class="link-word">{words("link.unstable")}</span>
      </span>
    );
  } else {
    state = (
      <span class="link" data-field="link" data-state="live">
        <LinkMark shape="full" />
        <span class="link-word drop-2">{words("link.connected")}</span>
      </span>
    );
  }

  // A long name, a muted chip and a limit chip do not all fit. Before the name is cut, the header
  // gives up what matters least: the lesser number, then the word of a healthy link.
  const head = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const row = head.current;
    const name = row?.querySelector<HTMLElement>(".head-name");
    if (!row || !name) return;
    let level = 0;
    row.dataset.tight = "0";
    while (level < 3 && name.scrollWidth > name.clientWidth) {
      level += 1;
      row.dataset.tight = String(level);
    }
  });

  const minutes = Math.round(budget.limitSeconds / 60);
  const hotkey = shell?.hotkeyActive && shell.settings.hotkey ? keysText(shell.settings.hotkey, shell.platform) : "";
  const up = (shell?.panelAnchor === "bottom") === folded;
  return (
    <header class="head" ref={head}>
      <b class="head-name" data-field="session" title={call.session}>
        {call.session}
      </b>
      {state}
      {call.muted && !folded && (
        <span class="chip chip-stop" data-field="muted">
          {words("state.muted")} <span class="num">{since(tick, timeline.since("muted"))}</span>
        </span>
      )}
      <span class="grow" />
      <span class="clock num" data-field="clock" title={words("budget.clockTitle")}>
        {clock(budget.elapsedSeconds)}
      </span>
      {/* No countdown to a cap the server has not told: a guess would read as a fact. */}
      {budget.limitsKnown && !(folded && budget.warning === "cost") && (
        <span
          class={budget.warning === "time" ? "chip chip-ink" : "head-meta drop-1"}
          data-field="left"
          title={words("budget.leftTitle", { minutes })}
        >
          {words("budget.left", { time: clock(budget.remainingSeconds) })}
        </span>
      )}
      {(!folded || budget.warning === "cost") && (
        <span
          class={budget.warning === "cost" ? "chip chip-ink" : `head-meta ${budget.warning ? "drop-1" : "drop-3"}`}
          data-field="cost"
          title={
            budget.limitsKnown
              ? words("budget.costTitle", { limit: money(language, budget.costLimitUsd) })
              : words("budget.costTitlePlain")
          }
        >
          {budget.warning === "cost"
            ? words("budget.costOf", {
                cost: estimate(language, budget.costUsd),
                limit: amount(language, budget.costLimitUsd),
              })
            : estimate(language, budget.costUsd)}
        </span>
      )}
      {folded && (
        <>
          <button
            type="button"
            class={`ic${call.muted ? " ic-stop" : ""}`}
            data-action="mute"
            aria-pressed={call.muted}
            aria-label={words(call.muted ? "action.unmute" : "action.mute")}
            title={words(call.muted ? "title.unmute" : "title.mute")}
            onClick={() => app.toggleMute()}
          >
            {call.muted ? <MicOffIcon /> : <MicIcon />}
          </button>
          <button
            type="button"
            class="ic ic-end"
            data-action="hangup"
            aria-label={words("action.hangup")}
            title={words("title.hangup")}
            onClick={() => void app.hangUp()}
          >
            <HangUpIcon />
          </button>
        </>
      )}
      <button
        type="button"
        class="ic"
        data-action="fold"
        aria-expanded={!folded}
        aria-label={folded ? words("fold.open") : words("fold.titleNoKey")}
        title={folded ? words("fold.open") : hotkey ? words("fold.title", { keys: hotkey }) : words("fold.titleNoKey")}
        onClick={() => onFold(!folded)}
      >
        <ChevronIcon up={up} />
      </button>
    </header>
  );
}

/** The header of everything that is not an open call: a name, a state in words, settings and hide. */
export function PlainHeader({
  env,
  name,
  shape,
  state,
  gear = true,
}: {
  env: Env;
  name: string;
  shape: "hollow" | "square";
  state: string;
  gear?: boolean;
}) {
  return (
    <header class="head">
      <b class="head-name" data-field="session" title={name}>
        {name}
      </b>
      <span class="link" data-field="link">
        <LinkMark shape={shape} />
        <span class="link-word">{state}</span>
      </span>
      <span class="grow" />
      <WindowButtons env={env} gear={gear} />
    </header>
  );
}

/** `count` sessions are listed, out of `total` this Mac may call. */
export function PickerHeader({ env, count, total }: { env: Env; count: number | null; total: number }) {
  const { app, words } = env;
  const shell = app.shellState.value;
  // A cut list says so up here, where it is read before anyone scrolls to its end.
  const cut = count !== null && total > count;
  return (
    <header class="head">
      <b class="head-title">{words("picker.title")}</b>
      {count !== null && (
        <span class="head-sub" data-field="count">
          {cut
            ? words("picker.cut", { shown: count, total })
            : count === 1
              ? words("picker.count.one")
              : words("picker.count.many", { n: count })}
        </span>
      )}
      {shell?.pairing.paired && <code class="head-host">{hostOf(shell.settings.serverUrl)}</code>}
      <span class="grow" />
      <WindowButtons env={env} gear />
    </header>
  );
}

function WindowButtons({ env, gear }: { env: Env; gear: boolean }) {
  const { app, words } = env;
  const shell = app.shellState.value;
  const hotkey = shell?.hotkeyActive && shell.settings.hotkey ? keysText(shell.settings.hotkey, shell.platform) : "";
  return (
    <>
      {gear && (
        <button
          type="button"
          class="ic"
          data-action="settings"
          aria-label={words("action.openSettings")}
          title={words("action.openSettings")}
          onClick={() => void app.openSettings()}
        >
          <GearIcon />
        </button>
      )}
      <button
        type="button"
        class="ic"
        data-action="hide"
        aria-label={words("action.hide")}
        title={hotkey ? `${words("action.hide")} (${hotkey})` : words("action.hide")}
        onClick={() => void app.hide()}
      >
        <CloseIcon />
      </button>
    </>
  );
}
