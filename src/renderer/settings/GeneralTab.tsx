import { useState } from "preact/hooks";
import type { Language, ThemeChoice } from "../../shared/shell.js";
import type { Words } from "../lib/words.js";
import { safeModifierCaps } from "./accelerator.js";
import type { SettingsModel } from "./model.js";
import { Row, Segmented, Sign, Tick } from "./parts.js";
import { type RecorderStatus, ShortcutRecorder } from "./ShortcutRecorder.js";

const THEMES: ThemeChoice[] = ["system", "light", "dark"];
const LANGUAGES: Language[] = ["pt-BR", "en"];

/** General: the two shortcuts, how the app looks and speaks, opening at login, quitting. */
export function GeneralTab({ model, words }: { model: SettingsModel; words: Words }) {
  const state = model.state.value;
  // What each recorder is doing, by shortcut: one stops and the other starts in the same instant.
  const [recorders, setRecorders] = useState<Record<string, RecorderStatus>>({});
  if (!state) return null;
  const settings = state.settings;
  const note = (id: string) => (status: RecorderStatus) =>
    setRecorders((all) => ((all[id] ?? null) === status ? all : { ...all, [id]: status }));
  const recorder = recorders.hotkey ?? recorders.muteHotkey ?? null;
  const refusal = recorder === "recording" ? null : recorder;
  return (
    <section class="part">
      <header class="head">
        <h1 class="title">{words("general.title")}</h1>
        <p class="lead">{words("general.lead")}</p>
      </header>

      <Row label={words("general.shortcuts")} data-row="shortcuts">
        <ShortcutRecorder
          id="hotkey"
          name={words("general.hotkey")}
          value={settings.hotkey}
          other={settings.muteHotkey}
          platform={state.platform}
          words={words}
          onSave={(accelerator) => void model.setHotkey(accelerator)}
          onStatus={note("hotkey")}
        />
        {!state.hotkeyActive && (
          <p class="warning" data-warning="hotkey-taken" role="status">
            <Sign kind="stopped" line={18} />
            <span>{words("general.taken")}</span>
          </p>
        )}
        <ShortcutRecorder
          id="muteHotkey"
          name={words("general.muteHotkey")}
          value={settings.muteHotkey}
          other={settings.hotkey}
          platform={state.platform}
          clearable
          after
          words={words}
          onSave={(accelerator) => void model.setMuteHotkey(accelerator)}
          onStatus={note("muteHotkey")}
        />
        {/*
          Two lines that are always there, so a recorder that starts, or refuses a key, moves
          nothing under it. At rest: what is true of the mute shortcut. Recording: how to get out.
          A refusal takes both lines.
        */}
        <div class="shortcut-notes" data-recorder={recorder ?? ""}>
          {refusal ? (
            <p class="refusal" role="alert">
              <Sign kind="question" line={18} />
              <span>
                {refusal === "modifier"
                  ? words("recorder.refused.modifier", {
                      keys: list(safeModifierCaps(state.platform), words("recorder.or")),
                    })
                  : words(`recorder.refused.${refusal}`)}
              </span>
            </p>
          ) : (
            <>
              {model.muteTaken.value ? (
                <p class="warning" data-warning="mute-taken" role="status">
                  <Sign kind="stopped" line={18} />
                  <span>{words("general.taken")}</span>
                </p>
              ) : (
                // Held only during a call, so "not held" outside one is not a fault and is never called one.
                <p class="hint">{words("general.muteHotkey.rule")}</p>
              )}
              {recorder === "recording" && <p class="hint">{words("recorder.cancel")}</p>}
            </>
          )}
        </div>
      </Row>

      <Row label={words("general.appearance")} class="apart" data-row="appearance">
        <Segmented
          name="theme"
          label={words("general.appearance")}
          value={settings.theme}
          choices={THEMES.map((value) => ({ value, label: words(`theme.${value}`) }))}
          onChoose={(theme) => void model.setTheme(theme)}
        />
      </Row>
      <Row label={words("general.language")} data-row="language">
        <Segmented
          name="language"
          label={words("general.language")}
          value={settings.language}
          choices={LANGUAGES.map((value) => ({ value, label: words(`language.${value}`) }))}
          onChoose={(language) => void model.setLanguage(language)}
        />
      </Row>
      <Row label={words("general.login")} data-row="login">
        <Tick name="launchAtLogin" checked={settings.launchAtLogin} onChange={(on) => void model.setLaunchAtLogin(on)}>
          {words("general.login.toggle")}
        </Tick>
        {model.loginRefused.value && (
          <p class="warning" data-warning="login-refused" role="alert">
            <Sign kind="stopped" line={18} />
            <span>{words("general.login.refused")}</span>
          </p>
        )}
      </Row>

      <Row label={words("general.version")} class="apart" data-row="version">
        <div class="actions">
          <span class="mono">{state.appVersion}</span>
          <span class="gap" />
          <button type="button" class="button" data-action="quit" onClick={() => void model.shell.quit()}>
            {words("general.quit")}
          </button>
        </div>
      </Row>
    </section>
  );
}

/** "⌃, ⌥ ou ⌘". */
function list(items: string[], or: string): string {
  if (items.length < 2) return items.join("");
  return `${items.slice(0, -1).join(", ")} ${or} ${items.at(-1)}`;
}
