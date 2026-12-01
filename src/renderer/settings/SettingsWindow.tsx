import { useEffect, useMemo } from "preact/hooks";
import type { SettingsTab, Shell } from "../../shared/shell.js";
import type { AudioDevices } from "../lib/devices.js";
import { wordsFor } from "../lib/words.js";
import { AudioTab } from "./AudioTab.js";
import { GeneralTab } from "./GeneralTab.js";
import { SettingsModel } from "./model.js";
import { PairingTab } from "./PairingTab.js";
import "./settings.css";

const TABS: SettingsTab[] = ["pairing", "audio", "general"];

export interface SettingsWindowProps {
  shell: Shell;
  /** Start on this part and leave the address bar alone. Without it the part is the URL's hash. */
  tab?: SettingsTab;
  /** Stand-ins for the web: the audio devices to list, and the clock. */
  devices?: () => Promise<AudioDevices>;
  now?: () => number;
}

function tabFromHash(): SettingsTab {
  const name = window.location.hash.replace(/^#/, "");
  return TABS.find((tab) => tab === name) ?? "pairing";
}

/** The ordinary window: pairing, audio, general. The only place of the app with a keyboard. */
export function SettingsWindow({ shell, tab, devices, now }: SettingsWindowProps) {
  const followsHash = tab === undefined;
  const model = useMemo(() => new SettingsModel({ shell, tab: tab ?? tabFromHash(), devices, now }), [shell]);

  useEffect(() => {
    void model.init();
    return () => model.dispose();
  }, [model]);

  useEffect(() => {
    if (!followsHash) return;
    // The shell opens a part by its hash, also while the window is already up.
    const follow = () => model.showTab(tabFromHash());
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, [model, followsHash]);

  const state = model.state.value;
  const dark = state?.dark;
  const platform = state?.platform;
  const language = state?.settings.language ?? "pt-BR";
  useEffect(() => {
    if (dark === undefined || !platform) return;
    const root = document.documentElement;
    root.dataset.theme = dark ? "dark" : "light";
    root.dataset.platform = platform;
    root.lang = language;
  }, [dark, platform, language]);

  const words = wordsFor(language);
  const current = model.tab.value;
  const show = (next: SettingsTab) => {
    model.showTab(next);
    if (followsHash) window.history.replaceState(null, "", `#${next}`);
  };
  const step = (event: KeyboardEvent, by: number) => {
    event.preventDefault();
    const next = TABS[(TABS.indexOf(current) + by + TABS.length) % TABS.length]!;
    show(next);
    document.getElementById(`tab-${next}`)?.focus();
  };

  return (
    <div
      class="settings"
      data-panel
      data-tab={current}
      data-paired={String(state?.pairing.paired ?? false)}
      data-check={model.result.value?.check.code ?? ""}
      data-busy={model.busy.value ?? ""}
    >
      <header class="strip">
        <div class="tabs" role="tablist" aria-label={words("tabs.label")}>
          {TABS.map((name) => (
            <button
              key={name}
              type="button"
              role="tab"
              class="tab"
              id={`tab-${name}`}
              data-tab={name}
              aria-selected={name === current}
              aria-controls="settings-part"
              tabIndex={name === current ? 0 : -1}
              onClick={() => show(name)}
              onKeyDown={(event) => {
                if (event.key === "ArrowRight") step(event, 1);
                else if (event.key === "ArrowLeft") step(event, -1);
              }}
            >
              {words(`tab.${name}`)}
            </button>
          ))}
        </div>
      </header>
      <div class="content" id="settings-part" role="tabpanel" aria-labelledby={`tab-${current}`}>
        {state && current === "pairing" && <PairingTab model={model} words={words} />}
        {state && current === "audio" && <AudioTab model={model} words={words} />}
        {state && current === "general" && <GeneralTab model={model} words={words} />}
      </div>
    </div>
  );
}
