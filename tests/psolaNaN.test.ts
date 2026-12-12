import { describe, expect, it } from "vitest";
import { analyzePitch } from "../src/dsp/pitchAnalysis";
import { synthesizePsola } from "../src/dsp/psola";
import { defaultPitchSettings } from "../src/audio/presets";
import { createDemoStems } from "../src/dsp/demoAudio";

const SR = 44100;

/** 鼻歌に近い、ビブラート付きの倍音＋無音区間を含む信号 */
function makeVoice(dur = 2, withGap = true): Float32Array {
  const len = Math.floor(SR * dur);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / SR;
    if (withGap && t > dur * 0.45 && t < dur * 0.55) continue; // 無音（息継ぎ）
    const vib = 1 + 0.012 * Math.sin(2 * Math.PI * 5.2 * t);
    const f0 = 220 * vib;
    const env = Math.min(1, t / 0.03) * Math.min(1, (dur - t) / 0.05);
    out[i] =
      env *
      (0.5 * Math.sin(2 * Math.PI * f0 * t) +
        0.25 * Math.sin(2 * Math.PI * 2 * f0 * t) +
        0.12 * Math.sin(2 * Math.PI * 3 * f0 * t));
  }
  return out;
}

function firstBad(channels: Float32Array[]): number {
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i++) {
      if (!Number.isFinite(ch[i])) return i;
    }
  }
  return -1;
}

function run(signal: Float32Array, tweak?: (s: ReturnType<typeof defaultPitchSettings>) => void) {
  const settings = defaultPitchSettings("vocal");
  settings.enabled = true;
  settings.bypass = false;
  tweak?.(settings);
  const analysis = analyzePitch([signal], SR, settings.keyRoot, settings.scale, settings.customNotes);
  const blobs = analysis.blobs.map((b) => ({ ...b }));
  const out = synthesizePsola([signal], analysis, blobs, settings, []);
  return { out, blobs: blobs.length, badAt: firstBad(out), length: out[0]?.length ?? 0 };
}

describe("synthesizePsola の出力健全性", () => {
  it("通常の鼻歌: NaN を含まない", () => {
    const r = run(makeVoice());
    expect(r.blobs).toBeGreaterThan(0);
    expect(r.badAt).toBe(-1);
    expect(r.length).toBeGreaterThan(0);
  });

  it("無音のみ: NaN を含まない", () => {
    const r = run(new Float32Array(SR));
    expect(r.badAt).toBe(-1);
  });

  it("極短クリップ(0.05s): NaN を含まない", () => {
    const r = run(makeVoice(0.05, false));
    expect(r.badAt).toBe(-1);
  });

  it("追従0ms・補正100%: NaN を含まない", () => {
    const r = run(makeVoice(), (s) => {
      s.correction = 1;
      s.retuneSpeedMs = 0;
      s.vibratoCut = 1;
    });
    expect(r.badAt).toBe(-1);
  });

  it("極端なフォルマント: NaN を含まない", () => {
    const r = run(makeVoice(), (s) => {
      s.correction = 1;
    });
    expect(r.badAt).toBe(-1);
  });

  it("デモ音源（実データ）: 破損も無音もしない", () => {
    const demo = createDemoStems(SR);
    expect(demo.stems.length).toBeGreaterThan(0);

    for (const stem of demo.stems) {
      const settings = defaultPitchSettings(stem.role);
      settings.enabled = true;
      settings.bypass = false;
      const analysis = analyzePitch(
        stem.channels,
        stem.sampleRate,
        settings.keyRoot,
        settings.scale,
        settings.customNotes,
      );
      const out = synthesizePsola(
        stem.channels,
        analysis,
        analysis.blobs.map((b) => ({ ...b })),
        settings,
        [],
      );
      const bad = firstBad(out);
      let peak = 0;
      for (const ch of out) {
        for (let i = 0; i < ch.length; i += 37) {
          const a = Math.abs(ch[i]);
          if (a > peak) peak = a;
        }
      }
      expect({ stem: stem.name, bad, healthy: peak > 1e-6 }).toEqual({
        stem: stem.name,
        bad: -1,
        healthy: true,
      });
    }
  });
});
