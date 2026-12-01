import { render } from "preact";
import { clock } from "../core/budget.js";
import { describeTool } from "../core/tools.js";
import { activeTurns, isInCall, latestResult, openApprovals } from "../core/view.js";
import { App } from "./lib/app.js";

/** Bench surface: every fact and every control, no design. Replaced by the real panel. */
const app = new App({ demo: new URLSearchParams(location.search).has("demo") || undefined });

function Bench() {
  const call = app.call.value;
  const sessions = app.sessions.value;
  const budget = app.budget.value;
  const inCall = isInCall(call);
  const result = latestResult(call);
  return (
    <div
      data-panel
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
      style={{ font: "13px system-ui", padding: "10px", color: "#ddd", background: "#16181d", minHeight: "60px" }}
    >
      <div>
        <b data-field="session">{call.session || app.selected.value}</b> · {call.phase}
        {call.step ? `:${call.step}` : ""} · <span data-field="clock">{clock(budget.elapsedSeconds)}</span> ·{" "}
        <span data-field="mic">{app.micLabel.value}</span> → <span data-field="output">{app.outputLabel.value}</span>
      </div>
      {!inCall && (
        <div>
          {sessions.items.map((item) => (
            <button
              key={item.name}
              type="button"
              data-session={item.name}
              onClick={() => void app.startCall(item.name)}
            >
              {item.name}
            </button>
          ))}
          {(call.phase === "ended" || call.phase === "failed") && (
            <button type="button" data-action="dismiss" onClick={() => app.dismiss()}>
              ok
            </button>
          )}
        </div>
      )}
      {inCall && (
        <div>
          <button type="button" data-action="mute" onClick={() => app.toggleMute()}>
            mudo
          </button>
          <button type="button" data-action="hush" onClick={() => app.toggleHush()}>
            calar
          </button>
          <button type="button" data-action="cancel" onClick={() => void app.cancelWork()}>
            cancelar
          </button>
          <button type="button" data-action="hangup" onClick={() => void app.hangUp()}>
            encerrar
          </button>
        </div>
      )}
      <ol data-lane="voice">
        {call.captions.slice(-4).map((line) => (
          <li key={line.id} data-who={line.who}>
            {line.who}: {line.text}
          </li>
        ))}
      </ol>
      <ol data-lane="work">
        {activeTurns(call).map((turn) => (
          <li key={turn.id} data-turn={turn.id} data-state={turn.state}>
            {turn.state}: {turn.request} [
            {turn.tools.map((step) => `${describeTool(step.name).activity}${step.endedAt ? "✓" : "…"}`).join(" ")}]
          </li>
        ))}
      </ol>
      {openApprovals(call).map((item) => (
        <div key={item.id} data-approval={item.id} data-status={item.status}>
          <pre style={{ whiteSpace: "pre-wrap" }}>{item.text}</pre>
          <button
            type="button"
            data-action="approve"
            disabled={app.now.value < app.approveReadyAt(item.id)}
            onClick={() => void app.approve(item.id)}
          >
            aprovar
          </button>
          <button type="button" data-action="deny" onClick={() => void app.deny(item.id)}>
            negar
          </button>
        </div>
      ))}
      {result && (
        <pre data-result={result.id} style={{ whiteSpace: "pre-wrap" }}>
          {result.fullText ?? result.spokenText}
        </pre>
      )}
      {call.notice && <div data-notice={call.notice.code}>{call.notice.code}</div>}
    </div>
  );
}

const root = document.getElementById("root")!;
render(<Bench />, root);
void app.init().then(() => {
  const panel = root.querySelector<HTMLElement>("[data-panel]");
  if (!panel) return;
  const report = () =>
    void app.shell.resizePanel({ width: 440, height: Math.ceil(panel.getBoundingClientRect().height) });
  new ResizeObserver(report).observe(panel);
  report();
});

// Reached by tests to read the two levels, which never go through the DOM.
(window as unknown as { __raviApp: App }).__raviApp = app;
