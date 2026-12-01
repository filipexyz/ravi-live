import { signal } from "@preact/signals";
import type { ConnectionCheck, Shell, ShellState } from "../../shared/shell.js";

/** Bench pairing window: address, key, test. Replaced by the designed one. */
const state = signal<ShellState | null>(null);
const address = signal("");
const key = signal("");
const check = signal<ConnectionCheck | null>(null);
const busy = signal(false);
let wired = false;

export function SettingsWindow({ shell }: { shell: Shell }) {
  if (!wired) {
    wired = true;
    shell.onState((next) => (state.value = next));
    void shell.getState().then((next) => {
      state.value = next;
      address.value = next.settings.serverUrl;
    });
  }
  async function pair() {
    busy.value = true;
    const result = await shell.pair({ serverUrl: address.value, key: key.value });
    check.value = result;
    busy.value = false;
    if (result.authorized) key.value = "";
  }
  const current = state.value;
  return (
    <form
      data-panel
      data-paired={String(current?.pairing.paired ?? false)}
      data-check={check.value?.code ?? ""}
      style={{ font: "13px system-ui", padding: "48px 24px 24px", display: "grid", gap: "10px" }}
      onSubmit={(event) => {
        event.preventDefault();
        void pair();
      }}
    >
      <label>
        Endereço
        <input name="address" value={address.value} onInput={(event) => (address.value = event.currentTarget.value)} />
      </label>
      <label>
        Chave
        <input
          name="key"
          type="password"
          autocomplete="off"
          value={key.value}
          onInput={(event) => (key.value = event.currentTarget.value)}
        />
      </label>
      <button type="submit" data-action="pair" disabled={busy.value}>
        Testar
      </button>
      <output data-field="check">{check.value ? `${check.value.code} ${check.value.sessions.join(", ")}` : ""}</output>
    </form>
  );
}
