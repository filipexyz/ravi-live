import { describe, expect, it } from "vitest";
import { reduce } from "../../src/core/reduce.js";
import { type Caption, emptyCall } from "../../src/core/view.js";
import {
  CAPTION_LINE_MS,
  isLongLine,
  LONG_LINE,
  RAVI_LINE_MS,
  type VoiceInput,
  voiceLine,
} from "../../src/renderer/panel/voice-line.js";

const T0 = 1_800_000_000_000;

let nextId = 1;
function caption(who: Caption["who"], text: string, at: number): Caption {
  return { id: nextId++, who, text, at };
}

function line(patch: Partial<VoiceInput>) {
  return voiceLine({ captions: [], speaking: null, muted: false, linkDown: false, now: T0, ...patch });
}

describe("voiceLine", () => {
  it("says it is listening when nothing was said", () => {
    const result = line({});
    expect(result.live).toEqual({ kind: "state", state: "listening" });
    expect(result.settled).toBeUndefined();
    expect(result.until).toBeUndefined();
  });

  it("puts reconnecting before everything else", () => {
    const fresh = caption("ravi", "Deixa eu olhar tua agenda.", T0 - 500);
    const result = line({ captions: [fresh], speaking: "ravi", muted: true, linkDown: true });
    expect(result.live).toEqual({ kind: "state", state: "reconnecting" });
    // What was said last is still the settled line.
    expect(result.settled).toBe(fresh);
  });

  it("shows Ravi's sentence while he speaks it", () => {
    const asked = caption("you", "Ravi, o que eu tenho na quinta?", T0 - 3000);
    const answer = caption("ravi", "Deixa eu olhar tua agenda.", T0 - 800);
    const result = line({ captions: [asked, answer], speaking: "ravi" });
    expect(result.live).toEqual({ kind: "caption", caption: answer });
    expect(result.settled).toBe(asked);
    expect(result.until).toBe(answer.at + RAVI_LINE_MS);
  });

  it("says Ravi is speaking when his sentence is not here yet", () => {
    const asked = caption("you", "Ravi, o que eu tenho na quinta?", T0 - 900);
    const result = line({ captions: [asked], speaking: "ravi" });
    expect(result.live).toEqual({ kind: "state", state: "ravi" });
    expect(result.settled).toBe(asked);
  });

  it("stops showing a sentence of Ravi's that is eight seconds old, even if he still speaks", () => {
    const old = caption("ravi", "Quinta tu tens três compromissos.", T0 - RAVI_LINE_MS);
    expect(line({ captions: [old], speaking: "ravi" }).live).toEqual({ kind: "state", state: "ravi" });
    const younger = caption("ravi", "Quinta tu tens três compromissos.", T0 - RAVI_LINE_MS + 1);
    expect(line({ captions: [younger], speaking: "ravi" }).live.kind).toBe("caption");
  });

  it("never invents words for a person who is still speaking", () => {
    const before = caption("ravi", "Tudo bem, eu espero.", T0 - 1000);
    const result = line({ captions: [before], speaking: "you" });
    expect(result.live).toEqual({ kind: "state", state: "pending" });
    expect(result.settled).toBe(before);
  });

  it("does not show a muted person as about to be heard", () => {
    const result = line({ speaking: "you", muted: true });
    expect(result.live).toEqual({ kind: "state", state: "muted" });
  });

  it("keeps a fresh caption up for five seconds, whoever said it", () => {
    const said = caption("you", "E confirma com a Marina às três.", T0 - 4999);
    const fresh = line({ captions: [said] });
    expect(fresh.live).toEqual({ kind: "caption", caption: said });
    expect(fresh.until).toBe(said.at + CAPTION_LINE_MS);
    const stale = line({ captions: [said], now: said.at + CAPTION_LINE_MS });
    expect(stale.live).toEqual({ kind: "state", state: "listening" });
    expect(stale.settled).toBe(said);
  });

  it("shows a fresh caption before saying the microphone is muted", () => {
    const said = caption("ravi", "Tudo bem, eu espero.", T0 - 1000);
    expect(line({ captions: [said], muted: true }).live.kind).toBe("caption");
    expect(line({ captions: [said], muted: true, now: T0 + CAPTION_LINE_MS }).live).toEqual({
      kind: "state",
      state: "muted",
    });
  });

  it("settles the caption before the live one, and the newest one under a stage direction", () => {
    const first = caption("you", "Ravi, o que eu tenho na quinta?", T0 - 9000);
    const second = caption("ravi", "Deixa eu olhar tua agenda.", T0 - 7000);
    const third = caption("you", "E confirma com a Marina às três.", T0 - 1000);
    expect(line({ captions: [first, second, third] }).settled).toBe(second);
    expect(line({ captions: [first, second, third], now: T0 + 60_000 }).settled).toBe(third);
  });
});

describe("isLongLine", () => {
  it("sets sentences past about 76 characters one size smaller", () => {
    expect(isLongLine("Deixa eu olhar tua agenda.")).toBe(false);
    expect(isLongLine("a".repeat(LONG_LINE))).toBe(false);
    expect(isLongLine("a".repeat(LONG_LINE + 1))).toBe(true);
  });
});

describe("voiceLine with a server whose clock is off", () => {
  for (const skew of [10_000, -10_000]) {
    it(`shows what the person just said, server ${skew > 0 ? "behind" : "ahead"} by ten seconds`, () => {
      const event = (seq: number, type: string, text: string, at: number) =>
        ({ type: "event", at, event: { seq, type, data: { text }, createdAt: at - skew } }) as const;
      const base = { ...emptyCall("main"), phase: "live" as const, callId: "call_1", startedAt: T0 };
      const view = [
        event(1, "agent.transcript", "Oi, Luís.", T0 + 1000),
        event(2, "user.transcript", "O que eu tenho na quinta?", T0 + 20_000),
      ].reduce(reduce, base);
      const at = (now: number) =>
        voiceLine({ captions: view.captions, speaking: null, muted: false, linkDown: false, now });
      expect(at(T0 + 20_200).live).toMatchObject({ kind: "caption", caption: { text: "O que eu tenho na quinta?" } });
      expect(at(T0 + 20_200).until).toBe(T0 + 20_000 + CAPTION_LINE_MS);
      expect(at(T0 + 20_000 + CAPTION_LINE_MS).live).toEqual({ kind: "state", state: "listening" });
    });
  }
});
