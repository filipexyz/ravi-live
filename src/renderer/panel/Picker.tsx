import { useEffect } from "preact/hooks";
import type { RecentCall } from "../lib/app.js";
import { failureWords } from "../lib/words.js";
import { Keys } from "./Controls.js";
import { estimate, whenEnded } from "./format.js";
import { PickerHeader } from "./Header.js";
import { DeviceMenu, DeviceName, type MenuKind } from "./Instruments.js";
import { type Env, useMore } from "./use.js";

/**
 * No call: the panel is a list of the sessions this Mac may call. One click (or Return on the
 * marked row) calls at once. It has the keyboard: arrows move, Return calls, Esc hides.
 */
export function Picker({
  env,
  menu,
  onMenu,
  onCloseMenu,
}: {
  env: Env;
  menu: MenuKind | null;
  onMenu: (kind: MenuKind) => void;
  onCloseMenu: () => void;
}) {
  const { app, words } = env;
  const shell = app.shellState.value;
  const sessions = app.sessions.value;
  const selected = app.selected.value;
  const recent = app.recent.value;
  const names = sessions.items.map((item) => item.name);
  const { ref: list, more, measure } = useMore<HTMLDivElement>(names.length, sessions.status);

  useEffect(() => {
    const row = (name: string) =>
      list.current?.querySelector<HTMLElement>(`[data-session="${CSS.escape(name)}"]`) ?? null;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "Escape") {
        event.preventDefault();
        if (menu) onCloseMenu();
        else void app.hide();
        return;
      }
      if (!names.length) return;
      const at = Math.max(0, names.indexOf(app.selected.value));
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const next = names[Math.min(names.length - 1, Math.max(0, at + (event.key === "ArrowDown" ? 1 : -1)))]!;
        void app.select(next);
        row(next)?.focus();
        return;
      }
      // Return on a button belongs to that button; anywhere else it calls the marked session.
      const onButton = event.target instanceof HTMLElement && event.target.closest("button") !== null;
      if (event.key === "Enter" && !onButton) {
        event.preventDefault();
        void app.startCall(names[at]);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [names.join("\n"), menu]);

  // The marked row holds the focus as soon as there is one, so Return works without a click.
  useEffect(() => {
    const active = document.activeElement;
    if (active && active !== document.body) return;
    list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus({ preventScroll: true });
  }, [sessions.status, names.length]);

  const failure = sessions.failure;
  const unreadable = shell?.pairing.unreadable === true;
  const needsPairing = unreadable || failure?.code === "NOT_PAIRED";
  const failed = sessions.status === "failed" || unreadable;
  const loading = sessions.status === "loading" || sessions.status === "idle";
  const explain = failure
    ? failureWords(words, failure.code, { address: shell?.settings.serverUrl ?? "" })
    : failureWords(words, "UNKNOWN");
  return (
    <>
      <PickerHeader
        env={env}
        count={sessions.status === "ready" && names.length > 0 ? names.length : null}
        total={sessions.total}
      />
      {failed ? (
        <div class="report part" data-field="sessions-failure">
          <p class="report-title">{unreadable ? words("failure.KEY_INVALID.title") : explain.title}</p>
          <p class="report-body">{unreadable ? words("picker.unreadable") : explain.body}</p>
          <div class="report-actions">
            {needsPairing ? (
              <button
                type="button"
                class="btn btn-primary"
                data-action="pair"
                onClick={() => void app.openSettings("pairing")}
              >
                {words("action.pair")}
              </button>
            ) : (
              <>
                <button type="button" class="btn btn-primary" data-action="refresh" onClick={() => void app.refresh()}>
                  {words("action.refresh")}
                </button>
                <button type="button" class="btn" data-action="settings" onClick={() => void app.openSettings()}>
                  {words("action.openSettings")}
                </button>
              </>
            )}
          </div>
        </div>
      ) : loading ? (
        <div class="pick part" aria-busy="true">
          <p class="pick-note">{words("sessions.loading")}</p>
          <i class="pick-ghost" aria-hidden="true" />
          <i class="pick-ghost" aria-hidden="true" />
          <i class="pick-ghost" aria-hidden="true" />
        </div>
      ) : names.length === 0 ? (
        <div class="pick part">
          <p class="pick-note">{words("sessions.empty")}</p>
        </div>
      ) : (
        <div
          ref={list}
          class="pick part"
          role="listbox"
          aria-label={words("picker.title")}
          tabIndex={-1}
          data-more={String(more)}
          onScroll={measure}
        >
          {sessions.items.map((item) => {
            const marked = item.name === selected;
            const memory: RecentCall | undefined = recent[item.name];
            return (
              <button
                key={item.name}
                type="button"
                role="option"
                class="pick-row"
                aria-selected={marked}
                tabIndex={marked ? 0 : -1}
                data-session={item.name}
                onClick={() => void app.startCall(item.name)}
              >
                <span class="pick-line">
                  <span class="pick-id">
                    <span class="pick-name" data-field="name" title={item.name}>
                      {item.name}
                    </span>
                    {item.agentId && item.agentId !== item.name && (
                      <span class="pick-agent">{words("picker.agent", { agent: item.agentId })}</span>
                    )}
                  </span>
                  <span class="grow" />
                  {item.activeCalls > 0 && <span class="pick-busy">{words("sessions.busy")}</span>}
                  <span class="pick-go">
                    {words("picker.go")}
                    {marked && <kbd>↵</kbd>}
                  </span>
                </span>
                {memory && (
                  <span class="pick-detail">
                    {words("recent.line", {
                      when: whenEnded(words, env.language, memory.endedAt, app.now.value),
                      minutes: Math.max(1, Math.round(memory.durationSeconds / 60)),
                      cost: estimate(env.language, memory.costUsd),
                    })}
                  </span>
                )}
                {memory && memory.leftRunning > 0 && (
                  <span class="pick-detail">
                    {memory.leftRunning === 1
                      ? words("recent.left.one")
                      : words("recent.left.many", { n: memory.leftRunning })}
                  </span>
                )}
              </button>
            );
          })}
          {sessions.total > names.length && (
            <p class="pick-note" data-field="cut">
              {words("picker.cut", { shown: names.length, total: sessions.total })}
            </p>
          )}
        </div>
      )}
      <div class="inst inst-plain part">
        <div class="inst-row">
          <span class="label">{words("label.mic")}</span>
          <DeviceName env={env} kind="mic" open={menu === "mic"} onMenu={onMenu} />
        </div>
        <div class="inst-row">
          <span class="label">{words("device.output")}</span>
          <DeviceName env={env} kind="output" open={menu === "output"} onMenu={onMenu} />
        </div>
      </div>
      {menu && <DeviceMenu env={env} kind={menu} onClose={onCloseMenu} />}
      {shell?.micPermission === "denied" ? (
        <p class="hints part is-stop" data-field="mic-blocked">
          <span>{words("failure.MIC_DENIED.title")}</span>
          <span class="grow" />
          <button
            type="button"
            class="btn btn-small"
            data-action="open-mic-settings"
            onClick={() => void app.shell.openMicrophoneSettings()}
          >
            {words("action.openMicSettings")}
          </button>
        </p>
      ) : (
        <p class="hints part">
          {shell?.hotkeyActive && shell.settings.hotkey ? (
            <span class="hint-keys">
              <Keys accelerator={shell.settings.hotkey} platform={shell.platform} />
              {words("picker.toggle")}
            </span>
          ) : (
            <span class="hint-keys">{words("picker.hotkeyTaken")}</span>
          )}
          <span class="grow" />
          {names.length > 0 && !failed && (
            <span class="hint-keys">
              <span class="keys">
                <kbd>↑</kbd>
                <kbd>↓</kbd>
              </span>
              {words("picker.keys")}
              <span class="keys">
                <kbd>↵</kbd>
              </span>
              {words("picker.call")}
            </span>
          )}
        </p>
      )}
    </>
  );
}
