import { describe, expect, it } from "vitest";
import {
  SAFETY_KNEE,
  buildLegacySafetyClipCurve,
  buildSafetyClipCurve,
} from "../src/dsp/safetyClip";

function applyCurve(curve: Float32Array, x: number): number {
  const n = curve.length;
  const a = Math.min(1, Math.max(-1, x));
  const pos = ((a + 1) / 2) * (n - 1);
  const i = Math.floor(pos);
  const j = Math.min(n - 1, i + 1);
  const f = pos - i;
  return curve[i] * (1 - f) + curve[j] * f;
}

/** 正弦波を通したときの線形成分からの残差比（簡易 THD） */
function thd(curve: Float32Array, amp: number): number {
  const sr = 48000;
  const n = 48000;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  const x = new Float32Array(n);
  const y = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    x[i] = amp * Math.sin((2 * Math.PI * 997 * i) / sr);
    y[i] = applyCurve(curve, x[i]);
    sxy += x[i] * y[i];
    sxx += x[i] * x[i];
    syy += y[i] * y[i];
  }
  const g = sxy / sxx;
  let res = 0;
  for (let i = 0; i < n; i++) {
    const d = y[i] - g * x[i];
    res += d * d;
  }
  return Math.sqrt(res / syy);
}

describe("safety clip curve", () => {
  it("通常レベルは完全に素通し（歪みゼロ）", () => {
    const curve = buildSafetyClipCurve();
    for (let i = 0; i < curve.length; i++) {
      const x = (i * 2) / (curve.length - 1) - 1;
      if (Math.abs(x) <= SAFETY_KNEE) {
        expect(curve[i]).toBeCloseTo(x, 6);
      }
    }
  });

  it("ピークは 1.0 に収まり、単調増加", () => {
    const curve = buildSafetyClipCurve();
    expect(curve[0]).toBeCloseTo(-1, 5);
    expect(curve[curve.length - 1]).toBeCloseTo(1, 5);
    for (let i = 1; i < curve.length; i++) {
      expect(curve[i]).toBeGreaterThanOrEqual(curve[i - 1] - 1e-6);
      expect(Math.abs(curve[i])).toBeLessThanOrEqual(1.0001);
    }
  });

  it("旧カーブの定常歪みが消えている", () => {
    const next = buildSafetyClipCurve();
    const legacy = buildLegacySafetyClipCurve();
    // 旧: 小信号ゲイン 1.37（+2.8dB）で 0.5 振幅でも 1% 超の歪み
    expect(thd(legacy, 0.5)).toBeGreaterThan(0.01);
    expect(thd(next, 0.5)).toBeLessThan(0.0005);
    // 大音量では保護として働く
    expect(thd(next, 0.99)).toBeGreaterThan(0.01);
  });
});
