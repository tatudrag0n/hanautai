import { describe, expect, it } from "vitest";
import { analyzePitch, yinDetectWindow } from "../src/dsp/pitchAnalysis";

const SR = 44100;

let seed = 7;
function rnd(): number {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648 * 2 - 1;
}

/** Harmonic stack synth. amps[k] is the amplitude of harmonic k+1. */
function synth(
  f0: number,
  amps: number[],
  noise = 0,
  seconds = 0.5,
): Float32Array {
  const n = Math.floor(SR * seconds);
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    amps.forEach((a, k) => {
      s += a * Math.sin((2 * Math.PI * f0 * (k + 1) * i) / SR + k * 0.7);
    });
    x[i] = s * 0.25 + noise * rnd();
  }
  return x;
}

function detectedFreq(x: Float32Array): number {
  // Median of several windows so one noisy frame cannot decide the test.
  const freqs = [0, 2048, 4096, 6144]
    .map((o) => yinDetectWindow(x, o, SR).freq)
    .sort((a, b) => a - b);
  return freqs[Math.floor(freqs.length / 2)];
}

function expectNear(actual: number, expected: number) {
  // Within a quarter semitone.
  expect(Math.abs(12 * Math.log2(actual / expected))).toBeLessThan(0.25);
}

describe("yinDetectWindow 倍音誤判定", () => {
  it("奇数倍音が弱く2倍音が基音より強い声でも基音を返す", () => {
    // odd harmonics at 0.2 / 0.14 / 0.08 vs even at 1 / 0.6 / 0.3:
    // the half-period waveform nearly repeats, which used to read +1 octave.
    for (const odd of [0.2, 0.15, 0.1, 0.05]) {
      const x = synth(220, [odd, 1, odd * 0.7, 0.6, odd * 0.4, 0.3], 0.02);
      expectNear(detectedFreq(x), 220);
    }
  });

  it("低音・高音でもオクターブ上に化けない", () => {
    const low = synth(130.81, [0.25, 0.6, 0.2, 1, 0.125, 0.8], 0.02);
    expectNear(detectedFreq(low), 130.81);
    const high = synth(523.25, [0.2, 1, 0.1, 0.4], 0.015);
    expectNear(detectedFreq(high), 523.25);
  });

  it("3倍音が突出しても3倍の周波数に化けない", () => {
    const x = synth(220, [0.3, 0.4, 2, 0.3, 0.15], 0.02);
    expectNear(detectedFreq(x), 220);
  });

  it("本物の高音をオクターブ下に下げない", () => {
    expectNear(detectedFreq(synth(440, [0.5, 1, 0.35, 0.6, 0.2, 0.3], 0.02)), 440);
    expectNear(detectedFreq(synth(440, [1], 0)), 440);
    expectNear(detectedFreq(synth(440, [1], 0.01)), 440);
    // True 440 whose own odd harmonics are weak: must stay 440, not 220 or 880.
    expectNear(
      detectedFreq(synth(440, [0.1, 1, 0.07, 0.6, 0.04, 0.3], 0.02)),
      440,
    );
  });

  it("息混じり・通常の声の倍音構成を壊さない", () => {
    expectNear(detectedFreq(synth(220, [1, 0.7, 0.5, 0.35, 0.2], 0.03)), 220);
    expectNear(detectedFreq(synth(220, [0.8, 0.6, 0.4, 0.25], 0.08)), 220);
  });

  it("analyzePitch のブロブも基音で立つ（持続する倍音誤判定）", () => {
    const x = synth(220, [0.12, 1, 0.084, 0.6, 0.048, 0.3], 0.02, 1.2);
    const analysis = analyzePitch([x], SR);
    expect(analysis.blobs.length).toBeGreaterThan(0);
    for (const b of analysis.blobs) {
      expect(Math.abs(b.rawMidi - 57)).toBeLessThan(0.5); // A3, not A4
    }
  });
});
