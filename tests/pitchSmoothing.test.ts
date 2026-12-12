import { describe, expect, it } from "vitest";
import { smoothPitchFrames } from "../src/dsp/pitchAnalysis";
import type { PitchFrame } from "../src/types/studio";

function frame(midi: number, i: number): PitchFrame {
  return {
    time: i * 0.0058,
    freq: 440 * Math.pow(2, (midi - 69) / 12),
    midi,
    confidence: 0.9,
    rms: 0.1,
    voiced: true,
  };
}

function steady(midi: number, n = 60): PitchFrame[] {
  return Array.from({ length: n }, (_, i) => frame(midi, i));
}

describe("smoothPitchFrames", () => {
  it("数フレーム続くオクターブ誤検出を本来の音程へ畳み戻す", () => {
    const frames = steady(57); // A3
    for (let i = 30; i < 34; i++) frames[i] = frame(69, i); // +1 octave の誤検出が 4 フレーム
    smoothPitchFrames(frames);
    for (let i = 30; i < 34; i++) {
      expect(frames[i].midi).toBeCloseTo(57, 1);
    }
  });

  it("実際のオクターブ跳躍（持続）は残す", () => {
    const frames = steady(57);
    for (let i = 30; i < 50; i++) frames[i] = frame(69, i); // 本当に 1 オクターブ上へ移動
    smoothPitchFrames(frames);
    expect(frames[40].midi).toBeCloseTo(69, 1);
  });

  it("倍音への誤検出（+19半音）のトゲも落とす", () => {
    const frames = steady(57);
    for (let i = 30; i < 33; i++) frames[i] = frame(76, i); // 3 次倍音あたりへ跳ぶ
    smoothPitchFrames(frames);
    for (let i = 30; i < 33; i++) {
      expect(Math.abs(frames[i].midi - 57)).toBeLessThan(1);
    }
  });

  it("半音未満のビブラートを潰さない", () => {
    const frames = steady(57).map((f, i) => {
      const vib = 0.35 * Math.sin(i * 0.4);
      return { ...f, midi: 57 + vib };
    });
    const before = frames.map((f) => f.midi);
    smoothPitchFrames(frames);
    let maxDiff = 0;
    for (let i = 0; i < frames.length; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(frames[i].midi - before[i]));
    }
    expect(maxDiff).toBeLessThan(0.6);
  });
});
