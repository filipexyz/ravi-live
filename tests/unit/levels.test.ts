import { describe, expect, it } from "vitest";
import { levelFromSamples, SpeechGate, smoothLevel } from "../../src/core/levels.js";

function tone(amplitude: number, length = 1024): Float32Array {
  const samples = new Float32Array(length);
  for (let i = 0; i < length; i++) samples[i] = amplitude * Math.sin((2 * Math.PI * 440 * i) / 48000);
  return samples;
}

describe("levelFromSamples", () => {
  it("is zero for silence and one for full scale", () => {
    expect(levelFromSamples(new Float32Array(1024))).toBe(0);
    expect(levelFromSamples(new Float32Array(1024).fill(1))).toBe(1);
  });

  it("grows with loudness and stays in range", () => {
    const quiet = levelFromSamples(tone(0.01));
    const speech = levelFromSamples(tone(0.2));
    const loud = levelFromSamples(tone(0.9));
    expect(quiet).toBeGreaterThan(0);
    expect(speech).toBeGreaterThan(quiet);
    expect(loud).toBeGreaterThan(speech);
    expect(loud).toBeLessThanOrEqual(1);
  });

  it("puts ordinary speech above the default speaking threshold and room noise below it", () => {
    expect(levelFromSamples(tone(0.1))).toBeGreaterThan(0.42);
    expect(levelFromSamples(tone(0.003))).toBeLessThan(0.42);
  });
});

describe("smoothLevel", () => {
  it("rises fast and falls slowly", () => {
    const up = smoothLevel(0, 1);
    const down = smoothLevel(1, 0);
    expect(up).toBeGreaterThan(0.5);
    expect(down).toBeGreaterThan(0.8);
  });
});

describe("SpeechGate", () => {
  it("holds speech across short pauses and lets go after the hold", () => {
    let now = 1000;
    const gate = new SpeechGate({ threshold: 0.4, holdMs: 450, now: () => now });
    expect(gate.speaking()).toBe(false);
    expect(gate.quietFor()).toBe(Number.POSITIVE_INFINITY);
    gate.feed(0.6);
    expect(gate.speaking()).toBe(true);
    now += 300;
    gate.feed(0.1);
    expect(gate.speaking()).toBe(true);
    expect(gate.quietFor()).toBe(300);
    now += 200;
    gate.feed(0.1);
    expect(gate.speaking()).toBe(false);
  });
});
