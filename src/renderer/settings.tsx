import { signal } from "@preact/signals";
import { render } from "preact";
import type { ConnectionCheck, ShellState } from "../shared/shell.js";
import { getShell } from "./lib/shell.js";

/** Bench pairing window: address, key, test. Replaced by the designed one. */
const shell = getShell();
const state = signal<ShellState | null>(null);
const address = signal("");
const key = signal("");
const check = signal<ConnectionCheck | null>(null);
const busy = signal(false);

async function pair() {
  busy.value = true;
  check.value = await shell.pair({ serverUrl: address.value, key: key.value });
  busy.value = false;
  if (check.value.authorized) key.value = "";
}

function Settings() {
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

render(<Settings />, document.getElementById("root")!);
shell.onState((next) => (state.value = next));
void shell.getState().then((next) => {
  state.value = next;
  address.value = next.settings.serverUrl;
});
