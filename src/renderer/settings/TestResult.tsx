import { Fragment } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import type { WordKey, Words } from "../lib/words.js";
import { type CheckOutcome, readCheck } from "./check-rows.js";
import type { SettingsModel, TestResult as Tested } from "./model.js";
import { Keys, Rich, Sign } from "./parts.js";

const ENGINES_COMMAND = "ravi voice engines check";

/** The command each fix points at, where it names one. */
const FIX_COMMAND: Partial<Record<CheckOutcome, string>> = {
  NO_SESSIONS: "--session main",
  LIVE_NOT_READY: ENGINES_COMMAND,
};

/**
 * What a test found: the facts that came back as rows, then one sentence. While it runs there is
 * a single row, because the answer comes back whole: the window cannot know which step it is on.
 */
export function TestResult({ model, words, summon }: { model: SettingsModel; words: Words; summon?: boolean }) {
  const busy = model.busy.value;
  const result = model.result.value;
  const box = useRef<HTMLDivElement>(null);
  // A long result must not end under the fold: the verdict and what to do next come into view.
  useLayoutEffect(() => {
    if (result && !busy) box.current?.scrollIntoView({ block: "nearest" });
  }, [result, busy]);
  return (
    <div ref={box} class="result" aria-live="polite">
      {(busy === "pair" || busy === "test") && (
        <ol class="checks">
          <li class="check" data-state="running">
            <Sign kind="running" line={20} />
            <span>
              {words("row.testing")}
              <i class="cursor" aria-hidden="true" />
            </span>
          </li>
        </ol>
      )}
      {!busy && result && <Outcome model={model} words={words} result={result} summon={summon} />}
    </div>
  );
}

function Outcome({
  model,
  words,
  result,
  summon,
}: {
  model: SettingsModel;
  words: Words;
  result: Tested;
  summon?: boolean;
}) {
  const reading = readCheck(result.check);
  const stopped = reading.stopped;
  // An accepted key is stored even when a later step fails: say so, or the title would mislead.
  const storedAnyway = result.by === "pair" && result.check.authorized && !reading.ok;
  const fixKey = (outcome: CheckOutcome): WordKey =>
    outcome === "NO_KEY" && result.by === "test" ? "fix.NO_KEY.stored" : (`fix.${outcome}` as WordKey);
  // With a key stored, the one that is missing is the new one.
  const sayKey = (outcome: CheckOutcome): WordKey =>
    outcome === "NO_KEY" && result.by === "pair" && model.paired.value
      ? "check.NO_KEY.new"
      : (`check.${outcome}` as WordKey);
  const secure = result.address.trim().replace(/^http:/i, "https:");
  return (
    <>
      {reading.passed.length > 0 && (
        <ol class="checks">
          {reading.passed.map((row) => (
            <li key={row.step} class="check" data-step={row.step} data-state="passed">
              <Sign kind="passed" line={20} label={words("row.passed")} />
              <span>
                {row.step === "server" && words("row.server")}
                {row.step === "server" && row.version && (
                  <span class="check-more"> {words("row.version", { version: row.version })}</span>
                )}
                {row.step === "key" && words("row.key")}
                {row.step === "sessions" && (
                  <>
                    {words(row.sessions?.length === 1 ? "row.session" : "row.sessions")}
                    {row.sessions?.map((name, index, all) => (
                      // The comma stays with its name and the space between two names is where a
                      // long list breaks: never inside a name, unless one alone is wider than the line.
                      <Fragment key={`${index}:${name}`}>
                        {" "}
                        <span class="check-name">
                          {name}
                          {index < all.length - 1 ? "," : ""}
                        </span>
                      </Fragment>
                    ))}
                  </>
                )}
                {row.step === "live" && words("row.live")}
              </span>
            </li>
          ))}
        </ol>
      )}

      {stopped && (
        <div class="verdict" data-verdict="stopped" data-step={stopped.step} role="alert">
          <Sign kind="stopped" line={22} label={words("row.failed")} />
          <p class="say stopped">{words(sayKey(stopped.outcome))}</p>
          <p class="fix">
            {storedAnyway && `${words("pairing.saved")} `}
            <Rich
              text={words(fixKey(stopped.outcome))}
              slots={{ command: <code class="code">{FIX_COMMAND[stopped.outcome]}</code> }}
            />
          </p>
          {stopped.detail && <p class="detail">{words("fix.detail", { detail: stopped.detail })}</p>}
        </div>
      )}

      {reading.asksInsecure && (
        <div class="verdict" data-verdict="question" role="alert">
          <Sign kind="question" line={22} />
          <p class="say">{words("check.INSECURE_ADDRESS")}</p>
          <p class="fix">{words("insecure.body")}</p>
          <div class="actions after">
            <button
              type="button"
              class="button primary"
              data-action="use-https"
              title={words("insecure.https.title", { address: secure })}
              onClick={() => void model.useHttps()}
            >
              {words("insecure.https")}
            </button>
            <button
              type="button"
              class="button"
              data-action="pair-anyway"
              title={words("insecure.anyway.title", { address: result.address.trim() })}
              onClick={() => void model.pairAnyway()}
            >
              {words("insecure.anyway")}
            </button>
          </div>
        </div>
      )}

      {reading.ok && (
        // Paired either way. A hollow sign, not a tick, when the server kept quiet about the live voice.
        <div
          class={reading.unconfirmed ? "verdict" : "verdict plain"}
          data-verdict={reading.unconfirmed ? "unconfirmed" : "ok"}
        >
          {reading.unconfirmed && <Sign kind="question" line={22} />}
          <p class="say">{words(reading.unconfirmed ? "check.UNCONFIRMED" : "check.OK")}</p>
          {reading.unconfirmed && (
            <p class="fix">
              <Rich text={words("fix.UNCONFIRMED")} slots={{ command: <code class="code">{ENGINES_COMMAND}</code> }} />
            </p>
          )}
          {result.by === "pair" && <p class="fix">{words("pairing.keyGone")}</p>}
        </div>
      )}
      {reading.ok && summon && <Summon model={model} words={words} ruled />}
    </>
  );
}

/**
 * How to bring the panel up from anywhere, and a button that does it now. Under a test that just
 * paired (`ruled`) that button is the next thing to do, so it is the strong one.
 */
export function Summon({ model, words, ruled }: { model: SettingsModel; words: Words; ruled?: boolean }) {
  const state = model.state.value;
  if (!state) return null;
  return (
    <div class={ruled ? "summon ruled" : "summon"}>
      {state.hotkeyActive ? (
        <span class="summon-text">
          {words("panel.call")} <Keys accelerator={state.settings.hotkey} platform={state.platform} />
        </span>
      ) : (
        <span class="summon-text">{words("panel.taken")}</span>
      )}
      <button
        type="button"
        class={ruled ? "button primary" : "button"}
        data-action="open-panel"
        onClick={() => void model.shell.showPanel()}
      >
        {words("panel.open")}
      </button>
    </div>
  );
}
