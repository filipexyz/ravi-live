import type { MenuItemConstructorOptions } from "electron";
import { describe, expect, it } from "vitest";
import { clock } from "../../src/core/budget.js";
import { appMenuTemplate } from "../../src/main/app-menu.js";
import { callLive, callOpen, IDLE_BADGE, sanitizeBadge, trayGlyph, trayTitle } from "../../src/main/badge.js";

describe("what a window reports about its call", () => {
  it("is taken as told only where it is well formed", () => {
    expect(
      sanitizeBadge({ phase: "live", session: "casa", startedAt: 5, muted: true, approvals: 2, working: true }),
    ).toEqual({
      phase: "live",
      session: "casa",
      startedAt: 5,
      muted: true,
      approvals: 2,
      approvalDue: undefined,
      working: true,
    });
    expect(sanitizeBadge({ phase: "live", approvals: 1, approvalDue: 99 }).approvalDue).toBe(99);
    expect(sanitizeBadge({ phase: "live", approvals: 1, approvalDue: "soon" }).approvalDue).toBeUndefined();
    expect(sanitizeBadge(null)).toEqual({ ...IDLE_BADGE, startedAt: undefined, approvalDue: undefined });
    expect(
      sanitizeBadge({
        phase: "exploding",
        session: "x".repeat(500),
        startedAt: Number.NaN,
        muted: "yes",
        approvals: 1e9,
        working: 1,
      }),
    ).toEqual({
      phase: "idle",
      session: "x".repeat(120),
      startedAt: undefined,
      muted: false,
      approvals: 99,
      approvalDue: undefined,
      working: false,
    });
    expect(sanitizeBadge({ phase: "live", approvals: -3 }).approvals).toBe(0);
  });

  it("is put in words in the menu bar when the call needs the person, and is a clock otherwise", () => {
    const at = 1_000_000;
    const live = { ...IDLE_BADGE, phase: "live" as const, session: "main", startedAt: at - 190_000 };
    expect(trayTitle(IDLE_BADGE, at, "pt-BR")).toBe("");
    expect(trayTitle({ ...IDLE_BADGE, phase: "starting", session: "main" }, at, "pt-BR")).toBe("conectando");
    expect(trayTitle(live, at, "pt-BR")).toBe("3:10");
    expect(trayTitle({ ...live, muted: true }, at, "pt-BR")).toBe("mudo 3:10");
    expect(trayTitle({ ...live, muted: true }, at, "en")).toBe("muted 3:10");
    expect(trayTitle({ ...live, phase: "reconnecting" }, at, "pt-BR")).toBe("reconectando");
    // A request waiting for a tap comes before everything else, with the time it has left.
    const asked = { ...live, muted: true, approvals: 1, approvalDue: at + 271_000 };
    expect(trayTitle(asked, at, "pt-BR")).toBe("aprovar 4:31");
    expect(trayTitle({ ...asked, phase: "reconnecting" }, at, "en")).toBe("approve 4:31");
    expect(trayTitle({ ...asked, approvalDue: undefined }, at, "pt-BR")).toBe("aprovar");
    expect(trayTitle({ ...asked, approvalDue: at - 5 }, at, "pt-BR")).toBe("aprovar 0:00");
    // A started second still counts, as on the panel: 4:30 and a bit left reads 4:31.
    expect(trayTitle({ ...asked, approvalDue: at + 270_400 }, at, "pt-BR")).toBe("aprovar 4:31");
    expect(trayTitle({ ...live, phase: "ended" }, at, "pt-BR")).toBe("");
  });

  it("writes time in the menu bar as the panel writes it, past the hour too", () => {
    const at = 10_000_000;
    const long = { ...IDLE_BADGE, phase: "live" as const, session: "main", startedAt: at - 3_725_000 };
    expect(trayTitle(long, at, "pt-BR")).toBe(clock(3725));
    expect(trayTitle(long, at, "pt-BR")).toBe("1:02:05");
    expect(trayTitle({ ...long, muted: true }, at, "en")).toBe("muted 1:02:05");
    const asked = { ...long, approvals: 1, approvalDue: at + 3_600_400 };
    expect(trayTitle(asked, at, "pt-BR")).toBe("aprovar 1:00:01");
  });

  it("is drawn in the menu bar as what the title beside it says", () => {
    const live = { ...IDLE_BADGE, phase: "live" as const, session: "main", startedAt: 1 };
    expect(trayGlyph(IDLE_BADGE)).toBe("idle");
    expect(trayGlyph(live)).toBe("call");
    expect(trayGlyph({ ...live, working: true })).toBe("call");
    expect(trayGlyph({ ...live, muted: true })).toBe("muted");
    expect(trayGlyph({ ...live, muted: true, approvals: 2 })).toBe("attention");
    // No sound is flowing while the link is made or put back: never the level, muted or not.
    expect(trayGlyph({ ...live, phase: "starting" })).toBe("link");
    expect(trayGlyph({ ...live, phase: "starting", muted: true })).toBe("link");
    expect(trayGlyph({ ...live, phase: "reconnecting" })).toBe("link");
    expect(trayGlyph({ ...live, phase: "reconnecting", muted: true })).toBe("link");
    // A request still waits for its tap while the link is put back, and the title still says so.
    expect(trayGlyph({ ...live, phase: "reconnecting", approvals: 1 })).toBe("attention");
    expect(trayGlyph({ ...live, phase: "ended", muted: true, approvals: 1 })).toBe("idle");
    expect(trayGlyph({ ...live, phase: "failed" })).toBe("idle");
  });

  it("knows when a call is open on the server and when there is one to mute", () => {
    const badge = (phase: string) => sanitizeBadge({ phase });
    expect(
      ["idle", "starting", "live", "reconnecting", "ended", "failed"].map((phase) => callOpen(badge(phase))),
    ).toEqual([false, true, true, true, false, false]);
    expect(
      ["idle", "starting", "live", "reconnecting", "ended", "failed"].map((phase) => callLive(badge(phase))),
    ).toEqual([false, false, true, true, false, false]);
  });

  it("puts a request before a muted microphone, and is at rest with no call open", () => {
    const live = { ...IDLE_BADGE, phase: "live" as const, session: "main", startedAt: 1 };
    expect(trayGlyph({ ...live, approvals: 1 })).toBe("attention");
    expect(trayGlyph({ ...live, approvals: 2, muted: true })).toBe("attention");
    // With no call open there is nothing to say, whatever the last report carried.
    for (const phase of ["idle", "ended", "failed"] as const) {
      expect(trayGlyph({ ...live, phase, muted: true, approvals: 1 })).toBe("idle");
    }
  });
});

describe("the application menu", () => {
  const build = (packaged: boolean, calls: string[] = []) =>
    appMenuTemplate({
      name: "Ravi Live",
      language: "pt-BR",
      packaged,
      onSettings: () => calls.push("settings"),
      onQuit: () => calls.push("quit"),
    });
  const flat = (template: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] =>
    template.flatMap((item) => [item, ...flat((item.submenu as MenuItemConstructorOptions[] | undefined) ?? [])]);

  it("has no way to reload the page that holds the call, and no developer tools in a build someone runs", () => {
    const roles = flat(build(true)).map((item) => item.role);
    expect(roles).not.toContain("reload");
    expect(roles).not.toContain("forceReload");
    expect(roles).not.toContain("toggleDevTools");
    expect(flat(build(false)).map((item) => item.role)).toContain("toggleDevTools");
    expect(flat(build(false)).map((item) => item.role)).not.toContain("reload");
  });

  it("quits through the app's own way out, which hangs up first", () => {
    const calls: string[] = [];
    const items = flat(build(true, calls));
    // The stock `quit` role would skip that.
    expect(items.map((item) => item.role)).not.toContain("quit");
    const quit = items.find((item) => item.accelerator === "Command+Q");
    expect(quit?.label).toBe("Encerrar Ravi Live");
    quit?.click?.({} as never, undefined, {} as never);
    items.find((item) => item.accelerator === "Command+,")?.click?.({} as never, undefined, {} as never);
    expect(calls).toEqual(["quit", "settings"]);
  });

  it("lets a key be pasted into the pairing window", () => {
    const roles = flat(build(true)).map((item) => item.role);
    for (const role of ["cut", "copy", "paste", "selectAll", "undo"]) expect(roles).toContain(role);
  });

  it("speaks the language chosen", () => {
    const english = appMenuTemplate({
      name: "Ravi Live",
      language: "en",
      packaged: true,
      onSettings: () => undefined,
      onQuit: () => undefined,
    });
    expect(flat(english).map((item) => item.label)).toContain("Quit Ravi Live");
  });
});
