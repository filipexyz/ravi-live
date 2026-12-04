import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { clock } from "../../core/budget.js";
import { type ApprovalView, approvalKey, type CallView, olderFirst } from "../../core/view.js";
import { APPROVE_GUARD_MS } from "../lib/app.js";
import { CheckMark, CrossMark, RingMark } from "./icons.js";
import { SETTLE_MS } from "./Starting.js";
import { type Env, useAt } from "./use.js";

/** How long the pointer must stay down on "Aprovar". */
export const HOLD_MS = 700;
/** After a short click, the separate confirm button is offered for this long. */
const CONFIRM_MS = 4000;
/** An answered request stays on screen this long, saying what the answer was. */
const LINGER_MS = 1400;
/** The countdown gets its emphasis in the last half minute. */
export const URGENT_SECONDS = 30;
/** A request whose text was swapped says so for this long. */
const CHANGED_MS = 6000;
/** A hold that was completed and did not count says so for this long. */
const MISSED_MS = 5000;
/** One line of the request's text, as the stylesheet sets it. */
const LINE_PX = 23;
/** The text never gets fewer lines than this, however full the panel is. */
const MIN_LINES = 2;
/** What the device menu shrinks to when the request needs the room. */
const MENU_MIN_PX = 62;

export interface Entry {
  item: ApprovalView;
  /** What was being sent from here when the answer came, if anything. */
  choice?: "approve" | "deny";
  resolvedAt?: number;
}

/**
 * The requests on screen, oldest first. The view drops a request the moment it is answered; the
 * panel keeps it a little longer to say how it ended.
 */
export function useApprovals(call: CallView, now: () => number): Entry[] {
  const book = useRef(new Map<string, Entry>()).current;
  const known = new Set(call.approvals.map((item) => item.id));
  for (const id of book.keys()) if (!known.has(id)) book.delete(id);
  for (const item of call.approvals) {
    const before = book.get(item.id);
    if (item.status === "open" || item.status === "sending") book.set(item.id, { item, choice: item.sending });
    else if (before && before.resolvedAt === undefined) book.set(item.id, { ...before, item, resolvedAt: now() });
  }
  const moment = now();
  const shown = [...book.values()]
    .filter((entry) => entry.resolvedAt === undefined || moment - entry.resolvedAt < LINGER_MS)
    .sort((a, b) => olderFirst(a.item, b.item));
  const leaving = shown.filter((entry) => entry.resolvedAt !== undefined).map((entry) => entry.resolvedAt! + LINGER_MS);
  useAt(leaving.length ? Math.min(...leaving) : undefined, now);
  return shown;
}

/**
 * Requests for permission. Only the oldest gets its band, with the text and the two buttons: the
 * panel has room to show one request whole, and a request cut by the panel's edge cannot be
 * answered. The ones behind it wait in one line and take the band in turn.
 */
export function Approvals({
  env,
  entries,
  session,
  appeared = true,
}: {
  env: Env;
  entries: Entry[];
  session: string;
  /**
   * The panel was already on the page when this was drawn: whatever shows up now is new under the
   * pointer. False only for the panel's own first frame, which nobody was looking at before it.
   */
  appeared?: boolean;
}) {
  const { now } = env;
  const first = entries[0];
  const waiting = entries.slice(1).filter((entry) => entry.resolvedAt === undefined);
  // A request that takes the place of another: a "no" already on its way was meant for the other one.
  const place = useRef({ id: "", since: 0 });
  if ((first?.item.id ?? "") !== place.current.id) {
    place.current = { id: first?.item.id ?? "", since: first && place.current.id ? now() : 0 };
  }
  if (!first) return null;
  // Keyed by what it says, not only by its id: a request whose words the server replaced is a new
  // band, read from the top, with no hold or offer carried over from the text that was there.
  return (
    <>
      <ApprovalBand
        key={approvalKey(first.item)}
        env={env}
        entry={first}
        session={session}
        promotedAt={place.current.since}
        appeared={appeared}
      />
      {waiting.length > 0 && <WaitingRow env={env} entries={waiting} session={session} />}
    </>
  );
}

function secondsLeft(item: ApprovalView, tick: number): number | undefined {
  return item.expiresAt === undefined ? undefined : Math.max(0, Math.ceil((item.expiresAt - tick) / 1000));
}

function ApprovalBand({
  env,
  entry,
  session,
  promotedAt,
  appeared,
}: {
  env: Env;
  entry: Entry;
  session: string;
  promotedAt: number;
  appeared: boolean;
}) {
  const { app, words, now } = env;
  const { item } = entry;
  const tick = app.now.value;
  const open = item.status === "open";
  const sending = item.status === "sending";
  const resolved = entry.resolvedAt !== undefined;

  // When this band was put on screen for the request as it reads now: it arrived, the panel
  // unfolded, it took the place of another, or its words changed (the key). Each of them makes it
  // new under a pointer that may already be on its way down.
  const mountedAt = useRef(appeared ? now() : 0).current;
  // The server swapped what a yes would approve, maybe while this band was folded away or the panel
  // hidden: the mark and its wait run from when the new text could first be seen. Once: unfolded
  // again it is the text already read, and words that were never on screen were not replaced to the eye.
  const changedAt = app.changeShownAt(item.id, mountedAt);
  // The app refuses on the same moment: the two never disagree about whether a hold counts.
  useLayoutEffect(() => app.requestOnScreen(item.id, mountedAt), []);

  // A request that has just appeared, moved up or changed takes no yes yet.
  const readyAt = Math.max(app.approveReadyAt(item.id), mountedAt ? mountedAt + APPROVE_GUARD_MS : 0);
  useAt(open ? readyAt : undefined, now);
  useAt(changedAt ? changedAt + CHANGED_MS : undefined, now);
  const guarded = now() < readyAt;
  const denyAt = promotedAt ? promotedAt + SETTLE_MS : 0;
  useAt(denyAt || undefined, now);

  // Nor before all of it was on screen: a long text scrolls, and what is under the cut was not read.
  const text = useRef<HTMLPreElement>(null);
  const [below, setBelow] = useState(0);
  const [read, setRead] = useState(false);
  const fit = () => {
    const box = text.current;
    const band = box?.parentElement;
    const panel = band?.parentElement;
    if (!box || !band || !panel) return;
    // The text takes the whole lines the panel has left under its cap, and scrolls past that.
    let others = band.offsetHeight - box.offsetHeight;
    for (const part of panel.children) {
      if (part === band || !(part instanceof HTMLElement) || part.classList.contains("glass")) continue;
      others += part.dataset.menu ? Math.min(part.offsetHeight, MENU_MIN_PX) : part.offsetHeight;
    }
    const cap = Number.parseFloat(getComputedStyle(panel).maxHeight) || 640;
    const height = `${Math.max(MIN_LINES, Math.floor((cap - others) / LINE_PX)) * LINE_PX}px`;
    if (box.style.maxHeight !== height) box.style.maxHeight = height;
    const hidden = box.scrollHeight - box.scrollTop - box.clientHeight;
    setBelow(Math.max(0, Math.round(hidden / LINE_PX)));
    if (hidden <= 2) setRead(true);
  };
  useLayoutEffect(fit);
  useEffect(() => {
    const box = text.current;
    if (!box || typeof ResizeObserver !== "function") return;
    // On the next frame: fitting resizes the very box that is being watched.
    let frame = 0;
    const watch = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    });
    watch.observe(box);
    return () => {
      cancelAnimationFrame(frame);
      watch.disconnect();
    };
  }, []);
  const unread = !read;

  const left = secondsLeft(item, tick);
  // The deadline passed and the server has not said so yet: nothing here can be a yes any more.
  // Read off the clock at the deadline itself, not at the next tick of the countdown.
  useAt(open ? item.expiresAt : undefined, now);
  const late = () => item.expiresAt !== undefined && now() >= item.expiresAt;
  const overdue = late();
  const ready = open && !guarded && !unread && !overdue;

  const [holding, setHolding] = useState(false);
  const [confirmUntil, setConfirmUntil] = useState(0);
  useAt(confirmUntil || undefined, now);
  const offering = ready && now() < confirmUntil;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const alive = useRef(true);
  const letGo = () => {
    if (timer.current !== undefined) clearTimeout(timer.current);
    timer.current = undefined;
    setHolding(false);
  };
  // Gone from the screen (folded, replaced by its own new text): a hold does not outlive it. In the
  // commit that takes the band away, not after the paint that follows: the timer could run in between.
  useLayoutEffect(
    () => () => {
      alive.current = false;
      if (timer.current !== undefined) clearTimeout(timer.current);
      timer.current = undefined;
    },
    [],
  );
  // A hold in progress stops at the deadline, with the button, and when the request stops being
  // open under it: answered somewhere else, or a no already on its way.
  useLayoutEffect(() => {
    if (overdue || !open) letGo();
  }, [overdue, open]);

  // A hold that was completed and not sent: the person did their part and has to be told.
  const [missedUntil, setMissedUntil] = useState(0);
  useAt(missedUntil || undefined, now);
  const send = () => {
    if (late()) return;
    // The sentence names one cause, and is said for that one: the request became new under the hold.
    const soon = app.approveRefusal(item.id) === "soon";
    void app.approve(item.id).then((sent) => {
      if (!sent && soon && alive.current && !late()) setMissedUntil(now() + MISSED_MS);
    });
  };

  const press = (event: PointerEvent) => {
    if (!ready || event.button !== 0 || timer.current !== undefined) return;
    setMissedUntil(0);
    setHolding(true);
    timer.current = setTimeout(() => {
      timer.current = undefined;
      setHolding(false);
      send();
    }, HOLD_MS);
  };
  // Released early: not a yes. It offers the other way, for whoever cannot hold.
  const click = (event: MouseEvent) => {
    if (event.detail === 0 || !ready) return;
    setConfirmUntil(now() + CONFIRM_MS);
  };
  // Approving is never the result of a key.
  const noKeys = (event: KeyboardEvent) => {
    if (event.key === "Enter" || event.key === " ") event.preventDefault();
  };

  const span = item.expiresAt === undefined ? 0 : item.expiresAt - item.receivedAt;
  const share = span > 0 && item.expiresAt !== undefined ? Math.min(1, Math.max(0, (item.expiresAt - tick) / span)) : 1;
  const outcome =
    item.status === "approved"
      ? words(entry.choice === "approve" ? "approval.byYou.approved" : "approval.approved")
      : item.status === "expired"
        ? words("approval.expired")
        : words(entry.choice === "deny" ? "approval.byYou.rejected" : "approval.rejected");
  const help = sending
    ? ""
    : overdue
      ? words("approval.overdueHelp")
      : now() < missedUntil
        ? words("approval.notCounted")
        : changedAt && now() < changedAt + CHANGED_MS
          ? words("notice.APPROVAL_CHANGED")
          : unread && below > 0
            ? words(below === 1 ? "approval.scroll.one" : "approval.scroll.many", { n: below })
            : guarded || unread
              ? words("approval.read")
              : words("approval.hold");
  return (
    <section
      class="ask part"
      role="alert"
      data-approval={item.id}
      data-status={item.status}
      data-version={item.version}
      data-ready={String(ready)}
      data-holding={String(holding)}
      data-changed={String(Boolean(changedAt) && now() < changedAt + CHANGED_MS)}
    >
      <div class="ask-head">
        <span class="label">{words("label.session")}</span>
        <Title env={env} session={session} item={item} />
        {left !== undefined && !resolved && (
          <span
            class={`ask-due num${overdue ? " is-over" : left <= URGENT_SECONDS ? " is-urgent" : ""}`}
            data-field="expires"
          >
            {overdue ? words("approval.overdue") : words("approval.expires", { time: clock(left) })}
          </span>
        )}
      </div>
      <pre ref={text} class="ask-text" data-more={String(below > 0)} onScroll={fit}>
        {item.text}
      </pre>
      {resolved ? (
        <p class="ask-done" data-field="outcome">
          {item.status === "approved" ? <CheckMark /> : item.status === "expired" ? <RingMark /> : <CrossMark />}
          {outcome}
        </p>
      ) : (
        <div class="ask-row">
          <button
            type="button"
            class="ask-btn ask-deny"
            data-action="deny"
            disabled={!open}
            aria-disabled={now() < denyAt}
            title={words("title.deny")}
            onClick={() => {
              if (now() >= denyAt) void app.deny(item.id);
            }}
          >
            {sending && item.sending === "deny" ? words("approval.sending") : words("approval.deny")}
          </button>
          {offering ? (
            <span class="ask-help">
              <button
                type="button"
                class="ask-btn ask-confirm"
                data-action="approve-confirm"
                title={words("title.approveConfirm")}
                onKeyDown={noKeys}
                onClick={(event) => {
                  if (event.detail !== 0 && ready) send();
                }}
              >
                {words("approval.confirm")}
              </button>
            </span>
          ) : (
            <span class="ask-help" data-field="help">
              {help}
            </span>
          )}
          <button
            type="button"
            class="ask-btn ask-approve"
            data-action="approve"
            disabled={!ready}
            title={words("title.approve")}
            onPointerDown={press}
            onPointerUp={letGo}
            onPointerLeave={letGo}
            onPointerCancel={letGo}
            onKeyDown={noKeys}
            onClick={click}
          >
            <i class="ask-fill" aria-hidden="true" />
            <span class="ask-label">
              {sending && item.sending === "approve"
                ? words("approval.sending")
                : holding
                  ? words("approval.holding")
                  : words("approval.approve")}
            </span>
          </button>
        </div>
      )}
      <div class="ask-rule" aria-hidden="true">
        <i style={{ width: `${(share * 100).toFixed(2)}%` }} />
      </div>
    </section>
  );
}

/**
 * Whose request it is and what it calls itself. A long session name gives way first, down to a
 * few letters (the header has it whole); only then the title.
 */
function Title({ env, session, item }: { env: Env; session: string; item: ApprovalView }) {
  // A request another agent made through this session says so: who asks is part of what is weighed.
  const from = item.from ? env.words("approval.from", { agent: item.from }) : "";
  return (
    <span class="ask-title">
      <b class="ask-name" title={session} style={{ minWidth: `${Math.min(session.length, 6)}ch` }}>
        {session}
      </b>
      <span class="ask-what">{item.title || env.words("approval.asks")}</span>
      {from && (
        <span class="ask-from" data-field="from" title={from}>
          {from}
        </span>
      )}
    </span>
  );
}

/** The requests behind the one being answered: who asks, how many, and when the next one expires. */
function WaitingRow({ env, entries, session }: { env: Env; entries: Entry[]; session: string }) {
  const { app, words } = env;
  const next = entries[0]!.item;
  const more = entries.length - 1;
  const left = secondsLeft(next, app.now.value);
  return (
    <div class="ask-next part" role="status" data-waiting={next.id} data-count={entries.length}>
      <span class="label">{words("label.next")}</span>
      <Title env={env} session={session} item={next} />
      {more > 0 && (
        <span class="ask-more" title={words(more === 1 ? "approval.more.one" : "approval.more.many", { n: more })}>
          +{more}
        </span>
      )}
      {left !== undefined && (
        <span class={`ask-due num${left <= URGENT_SECONDS ? " is-urgent" : ""}`}>
          {words("approval.expires", { time: clock(left) })}
        </span>
      )}
    </div>
  );
}
