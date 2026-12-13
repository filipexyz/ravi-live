import { useEffect, useRef } from "preact/hooks";
import { activeTurns, type CallView, latestResult, openApprovals } from "../../core/view.js";
import type { AudioDevice } from "../lib/devices.js";
import { since, splitName } from "./format.js";
import { CheckMark, ChevronIcon } from "./icons.js";
import type { Meter } from "./meter.js";
import type { Lane } from "./strips.js";
import { factsOf, lastNewsAt, sessionClock } from "./timeline.js";
import type { Env } from "./use.js";

export type MenuKind = "mic" | "output";

/** The session is "ready" in the strip's name column for this long after a result lands. */
const READY_MS = 6000;

/** One strip. The meter paints it; here it only gets its place and its words. */
export function Strip({ meter, lane, label }: { meter: Meter; lane: Lane; label: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => (canvas.current ? meter.attach(lane, canvas.current) : undefined), [meter, lane]);
  return <canvas ref={canvas} class="strip" role="img" aria-label={label} />;
}

/**
 * What the session is doing, in one or two words. Also the words for its strip. News of the session
 * comes over the event stream alone: while that is down the words are the last thing known, and
 * when nothing was known to be going on they say so instead of calling the session free.
 */
export function sessionState(
  env: Env,
  call: CallView,
): { text: string; time?: string; tone: "" | "work" | "mark" | "stale" } {
  const { app, words, meter } = env;
  const tick = app.now.value;
  if (openApprovals(call).length > 0) return { text: words("session.waiting"), tone: "mark" };
  const staleSince = meter.timeline.since("stale");
  const active = activeTurns(call);
  const running = active.find((turn) => turn.state === "running");
  if (running) {
    // With no news from the session the clock stops at the last thing known.
    return {
      text: words("work.running"),
      time: since(sessionClock(call, tick, staleSince), running.startedAt),
      tone: "work",
    };
  }
  if (active.length > 0) return { text: words("work.queued"), tone: "" };
  if (factsOf(call).stale) {
    return {
      text: words("session.noNews"),
      time: words("link.since", { time: since(tick, lastNewsAt(call, staleSince)) }),
      tone: "stale",
    };
  }
  const result = latestResult(call);
  if (result?.endedAt !== undefined && tick - result.endedAt < READY_MS) return { text: words("work.done"), tone: "" };
  return { text: words("session.free"), tone: "" };
}

/** Three rows on one time axis: the person, Ravi, the session. */
export function Instruments({
  env,
  call,
  menu,
  onMenu,
}: {
  env: Env;
  call: CallView;
  menu: MenuKind | null;
  onMenu: (kind: MenuKind) => void;
}) {
  const { words, meter } = env;
  const speaking = meter.speaking.value;
  const facts = factsOf(call);
  const session = sessionState(env, call);
  const micState = facts.linkDown
    ? words("device.noSignal")
    : call.muted
      ? words("state.muted")
      : speaking === "you"
        ? words("strip.speaking")
        : words("strip.quiet");
  const outputState = facts.linkDown
    ? words("device.noSignal")
    : call.hushed
      ? words("label.hushed")
      : speaking === "ravi"
        ? words("strip.speaking")
        : words("strip.quiet");
  return (
    <div class="inst part">
      <div class="inst-row">
        <span class={`label${call.muted ? " is-stop" : ""}`}>{words(call.muted ? "state.muted" : "label.mic")}</span>
        <DeviceName env={env} kind="mic" open={menu === "mic"} onMenu={onMenu} noSignal={facts.linkDown} />
        <Strip meter={meter} lane="you" label={words("strip.mic", { state: micState })} />
      </div>
      <div class="inst-row">
        <span class="label">{words(call.hushed ? "label.hushed" : "device.output")}</span>
        <DeviceName env={env} kind="output" open={menu === "output"} onMenu={onMenu} noSignal={facts.linkDown} />
        <Strip meter={meter} lane="ravi" label={words("strip.output", { state: outputState })} />
      </div>
      <div class="inst-row">
        <span class="label">{words("label.session")}</span>
        <span class="inst-name" data-field="session-state">
          <span
            class={
              session.tone === "mark" ? "chip chip-mark" : `inst-state${session.tone === "work" ? " is-work" : ""}`
            }
            data-tone={session.tone}
          >
            {session.text}
            {session.time && <span class="num"> {session.time}</span>}
          </span>
        </span>
        <Strip
          meter={meter}
          lane="work"
          label={words("strip.session", { state: session.time ? `${session.text} ${session.time}` : session.text })}
        />
      </div>
    </div>
  );
}

/** Folded: the same three lanes pressed into one thin row. */
export function FoldedStrip({ env, call }: { env: Env; call: CallView }) {
  const session = sessionState(env, call);
  return (
    <div class="folded part">
      <Strip meter={env.meter} lane="all" label={env.words("strip.all", { state: session.text })} />
    </div>
  );
}

/** The name of the device in use. A click opens the list of the others. */
export function DeviceName({
  env,
  kind,
  open,
  onMenu,
  noSignal = false,
}: {
  env: Env;
  kind: MenuKind;
  open: boolean;
  onMenu: (kind: MenuKind) => void;
  noSignal?: boolean;
}) {
  const { app, words } = env;
  const name = (kind === "mic" ? app.micLabel.value : app.outputLabel.value) || words("device.default");
  const action = words(kind === "mic" ? "device.changeMic" : "device.changeOutput");
  const { head, tail } = splitName(name);
  return (
    <span class="inst-name">
      <button
        type="button"
        class="device"
        data-device={kind}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={`${name}. ${action}.`}
        onClick={() => onMenu(kind)}
      >
        <span class="device-label">
          <span class="device-head">{head}</span>
          {tail && <span class="device-tail">{tail}</span>}
        </span>
        <ChevronIcon size={9} up={open} />
      </button>
      {noSignal && <span class="nosignal">{words("device.noSignal")}</span>}
    </span>
  );
}

/** Every microphone (or output) by name. It is part of the flow: it never moves the controls. */
export function DeviceMenu({ env, kind, onClose }: { env: Env; kind: MenuKind; onClose: () => void }) {
  const { app, words } = env;
  const devices = kind === "mic" ? app.devices.value.mics : app.devices.value.outputs;
  // The check is on what is in use: during a call, the device the call is on.
  const chosen = kind === "mic" ? app.micInUse.value : app.outputInUse.value;
  const choose = (device: AudioDevice | undefined) => {
    onClose();
    void (kind === "mic" ? app.chooseMic(device) : app.chooseOutput(device));
  };
  // Names are only readable once the microphone was allowed: until then there is the default alone.
  const entries = devices.length ? devices : [{ id: "default", label: "", isDefault: true }];
  return (
    <div class="menu part" data-menu={kind}>
      <span class="label">{words(kind === "mic" ? "label.mic" : "device.output")}</span>
      <div class="menu-list" role="listbox" aria-label={words(kind === "mic" ? "device.mic" : "device.output")}>
        {entries.map((device) => {
          const selected = device.isDefault ? !chosen : chosen?.id === device.id;
          const text = device.isDefault
            ? device.label
              ? `${words("device.default")} (${device.label})`
              : words("device.default")
            : device.label;
          return (
            <button
              key={device.id}
              type="button"
              role="option"
              class="menu-item"
              aria-selected={selected}
              title={text}
              onClick={() => choose(device.isDefault ? undefined : device)}
            >
              <span class="menu-check">{selected && <CheckMark />}</span>
              <span class="menu-text">{text}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
