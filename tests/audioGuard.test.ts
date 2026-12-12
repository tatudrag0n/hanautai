import { describe, expect, it } from "vitest";
import { isHealthyAudio } from "../src/dsp/audioGuard";

const make = (len: number, fill: (i: number) => number) => {
  const arr = new Float32Array(len);
  for (let i = 0; i < len; i++) arr[i] = fill(i);
  return arr;
};

describe("isHealthyAudio", () => {
  it("通常の信号は健全と判定する", () => {
    const ch = make(44100, (i) => Math.sin((i / 44100) * 2 * Math.PI * 440) * 0.5);
    expect(isHealthyAudio([ch, ch])).toBe(true);
  });

  it("NaN を含む出力は破損と判定する", () => {
    const ch = make(44100, (i) => (i === 1000 ? Number.NaN : 0.3));
    expect(isHealthyAudio([ch])).toBe(false);
  });

  it("Infinity を含む出力は破損と判定する", () => {
    const ch = make(8192, (i) => (i === 4096 ? Number.POSITIVE_INFINITY : 0.1));
    expect(isHealthyAudio([ch])).toBe(false);
  });

  it("無音（全ゼロ）は破損として扱う", () => {
    const ch = make(8192, () => 0);
    expect(isHealthyAudio([ch])).toBe(false);
  });

  it("空・null は破損として扱う", () => {
    expect(isHealthyAudio(null)).toBe(false);
    expect(isHealthyAudio([])).toBe(false);
    expect(isHealthyAudio([new Float32Array(0)])).toBe(false);
  });
});
