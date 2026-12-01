import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { DEFAULT_SETTINGS } from "../../shared/shell.js";
import type { Words } from "../lib/words.js";
import { daysSince, KEY_DAYS } from "./check-rows.js";
import type { SettingsModel } from "./model.js";
import { Rich, Row, Sign } from "./parts.js";
import { Summon, TestResult } from "./TestResult.js";

interface PartProps {
  model: SettingsModel;
  words: Words;
}

/** Pairing: the three steps while there is no key, what is stored once there is one. */
export function PairingTab({ model, words }: PartProps) {
  const state = model.state.value;
  const view = model.view.value;
  const paired = model.paired.value;
  const part = useRef<HTMLElement>(null);
  const before = useRef(view);
  // "Esquecer" went away with the pairing it forgot. The keyboard must not be left nowhere: it
  // goes to where the next key is typed.
  useLayoutEffect(() => {
    const forgotten = before.current === "stored" && view === "form";
    before.current = view;
    if (forgotten && document.activeElement === document.body) {
      part.current?.querySelector<HTMLInputElement>('input[name="key"]')?.focus();
    }
  }, [view]);
  if (!state) return null;
  return (
    <section ref={part} class="part" data-view={view}>
      {state.pairing.unreadable && (
        <p class="notice" data-notice="unreadable" role="status">
          <Sign kind="stopped" line={20} />
          <span>{words("pairing.unreadable")}</span>
        </p>
      )}
      <header class="head">
        <h1 class="title">{words(paired ? "pairing.title.paired" : "pairing.title")}</h1>
        <p class="lead">{words(paired ? "pairing.lead.paired" : "pairing.lead")}</p>
      </header>
      {view !== "form" && <Stored model={model} words={words} />}
      {view !== "stored" && <Steps model={model} words={words} />}
    </section>
  );
}

/** The steps: where the server is, this Mac's key, the test that pairs. */
function Steps({ model, words }: PartProps) {
  const view = model.view.value;
  const busy = model.busy.value !== null;
  const result = model.result.value;
  const code = result?.check.code;
  const whole = view === "form";
  const paired = model.paired.value;
  // The key is stored and cannot be typed again: the button tests it instead of asking for it.
  const stored = model.testsStored.value;
  // One strong button at a time: not this one while a question is open, or once it has paired.
  const settled = code === "INSECURE_ADDRESS" || (code === "OK" && !model.key.value);
  const addressField = useRef<HTMLInputElement>(null);
  const keyField = useRef<HTMLInputElement>(null);

  // After a test that stopped, the caret goes where the fix is.
  useEffect(() => {
    if (code === "BAD_ADDRESS") addressField.current?.focus();
    if (code === "NO_KEY" || code === "KEY_INVALID" || code === "KEY_EXPIRED") keyField.current?.focus();
  }, [result]);
  // "Trocar a chave" went away under the click: the keyboard goes to the field it opened.
  useLayoutEffect(() => {
    if (!whole) keyField.current?.focus();
  }, [whole]);

  return (
    <form
      class="steps"
      autocomplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        void model.submit();
      }}
    >
      {whole && (
        <Row number={1} label={words("pairing.server")} data-row="server">
          <div class="field">
            <input
              ref={addressField}
              class="field-input"
              name="address"
              type="text"
              inputMode="url"
              autocomplete="off"
              autocapitalize="off"
              spellcheck={false}
              aria-label={words("pairing.server.name")}
              placeholder={DEFAULT_SETTINGS.serverUrl}
              value={model.address.value}
              readOnly={busy}
              onInput={(event) => model.typeAddress(event.currentTarget.value)}
            />
            {model.foundHere.value ? (
              <span class="field-note" data-found="true">
                <Sign kind="passed" />
                {words("pairing.server.found")}
              </span>
            ) : (
              model.search.value === "running" && <span class="field-note">{words("pairing.server.searching")}</span>
            )}
          </div>
          {model.nothingHere.value && <p class="hint after">{words("pairing.server.none")}</p>}
        </Row>
      )}

      <Row number={whole ? 2 : undefined} label={words(whole ? "pairing.key" : "stored.newKey")} data-row="key">
        <p class="hint">
          <b class="strong">{words("pairing.key.rule")}</b>{" "}
          <Rich
            text={words("pairing.key.how")}
            slots={{ contact: <code class="code">{words("pairing.key.contact")}</code> }}
          />
        </p>
        <Command model={model} words={words} />
        <div class="field after">
          <input
            ref={keyField}
            class="field-input"
            name="key"
            type="password"
            autocomplete="off"
            spellcheck={false}
            aria-label={words("pairing.key")}
            placeholder={words("pairing.key.placeholder")}
            value={model.key.value}
            readOnly={busy}
            onInput={(event) => model.typeKey(event.currentTarget.value)}
          />
        </div>
      </Row>

      <Row number={whole ? 3 : undefined} label={words("pairing.test")} data-row="test">
        <div class="actions">
          {/* Busy, it stays a button the keyboard can rest on: the model ignores a second press. */}
          <button
            type="submit"
            class={settled ? "button slot" : "button primary slot"}
            data-action="pair"
            data-does={stored ? "test" : "pair"}
            aria-disabled={busy}
          >
            {busy ? words("pairing.busy") : words(stored ? "stored.test" : "pairing.pair")}
          </button>
          {whole ? (
            // Under a title that says "paired" this rule would read as doubt about it.
            !paired && <span class="aside">{words("pairing.rule")}</span>
          ) : (
            <button
              type="button"
              class="button"
              data-action="keep"
              disabled={busy}
              onClick={() => model.cancelChange()}
            >
              {words("stored.keep")}
            </button>
          )}
        </div>
        <TestResult model={model} words={words} summon={whole} />
      </Row>
    </form>
  );
}

/** The command that creates a key, ready to copy. The person still has to name their contact. */
function Command({ model, words }: PartProps) {
  const [copied, setCopied] = useState(false);
  const contact = words("pairing.key.contact");
  const command = `ravi voice devices pair --contact ${contact} --label "Mac" --session main --execute`;
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <div class="command">
      <code class="command-text">
        <span class="command-prompt" aria-hidden="true">
          ${" "}
        </span>
        {command}
      </code>
      <button
        type="button"
        class="chip"
        data-action="copy-command"
        title={words("pairing.key.copy", { contact })}
        onClick={() => void model.shell.copyText(command).then(() => setCopied(true))}
      >
        {words(copied ? "action.copied" : "action.copy")}
      </button>
    </div>
  );
}

/** What this Mac holds, and the three things to do with it. */
function Stored({ model, words }: PartProps) {
  const state = model.state.value;
  const view = model.view.value;
  const asked = model.forgetAsked.value;
  const keep = useRef<HTMLButtonElement>(null);
  const forget = useRef<HTMLButtonElement>(null);
  const change = useRef<HTMLButtonElement>(null);
  const before = useRef({ asked: false, view });
  // A button that was just pressed goes away, and the keyboard must not be left nowhere. On the
  // question it goes to the safe answer: Return on a question just asked forgets nothing.
  useLayoutEffect(() => {
    const was = before.current;
    if (asked) keep.current?.focus();
    else if (was.asked) forget.current?.focus();
    if (view === "stored" && was.view === "change") change.current?.focus();
    before.current = { asked, view };
  }, [asked, view]);
  if (!state) return null;

  const busy = model.busy.value;
  const days = daysSince(state.pairing.savedAt, model.now());
  const since =
    days === null
      ? ""
      : days === 0
        ? words("stored.today")
        : days === 1
          ? words("stored.yesterday")
          : words("stored.days", { days });
  const old = days !== null && days >= KEY_DAYS;

  return (
    <div class="stored">
      <div class="facts">
        <Row label={words("stored.server")} data-row="stored-server">
          <span class="mono">{state.settings.serverUrl}</span>
        </Row>
        <Row label={words("stored.key")} class="tight" data-row="stored-key">
          <span class="mono">…{state.pairing.hint ?? ""}</span>
        </Row>
        <Row label={words("stored.saved")} class="tight" data-row="stored-saved">
          <span class="saved" data-old={String(old)}>
            {since && <b class="strong">{since}. </b>}
            {words(old ? "stored.old" : "stored.rule")}
          </span>
        </Row>
      </div>

      {view === "stored" && (
        <>
          <Row data-row="test">
            <div class="actions">
              <button
                type="button"
                class="button slot"
                data-action="test"
                aria-disabled={busy !== null}
                onClick={() => void model.test()}
              >
                {busy === "test" ? words("pairing.busy") : words("stored.test")}
              </button>
              <button
                ref={change}
                type="button"
                class="button"
                data-action="change"
                disabled={busy !== null}
                onClick={() => model.startChange()}
              >
                {words("stored.change")}
              </button>
            </div>
            <TestResult model={model} words={words} />
          </Row>

          <Row label={words("stored.panel")} class="apart" data-row="panel">
            <Summon model={model} words={words} />
          </Row>

          <Row class="apart" data-row="forget">
            {asked ? (
              <div
                class="verdict"
                data-verdict="question"
                role="alertdialog"
                aria-label={words("forget.ask")}
                onKeyDown={(event) => {
                  // Esc is the safe answer.
                  if (event.key !== "Escape" || busy !== null) return;
                  event.preventDefault();
                  model.cancelForget();
                }}
              >
                <Sign kind="question" line={22} />
                <p class="say">{words("forget.ask")}</p>
                <p class="fix">{words("forget.body")}</p>
                <div class="actions after">
                  <button
                    type="button"
                    class="button danger"
                    data-action="forget-confirm"
                    disabled={busy !== null}
                    onClick={() => void model.forget()}
                  >
                    {words("forget.confirm")}
                  </button>
                  <button
                    ref={keep}
                    type="button"
                    class="button"
                    data-action="forget-cancel"
                    onClick={() => model.cancelForget()}
                  >
                    {words("forget.cancel")}
                  </button>
                </div>
              </div>
            ) : (
              <button
                ref={forget}
                type="button"
                class="button danger"
                data-action="forget"
                disabled={busy !== null}
                onClick={() => model.askForget()}
              >
                {words("stored.forget")}
              </button>
            )}
          </Row>
        </>
      )}
    </div>
  );
}
