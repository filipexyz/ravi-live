import type { CallView, StartStep } from "../../core/view.js";
import { since } from "./format.js";
import { PlainHeader } from "./Header.js";
import { CheckMark, DotMark, PlayMark } from "./icons.js";
import { type Env, useAt } from "./use.js";

const ORDER: StartStep[] = ["mic", "offer", "server", "media"];
/** A double click on a session row must not cancel the call its first click started. */
export const SETTLE_MS = 500;

/** The call is opening: the four real steps, one of them current. */
export function Starting({ env, call }: { env: Env; call: CallView }) {
  const { app, words, now, meter } = env;
  const tick = app.now.value;
  const current = ORDER.indexOf(call.step ?? "mic");
  const armedAt = (meter.timeline.since("phase") ?? now()) + SETTLE_MS;
  useAt(armedAt, now);
  const armed = now() >= armedAt;
  return (
    <>
      <PlainHeader env={env} name={call.session} shape="hollow" state={words("link.connecting")} gear={false} />
      <ol class="inst inst-steps part">
        {ORDER.map((step, index) => {
          const state = index < current ? "done" : index === current ? "running" : "wait";
          return (
            <li key={step} class={`step is-${state}`} data-step={step} data-state={state}>
              <span class="when num">{state === "running" ? since(tick, meter.timeline.since("step")) : ""}</span>
              <span class="what">
                {state === "done" ? <CheckMark /> : state === "running" ? <PlayMark /> : <DotMark />}
                <span class="what-text">{words(`step.${step}`)}</span>
                {state === "running" && <i class="cursor" aria-hidden="true" />}
              </span>
            </li>
          );
        })}
      </ol>
      <div class="controls part">
        <span class="grow" />
        <button
          type="button"
          class="btn"
          data-action="hangup"
          aria-disabled={!armed}
          title={words("title.cancelStart")}
          onClick={() => {
            if (now() >= armedAt) void app.hangUp();
          }}
        >
          <span class="btn-text">{words("action.cancelShort")}</span>
        </button>
      </div>
    </>
  );
}
