import { type AudioDevice, resolveDevice } from "../lib/devices.js";
import type { Words } from "../lib/words.js";
import type { SettingsModel } from "./model.js";
import { Row, Sign, Tick } from "./parts.js";

interface PartProps {
  model: SettingsModel;
  words: Words;
}

/** Audio: which microphone and output the calls use, the permission, the sound cues. */
export function AudioTab({ model, words }: PartProps) {
  const state = model.state.value;
  if (!state) return null;
  const { mics, outputs } = model.devices.value;
  const settings = state.settings;
  const permission = state.micPermission;
  const named = (devices: AudioDevice[]) => devices.some((device) => device.label);
  // Before the microphone is allowed the system lists devices without their names.
  const locked = permission !== "granted" && !named(mics) && !named(outputs);

  return (
    <section class="part">
      <header class="head">
        <h1 class="title">{words("audio.title")}</h1>
        <p class="lead">{words("audio.lead")}</p>
      </header>

      {/* "unknown" is the system not saying. Asking is still the way forward, in words that do not guess. */}
      {(permission === "not-determined" || permission === "unknown") && (
        <Row label={words("audio.permission")} data-row="permission">
          <div class="verdict" data-verdict="question">
            <Sign kind="question" line={22} />
            <p class="say">{words(permission === "unknown" ? "audio.unknown.text" : "audio.ask.text")}</p>
            <p class="fix">{words("audio.ask.body")}</p>
            <div class="actions after">
              <button
                type="button"
                class="button primary"
                data-action="ask-mic"
                onClick={() => void model.askMicrophone()}
              >
                {words("audio.ask")}
              </button>
            </div>
          </div>
        </Row>
      )}
      {(permission === "denied" || permission === "restricted") && (
        <Row label={words("audio.permission")} data-row="permission">
          <div class="verdict" data-verdict="stopped" role="alert">
            <Sign kind="stopped" line={22} />
            <p class="say stopped">
              {words(permission === "denied" ? "failure.MIC_DENIED.title" : "audio.restricted.text")}
            </p>
            <p class="fix">{words(permission === "denied" ? "failure.MIC_DENIED.body" : "audio.restricted.body")}</p>
            <div class="actions after">
              <button
                type="button"
                class="button"
                data-action="open-mic-settings"
                onClick={() => void model.shell.openMicrophoneSettings()}
              >
                {words("action.openMicSettings")}
              </button>
            </div>
          </div>
        </Row>
      )}

      {locked ? (
        <Row data-row="locked">
          <p class="hint">{words("audio.locked")}</p>
        </Row>
      ) : (
        <>
          <Row label={words("device.mic")} data-row="mic">
            <DeviceSelect
              name="mic"
              label={words("device.mic")}
              devices={mics}
              savedId={settings.micId}
              savedLabel={settings.micLabel}
              none={words("audio.noMic")}
              words={words}
              onChoose={(id) => void model.chooseMic(id)}
            />
          </Row>
          <Row label={words("device.output")} data-row="output">
            <DeviceSelect
              name="output"
              label={words("device.output")}
              devices={outputs}
              savedId={settings.outputId}
              savedLabel={settings.outputLabel}
              none={words("audio.noOutput")}
              words={words}
              onChoose={(id) => void model.chooseOutput(id)}
            />
          </Row>
        </>
      )}

      <Row label={words("audio.sounds")} class="apart" data-row="sounds">
        <Tick name="sounds" checked={settings.sounds} onChange={(on) => void model.setSounds(on)}>
          {words("audio.sounds.toggle")}
        </Tick>
        <p class="hint after">{words("audio.sounds.moments")}</p>
      </Row>
    </section>
  );
}

/** One device list: the system's own choice first, by the name it points to now. */
function DeviceSelect({
  name,
  label,
  devices,
  savedId,
  savedLabel,
  none,
  words,
  onChoose,
}: {
  name: string;
  label: string;
  devices: AudioDevice[];
  savedId?: string;
  savedLabel?: string;
  none: string;
  words: Words;
  onChoose: (id: string) => void;
}) {
  const real = devices.filter((device) => !device.isDefault && device.label);
  const system = devices.find((device) => device.isDefault)?.label;
  if (!real.length && !system) return <p class="hint">{none}</p>;
  const chosen = resolveDevice(devices, savedId, savedLabel);
  // The saved device is unplugged: the calls fall back to the system's, and the window says so.
  const away = savedId && !chosen && savedLabel;
  return (
    <>
      <span class="select">
        <select
          class="select-box"
          name={name}
          aria-label={label}
          value={chosen?.id ?? ""}
          onChange={(event) => onChoose(event.currentTarget.value)}
        >
          <option value="">{system ? `${words("device.default")} (${system})` : words("device.default")}</option>
          {real.map((device) => (
            <option key={device.id} value={device.id}>
              {device.label}
            </option>
          ))}
        </select>
        <svg class="select-arrow" viewBox="0 0 10 6" width="10" height="6" aria-hidden="true">
          <path d="M1 1 5 5 9 1" />
        </svg>
      </span>
      {away && <p class="hint after">{words("audio.away", { name: savedLabel })}</p>}
    </>
  );
}
