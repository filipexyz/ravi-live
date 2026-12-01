import { useEffect, useRef, useState } from "preact/hooks";
import type { Words } from "../lib/words.js";
import { heldModifiers, type KeyPlatform, modifierCap, recordKey } from "./accelerator.js";
import { Keys } from "./parts.js";

export type Refusal = "modifier" | "key" | "same";

/** What a recorder is doing right now: nothing, waiting for keys, or refusing the ones it got. */
export type RecorderStatus = "recording" | Refusal | null;

/**
 * One shortcut: click, press the keys, done. It refuses what the shell would drop, and a
 * combination the app's other shortcut already has. Escape and clicking away cancel.
 *
 * It draws only its own row. What it has to say while recording goes up through `onStatus`, to a
 * place that is always there: a line that came and went under the box would push the next
 * shortcut down just as the person reaches for it.
 */
export function ShortcutRecorder({
  id,
  name,
  value,
  other,
  platform,
  clearable,
  after,
  words,
  onSave,
  onStatus,
}: {
  id: string;
  name: string;
  value: string;
  /** The app's other shortcut: two on the same keys would leave one of them dead. */
  other: string;
  platform: KeyPlatform;
  clearable?: boolean;
  /** It comes under another shortcut. */
  after?: boolean;
  words: Words;
  onSave: (accelerator: string) => void;
  onStatus: (status: RecorderStatus) => void;
}) {
  const [recording, setRecording] = useState(false);
  const [held, setHeld] = useState<string[]>([]);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const box = useRef<HTMLButtonElement>(null);
  const status: RecorderStatus = recording ? (refusal ?? "recording") : null;
  useEffect(() => onStatus(status), [status]);

  const stop = () => {
    setRecording(false);
    setHeld([]);
    setRefusal(null);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (!recording) return;
    if (event.code === "Escape") {
      event.preventDefault();
      stop();
      return;
    }
    // Plain Tab walks on: the recorder must not trap the keyboard.
    if (event.code === "Tab" && !event.ctrlKey && !event.altKey && !event.metaKey) {
      stop();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    const recorded = recordKey(event, platform);
    setHeld(recorded.modifiers);
    if (recorded.kind === "held") return;
    if (recorded.kind === "refused") {
      setRefusal(recorded.reason);
      return;
    }
    if (recorded.accelerator === other) {
      setRefusal("same");
      return;
    }
    stop();
    if (recorded.accelerator !== value) onSave(recorded.accelerator);
  };

  const onKeyUp = (event: KeyboardEvent) => {
    if (!recording) return;
    event.preventDefault();
    setHeld(heldModifiers(event, platform));
  };

  return (
    <div class={after ? "shortcut after" : "shortcut"} data-shortcut={id} data-recording={String(recording)}>
      <span class="shortcut-name" id={`shortcut-${id}`}>
        {name}
      </span>
      <button
        ref={box}
        type="button"
        class="recorder"
        data-action="record"
        aria-labelledby={`shortcut-${id}`}
        aria-pressed={recording}
        title={recording ? words("recorder.cancel") : words("recorder.record", { name })}
        onClick={(event) => {
          // The keys go to whatever has the keyboard, and a click does not always give it.
          event.currentTarget.focus();
          if (recording) stop();
          else setRecording(true);
        }}
        onKeyDown={onKeyDown}
        onKeyUp={onKeyUp}
        onBlur={stop}
      >
        {recording ? (
          <>
            {held.length > 0 && (
              <span class="keys">
                {held.map((modifier) => (
                  <kbd key={modifier} class="key">
                    {modifierCap(modifier, platform)}
                  </kbd>
                ))}
              </span>
            )}
            <span class={held.length > 0 ? "recorder-word beside" : "recorder-word"}>{words("recorder.press")}</span>
          </>
        ) : value ? (
          <Keys accelerator={value} platform={platform} />
        ) : (
          <span class="recorder-word">{words("recorder.none")}</span>
        )}
      </button>
      {clearable && value && !recording ? (
        <button
          type="button"
          class="clear"
          data-action="clear-shortcut"
          title={words("recorder.clear")}
          aria-label={words("recorder.clear")}
          onClick={() => {
            // This button goes away with the shortcut: the keyboard stays on the box it cleared.
            box.current?.focus();
            onSave("");
          }}
        >
          <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true">
            <path d="M2 2 8 8M8 2 2 8" />
          </svg>
        </button>
      ) : (
        <span />
      )}
    </div>
  );
}
