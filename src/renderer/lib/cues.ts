import type { Cue } from "../../core/live-call.js";

/**
 * Short sounds for the moments nothing is said aloud: the call connected, a request is waiting for
 * a tap, a result is ready, the call ended, a limit is close. Synthesized here; no audio files.
 */

type Note = { at: number; hz: number; ms: number; gain?: number };

const SCORES: Record<Cue, Note[]> = {
  connected: [
    { at: 0, hz: 587, ms: 90 },
    { at: 95, hz: 880, ms: 150 },
  ],
  // The one that must be noticed: nothing else announces an approval.
  approval: [
    { at: 0, hz: 784, ms: 110, gain: 1.25 },
    { at: 150, hz: 988, ms: 110, gain: 1.25 },
    { at: 420, hz: 784, ms: 110, gain: 1.25 },
    { at: 570, hz: 988, ms: 170, gain: 1.25 },
  ],
  result: [{ at: 0, hz: 1047, ms: 260, gain: 0.9 }],
  ended: [
    { at: 0, hz: 659, ms: 100 },
    { at: 105, hz: 440, ms: 170 },
  ],
  warning: [
    { at: 0, hz: 440, ms: 140 },
    { at: 240, hz: 440, ms: 140 },
  ],
};

export interface CuePlayer {
  play(cue: Cue): void;
  setOutput(deviceId: string | undefined): void;
  setEnabled(enabled: boolean): void;
  close(): void;
}

export function createCuePlayer(): CuePlayer {
  let context: AudioContext | null = null;
  let enabled = true;
  let output: string | undefined;

  const ensure = (): AudioContext | null => {
    if (context) return context;
    try {
      context = new AudioContext();
      applyOutput();
    } catch {
      context = null;
    }
    return context;
  };

  const applyOutput = () => {
    const target = context as (AudioContext & { setSinkId?: (id: string) => Promise<void> }) | null;
    if (!target?.setSinkId) return;
    void target.setSinkId(output ?? "").catch(() => undefined);
  };

  return {
    play(cue) {
      if (!enabled) return;
      const audio = ensure();
      if (!audio) return;
      void audio.resume().catch(() => undefined);
      const start = audio.currentTime + 0.02;
      for (const note of SCORES[cue]) {
        const oscillator = audio.createOscillator();
        const envelope = audio.createGain();
        const from = start + note.at / 1000;
        const to = from + note.ms / 1000;
        const peak = 0.07 * (note.gain ?? 1);
        oscillator.type = "sine";
        oscillator.frequency.value = note.hz;
        envelope.gain.setValueAtTime(0, from);
        envelope.gain.linearRampToValueAtTime(peak, from + 0.012);
        envelope.gain.exponentialRampToValueAtTime(0.0001, to);
        oscillator.connect(envelope).connect(audio.destination);
        oscillator.start(from);
        oscillator.stop(to + 0.02);
      }
    },
    setOutput(deviceId) {
      output = deviceId;
      applyOutput();
    },
    setEnabled(value) {
      enabled = value;
    },
    close() {
      void context?.close().catch(() => undefined);
      context = null;
    },
  };
}
