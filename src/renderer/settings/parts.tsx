import type { ComponentChildren } from "preact";
import { type KeyPlatform, keyCaps } from "./accelerator.js";

/** The small pieces the three parts of the window share. */

export type SignKind = "passed" | "stopped" | "question" | "running";

/**
 * One drawn sign per outcome. Shape tells them apart; colour only confirms. `line` is the line
 * height of the text beside it, so the sign sits on the middle of the first line.
 */
export function Sign({ kind, line, label }: { kind: SignKind; line?: 18 | 20 | 22; label?: string }) {
  return (
    <svg
      class={line ? `sign line-${line}` : "sign"}
      data-sign={kind}
      viewBox="0 0 14 14"
      width="14"
      height="14"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : "true"}
    >
      {kind === "passed" && <path d="M2.5 7.4 5.6 10.4 11.5 3.8" />}
      {kind === "stopped" && <path d="M3.2 3.2 10.8 10.8M10.8 3.2 3.2 10.8" />}
      {kind === "question" && <circle cx="7" cy="7" r="4.4" />}
      {kind === "running" && <path d="M4 2.8 11 7 4 11.2Z" />}
    </svg>
  );
}

/** A shortcut as key caps, one per key. */
export function Keys({ accelerator, platform }: { accelerator: string; platform: KeyPlatform }) {
  return (
    <span class="keys">
      {keyCaps(accelerator, platform).map((cap, index) => (
        <kbd key={`${index}:${cap}`} class="key">
          {cap}
        </kbd>
      ))}
    </span>
  );
}

/** A sentence from the catalog with something drawn in the place of each `{name}`. */
export function Rich({ text, slots }: { text: string; slots: Record<string, ComponentChildren> }) {
  return (
    <>
      {text.split(/(\{\w+\})/g).map((part) => {
        const name = /^\{(\w+)\}$/.exec(part)?.[1];
        return name && name in slots ? slots[name] : part;
      })}
    </>
  );
}

/** One row of the window: a small-caps label in the margin, the rest beside it. */
export function Row({
  label,
  number,
  children,
  ...rest
}: {
  label?: string;
  number?: number;
  children: ComponentChildren;
  /** "tight" sits close under the row before it; "apart" starts a new group under a hairline. */
  class?: "tight" | "apart";
  "data-row"?: string;
}) {
  return (
    <div {...rest} class={rest.class ? `row ${rest.class}` : "row"}>
      <div class="row-label">
        {number !== undefined && <span class="row-number">{number}</span>}
        {label && <span>{label}</span>}
      </div>
      <div class="row-body">{children}</div>
    </div>
  );
}

export interface Choice<T extends string> {
  value: T;
  label: string;
}

/** A few choices side by side, one of them taken. Native radios underneath, so the arrows work. */
export function Segmented<T extends string>({
  name,
  label,
  value,
  choices,
  onChoose,
}: {
  name: string;
  label: string;
  value: T;
  choices: Array<Choice<T>>;
  onChoose: (value: T) => void;
}) {
  return (
    <div class="segmented" role="radiogroup" aria-label={label}>
      {choices.map((choice) => (
        <label key={choice.value} class="segment">
          <input
            class="segment-input"
            type="radio"
            name={name}
            value={choice.value}
            checked={choice.value === value}
            onChange={() => onChoose(choice.value)}
          />
          <span class="segment-text">{choice.label}</span>
        </label>
      ))}
    </div>
  );
}

/** A box to tick, with its sentence. */
export function Tick({
  name,
  checked,
  onChange,
  children,
}: {
  name: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: ComponentChildren;
}) {
  return (
    <label class="tick">
      <input
        class="tick-box"
        type="checkbox"
        name={name}
        checked={checked}
        onChange={(event) => {
          const wanted = event.currentTarget.checked;
          // The box shows what the shell says, not what was clicked: it moves when the state does.
          event.currentTarget.checked = checked;
          onChange(wanted);
        }}
      />
      <span class="tick-text">{children}</span>
    </label>
  );
}
