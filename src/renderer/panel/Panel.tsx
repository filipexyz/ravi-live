import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { approvalKey, type CallView, latestResult, openApprovals } from "../../core/view.js";
import type { App } from "../lib/app.js";
import { wordsFor } from "../lib/words.js";
import { Ended, Failed } from "./After.js";
import { Approvals, URGENT_SECONDS, useApprovals } from "./Approvals.js";
import { Controls } from "./Controls.js";
import { CallHeader } from "./Header.js";
import { DeviceMenu, FoldedStrip, Instruments, type MenuKind } from "./Instruments.js";
import { Meter } from "./meter.js";
import { LimitWarning, NoticeRow } from "./Notices.js";
import { Picker } from "./Picker.js";
import { Result } from "./Result.js";
import { Starting } from "./Starting.js";
import { Timeline } from "./timeline.js";
import { type Env, readFolded, writeFolded } from "./use.js";
import { VoiceLane } from "./VoiceLane.js";
import { WorkBand } from "./WorkBand.js";
import "./panel.css";

export interface PanelProps {
  app: App;
  /** The clock, for timers that must be exact. The demo hands in one it can stop. */
  now?: () => number;
  /** A timeline that already holds some history (the demo's scenes). */
  timeline?: Timeline;
  /** A still frame: the strips are drawn once and nothing runs. */
  still?: boolean;
}

type View = "idle" | "starting" | "call" | "ended" | "failed";

function viewOf(call: CallView): View {
  if (call.phase === "live" || call.phase === "reconnecting") return "call";
  return call.phase;
}

/**
 * The panel. Two blocks: a fixed one on the edge the window holds (header, instruments, controls)
 * and a flow that grows away from it. Every part is a direct child of the root, in one order; the
 * root's `data-anchor` alone decides which way they stack.
 */
export function Panel({ app, now = Date.now, timeline, still = false }: PanelProps) {
  const call = app.call.value;
  const shell = app.shellState.value;
  const budget = app.budget.value;
  const sessions = app.sessions.value;
  const language = shell?.settings.language ?? "pt-BR";
  const meter = useMemo(() => new Meter(app, now, timeline ?? new Timeline(), still), [app]);
  const env: Env = { app, words: wordsFor(language), language, now, meter };
  const view = viewOf(call);

  useEffect(() => app.call.subscribe(() => meter.note()), [meter]);
  // Nothing is read or drawn for a window nobody sees: the strips show a hole for the time away,
  // and `note` above keeps since when each thing has been the way it is.
  const onScreen = app.panelShown.value;
  useEffect(() => {
    if (view === "call" && onScreen) meter.start();
    else meter.stop();
  }, [view, onScreen, meter]);
  useEffect(() => () => meter.stop(), [meter]);
  useEffect(() => meter.repaint(), [shell?.dark]);

  // Folded is what the person chose last; each call starts from that choice.
  const [folded, setFolded] = useState(readFolded);
  const fold = (next: boolean) => {
    setFolded(next);
    writeFolded(next);
  };
  useLayoutEffect(() => {
    // Never folded over a request that is already waiting: folded, it has no text and no "Negar".
    if (view === "call") setFolded(readFolded() && openApprovals(app.call.value).length === 0);
  }, [view]);

  // After the panel's own first frame, whatever is drawn is drawn under a pointer that may be there.
  const drawn = useRef(false);
  useEffect(() => {
    drawn.current = true;
  }, []);

  // Things that need the person open the panel by themselves. This does not change the choice.
  const result = latestResult(call);
  const open = openApprovals(call);
  const asking = useApprovals(call, now);
  const tick = app.now.value;
  // A request in its last half minute counts again: folded, it would run out unread.
  const urgent = open.filter((item) => item.expiresAt !== undefined && item.expiresAt - tick <= URGENT_SECONDS * 1000);
  const failed = call.turns.filter((turn) => turn.state === "failed");
  const news = {
    // By what they say: a request whose words the server replaced is news like a new one.
    approvals: open.map(approvalKey),
    urgent: urgent.map((item) => item.id),
    failed: failed.map((turn) => turn.id),
    result: result?.id ?? "",
    warning: budget.warning ?? "",
    notice: call.notice ? `${call.notice.code}:${call.notice.at}` : "",
  };
  const seen = useRef<typeof news | null>(null);
  const [menu, setMenu] = useState<MenuKind | null>(null);
  useLayoutEffect(() => {
    const before = seen.current;
    seen.current = news;
    // What was already there when the panel first looked is not news.
    if (!before) return;
    const fresh = (now: string[], then: string[]) => now.some((id) => !then.includes(id));
    const asked = fresh(news.approvals, before.approvals);
    const needs =
      asked ||
      fresh(news.urgent, before.urgent) ||
      fresh(news.failed, before.failed) ||
      (news.result !== "" && news.result !== before.result) ||
      (news.warning !== "" && news.warning !== before.warning) ||
      (news.notice !== "" && news.notice !== before.notice);
    if (needs) setFolded(false);
    // The request takes the room: a list of devices left open would be in its way.
    if (asked) setMenu(null);
  }, [JSON.stringify(news)]);

  const toggleMenu = (kind: MenuKind) => {
    if (menu !== kind) void app.refreshDevices();
    setMenu(menu === kind ? null : kind);
  };
  const isFolded = view === "call" && folded;
  useEffect(() => setMenu(null), [view, isFolded]);
  useEffect(() => {
    if (!menu) return;
    const outside = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target?.closest("[data-menu], [data-device]")) setMenu(null);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [menu]);

  // Dismissed by the person, for this call only: one result, one warning.
  const [closedResult, setClosedResult] = useState("");
  const [acked, setAcked] = useState("");
  const callKey = `${call.callId ?? ""}:${call.startedAt ?? ""}`;
  const warningKey = `${callKey}:${budget.warning ?? ""}`;
  const resultKey = `${callKey}:${result?.id ?? ""}`;
  // How many times this call has explained why the person's own words come late. Kept here: the
  // voice lane is not on screen while the panel is folded.
  const said = useRef({ call: "", times: 0, pending: false });
  const requested = asking.length > 0;

  return (
    <div
      data-panel
      class="panel"
      data-view={view}
      data-anchor={shell?.panelAnchor ?? "top"}
      data-folded={String(isFolded)}
      data-phase={call.phase}
      data-step={call.step ?? ""}
      data-link={call.link}
      data-stream={String(call.streamUp)}
      data-muted={String(call.muted)}
      data-hushed={String(call.hushed)}
      data-failure={call.failure?.code ?? ""}
      data-end-reason={call.endReason ?? ""}
      data-sessions={sessions.status}
      data-sessions-failure={sessions.failure?.code ?? ""}
      data-asking={String(view === "call" && requested)}
    >
      {/* The glass, on a page: four thin layers of blur under the tint. Elsewhere it is not drawn. */}
      <div class="glass" aria-hidden="true">
        <span class="glass-pass" />
        <span class="glass-pass" />
        <span class="glass-pass" />
        <span class="glass-pass glass-tint" />
      </div>
      {view === "idle" && <Picker env={env} menu={menu} onMenu={toggleMenu} onCloseMenu={() => setMenu(null)} />}
      {view === "starting" && <Starting env={env} call={call} />}
      {view === "failed" && <Failed env={env} call={call} />}
      {view === "ended" && <Ended env={env} call={call} />}
      {view === "call" && (
        <>
          <CallHeader env={env} call={call} budget={budget} folded={folded} onFold={fold} />
          {folded ? (
            <FoldedStrip env={env} call={call} />
          ) : (
            <>
              <Instruments env={env} call={call} menu={menu} onMenu={toggleMenu} />
              <Controls env={env} call={call} />
              {menu && <DeviceMenu env={env} kind={menu} onClose={() => setMenu(null)} />}
              {call.notice && <NoticeRow env={env} notice={call.notice} />}
              {budget.warning && acked !== warningKey && (
                <LimitWarning env={env} budget={budget} reduced={requested} onAck={() => setAcked(warningKey)} />
              )}
              <VoiceLane env={env} call={call} said={said} />
              {/* While a request waits, everything else gives it room: it must show whole, buttons and all. */}
              <WorkBand env={env} call={call} reduced={requested} />
              <Approvals env={env} entries={asking} session={call.session} appeared={drawn.current} />
              {result && closedResult !== resultKey && !(requested && menu) && (
                <Result
                  env={env}
                  turn={result}
                  session={call.session}
                  reduced={requested}
                  onClose={() => setClosedResult(resultKey)}
                />
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
