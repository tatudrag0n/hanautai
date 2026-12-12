import { describe, expect, it } from "vitest";
import { detectKeyAndScale } from "../src/dsp/musicTheory";
import type { PitchBlob, PitchFrame } from "../src/types/studio";

function blob(rawMidi: number, startTime: number, dur = 0.4): PitchBlob {
  return {
    id: `b${startTime}`,
    startTime,
    endTime: startTime + dur,
    rawMidi,
    targetMidi: rawMidi,
    correctionOverride: null,
    vibratoScaleOverride: null,
    formantOverride: null,
    gainDb: 0,
    meanEnergy: 0.6,
  };
}

function melody(midis: number[]): PitchBlob[] {
  return midis.map((m, i) => blob(m, i * 0.5));
}

const emptyFrames: PitchFrame[] = [];

describe("detectKeyAndScale", () => {
  it("C メジャーの旋律を C major と判定する", () => {
    // ドレミファソラシ + 主音で終止
    const r = detectKeyAndScale(emptyFrames, melody([60, 62, 64, 65, 67, 69, 71, 72]));
    expect(r.keyRoot).toBe(0);
    expect(r.scale).toBe("major");
  });

  it("A マイナーの旋律を A minor と判定する", () => {
    // ラ シ ド レ ミ ファ ソ ラ（自然的短音階）でラに終止
    const r = detectKeyAndScale(emptyFrames, melody([69, 71, 72, 74, 76, 77, 79, 81]));
    expect(r.keyRoot).toBe(9);
    expect(r.scale).toBe("minor");
  });

  it("調が取れない入力でも例外を投げない", () => {
    const r = detectKeyAndScale(emptyFrames, []);
    expect(Number.isFinite(r.confidence)).toBe(true);
  });
});
