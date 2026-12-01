import type { CallView } from "../../core/view.js";
import { HangUpIcon, HushIcon, MicIcon, MicOffIcon } from "./icons.js";
import { keyCaps, keysText } from "./keys.js";
import { factsOf } from "./timeline.js";
import type { Env } from "./use.js";

/** A shortcut as key caps. */
export function Keys({ accelerator, platform }: { accelerator: string; platform: string }) {
  return (
    <span class="keys">
      {keyCaps(accelerator, platform).map((cap) => (
        <kbd key={cap}>{cap}</kbd>
      ))}
    </span>
  );
}

/**
 * Mute, hush, hang up. Each sits in a slot of fixed width: a label that changes ("Mudo" to
 * "Voltar o microfone") moves nothing the pointer may be heading for.
 */
export function Controls({ env, call }: { env: Env; call: CallView }) {
  const { app, words } = env;
  const shell = app.shellState.value;
  // With the audio link down there is no voice to silence. The button keeps its place and says so.
  const noAudio = factsOf(call).linkDown && !call.hushed;
  return (
    <div class="controls part">
      <button
        type="button"
        class={`btn slot-mute${call.muted ? " btn-stop" : ""}`}
        data-action="mute"
        aria-pressed={call.muted}
        title={words(call.muted ? "title.unmute" : "title.mute")}
        onClick={() => app.toggleMute()}
      >
        {call.muted ? <MicOffIcon /> : <MicIcon />}
        <span class="btn-text">{words(call.muted ? "action.unmute" : "action.mute")}</span>
        {call.muted && shell?.muteHotkeyActive && shell.settings.muteHotkey && (
          // One chip here: the slot has no room for a cap per key.
          <kbd>{keysText(shell.settings.muteHotkey, shell.platform)}</kbd>
        )}
      </button>
      <button
        type="button"
        class={`btn slot-hush${call.hushed ? " btn-on" : noAudio ? " is-idle" : ""}`}
        data-action="hush"
        aria-pressed={call.hushed}
        aria-disabled={noAudio}
        title={words(noAudio ? "title.hushNoAudio" : call.hushed ? "title.unhush" : "title.hush")}
        onClick={() => {
          if (!noAudio) app.toggleHush();
        }}
      >
        <HushIcon />
        <span class="btn-text">{words(call.hushed ? "action.unhush" : "action.hush")}</span>
      </button>
      <span class="grow" />
      <button
        type="button"
        class="btn btn-end"
        data-action="hangup"
        title={words("title.hangup")}
        onClick={() => void app.hangUp()}
      >
        <HangUpIcon />
        <span class="btn-text">{words("action.hangup")}</span>
      </button>
    </div>
  );
}
