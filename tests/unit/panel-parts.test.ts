import { describe, expect, it } from "vitest";
import type { TurnView } from "../../src/core/view.js";
import { wordsFor } from "../../src/renderer/lib/words.js";
import { amount, estimate, hostOf, since, splitName, stepTime, whenEnded } from "../../src/renderer/panel/format.js";
import { keyCaps, keysText } from "../../src/renderer/panel/keys.js";
import { SLOTS, slotsOf } from "../../src/renderer/panel/work-steps.js";

const T0 = 1_800_000_000_000;

function turn(patch: Partial<TurnView>): TurnView {
  return { id: "t1", request: "o que eu tenho na quinta?", state: "running", queuedAt: T0, tools: [], ...patch };
}

const tool = (name: string, startedAt: number, endedAt?: number) => ({ name, startedAt, endedAt });

describe("slotsOf", () => {
  it("always gives three slots", () => {
    for (const state of ["queued", "running", "done"] as const) {
      expect(slotsOf(turn({ state }))).toHaveLength(SLOTS);
    }
  });

  it("says where a queued request waits", () => {
    expect(slotsOf(turn({ state: "queued" }))[0]).toEqual({ kind: "call-queue" });
    expect(slotsOf(turn({ state: "queued", accepted: true }))[0]).toEqual({ kind: "accepted" });
  });

  it("says the session is thinking while it runs with no tool open", () => {
    expect(slotsOf(turn({ startedAt: T0 + 500 }))[0]).toEqual({ kind: "thinking", since: T0 + 500 });
    const done = tool("Read", T0 + 1000, T0 + 2000);
    const slots = slotsOf(turn({ startedAt: T0 + 500, tools: [done] }));
    expect(slots[0]).toEqual({ kind: "tool", step: done, running: false });
    // Thinking again since the last tool ended.
    expect(slots[1]).toEqual({ kind: "thinking", since: T0 + 2000 });
    expect(slots[2]).toEqual({ kind: "empty" });
  });

  it("shows the running tool last, with no thinking line", () => {
    const open = tool("Bash", T0 + 3000);
    const slots = slotsOf(turn({ tools: [tool("Read", T0, T0 + 1000), open] }));
    expect(slots.map((slot) => slot.kind)).toEqual(["tool", "tool", "empty"]);
    expect(slots[1]).toEqual({ kind: "tool", step: open, running: true });
  });

  it("folds the steps that no longer fit into the first slot", () => {
    const tools = [0, 1, 2, 3, 4].map((index) => tool("Read", T0 + index * 1000, T0 + index * 1000 + 500));
    const running = slotsOf(turn({ tools: [...tools, tool("Bash", T0 + 9000)] }));
    expect(running[0]).toEqual({ kind: "earlier", count: 4 });
    expect(running[2]).toMatchObject({ kind: "tool", running: true });
    // Three fit exactly: nothing is folded.
    expect(slotsOf(turn({ state: "done", tools: tools.slice(0, 3) })).map((slot) => slot.kind)).toEqual([
      "tool",
      "tool",
      "tool",
    ]);
  });

  it("leaves the last slot free when a note needs its row", () => {
    const tools = [0, 1, 2].map((index) => tool("Read", T0 + index * 1000, T0 + index * 1000 + 500));
    const slots = slotsOf(turn({ tools: [...tools, tool("Bash", T0 + 9000)] }), SLOTS - 1);
    expect(slots).toHaveLength(SLOTS - 1);
    expect(slots[0]).toEqual({ kind: "earlier", count: 3 });
    expect(slots[1]).toMatchObject({ kind: "tool", running: true });
    // Fewer steps than rows: the rest stays empty, so the band is as tall as ever.
    expect(slotsOf(turn({ state: "queued" }), SLOTS - 1).map((slot) => slot.kind)).toEqual(["call-queue", "empty"]);
  });
});

describe("splitName", () => {
  it("leaves a name that fits in one piece", () => {
    expect(splitName("MacBook Pro Microphone")).toEqual({ head: "MacBook Pro Microphone", tail: "" });
  });

  it("keeps the end of a long name, which is what tells two inputs of one device apart", () => {
    const one = splitName("Scarlett 18i20 USB Analogue 1+2");
    const two = splitName("Scarlett 18i20 USB Analogue 3+4");
    expect(one).toEqual({ head: "Scarlett 18i20 USB Analogue", tail: " 1+2" });
    expect(two.tail).toBe(" 3+4");
    expect(one.head + one.tail).toBe("Scarlett 18i20 USB Analogue 1+2");
  });

  it("cuts inside a last word that is itself long", () => {
    const { head, tail } = splitName("Jabra Evolve2 85 Loopback-Microphone");
    expect(tail).toBe("phone");
    expect(head + tail).toBe("Jabra Evolve2 85 Loopback-Microphone");
  });
});

describe("keys", () => {
  it("shows a shortcut with the Mac's key symbols", () => {
    expect(keyCaps("Alt+Shift+Space", "darwin")).toEqual(["⌥", "⇧", "Space"]);
    expect(keysText("Alt+Shift+M", "darwin")).toBe("⌥⇧M");
    expect(keysText("CommandOrControl+Shift+m", "web")).toBe("⌘⇧M");
  });

  it("spells the keys out elsewhere", () => {
    expect(keysText("Alt+Shift+Space", "linux")).toBe("Alt+Shift+Space");
    expect(keyCaps("CommandOrControl+F9", "win32")).toEqual(["Ctrl", "F9"]);
  });
});

describe("format", () => {
  it("writes every time as m:ss", () => {
    expect(since(T0 + 18_400, T0)).toBe("0:18");
    expect(since(T0, T0 + 5000)).toBe("0:00");
    expect(since(T0, undefined)).toBe("0:00");
  });

  it("writes how long a finished step took", () => {
    expect(stepTime(300)).toBe("<1 s");
    expect(stepTime(3200)).toBe("3 s");
    expect(stepTime(78_000)).toBe("1:18");
  });

  it("marks costs as estimates, in the language's own way", () => {
    expect(estimate("pt-BR", 0.6)).toMatch(/^~US\$\s0,60$/);
    expect(estimate("en", 0.6)).toBe("~$0.60");
    expect(amount("pt-BR", 2)).toBe("2,00");
    expect(amount("en", 1.72)).toBe("1.72");
  });

  it("reads the host out of the saved address", () => {
    expect(hostOf("http://127.0.0.1:4211")).toBe("127.0.0.1:4211");
    expect(hostOf("not an address")).toBe("not an address");
  });

  it("says when a call ended the way a person would", () => {
    const words = wordsFor("pt-BR");
    const noon = new Date(2026, 11, 3, 12, 0, 0).getTime();
    const day = 86_400_000;
    expect(whenEnded(words, "pt-BR", noon - 3_600_000, noon)).toBe(words("recent.today"));
    expect(whenEnded(words, "pt-BR", noon - day, noon)).toBe(words("recent.yesterday"));
    expect(whenEnded(words, "pt-BR", noon - 4 * day, noon)).toBe(words("recent.daysAgo", { n: 4 }));
    expect(whenEnded(words, "pt-BR", noon - 20 * day, noon)).toMatch(/13/);
  });
});
