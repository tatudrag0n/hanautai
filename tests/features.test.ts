import { describe, expect, it } from "vitest";
import {
  applyGainDb,
  integratedLufs,
  measureLoudness,
  normalizationGainDb,
  truePeak,
} from "../src/dsp/loudness";
import { applyCleanup, defaultCleanup } from "../src/dsp/cleanup";
import { alignBlobsToGuide, hasTimingEdits, warpNoteTiming } from "../src/dsp/timing";
import { chorusVoices, harmonyTargetMidi, parseChord } from "../src/dsp/harmony";
import { blobsToMidiNotes, encodeMidiFile } from "../src/dsp/midiExport";
import { automationValueAt, upsertAutomationPoint } from "../src/dsp/automation";
import { planProfileMastering, planReferenceMastering } from "../src/audio/mastering";
import { defaultMaster } from "../src/audio/presets";
import type { PitchBlob } from "../src/types/studio";

const SR = 44100;
function sine(freq: number, sec: number, amp = 0.5): Float32Array {
  const out = new Float32Array(Math.round(sec * SR));
  for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * freq * i) / SR);
  return out;
}
function blob(id: string, start: number, end: number, midi = 69): PitchBlob {
  return {
    id, startTime: start, endTime: end, rawMidi: midi, targetMidi: midi,
    correctionOverride: null, vibratoScaleOverride: null, formantOverride: null,
    gainDb: 0, meanEnergy: 0.2,
  };
}

describe("loudness", () => {
  it("measures a -6dBFS sine near expected LUFS and true peak", () => {
    const ch = [sine(1000, 2, 0.5), sine(1000, 2, 0.5)];
    const report = measureLoudness(ch, SR);
    expect(report.integratedLufs).toBeGreaterThan(-10);
    expect(report.integratedLufs).toBeLessThan(-5);
    expect(report.truePeakDb).toBeCloseTo(-6.02, 0);
    expect(truePeak(ch)).toBeGreaterThan(0.49);
  });
  it("normalization gain respects the true-peak ceiling", () => {
    const ch = [sine(1000, 2, 0.9)];
    const gain = normalizationGainDb(ch, SR, -8.5, -1);
    const after = measureLoudness(applyGainDb(ch, gain), SR);
    expect(after.truePeakDb).toBeLessThanOrEqual(-0.9);
  });
  it("silence is -Infinity and gain 0", () => {
    const ch = [new Float32Array(SR)];
    expect(integratedLufs(ch, SR)).toBe(-Infinity);
    expect(normalizationGainDb(ch, SR, -14)).toBe(0);
  });
});

describe("cleanup", () => {
  it("gate attenuates quiet sections, keeps loud ones", () => {
    const loud = sine(440, 0.5, 0.5);
    const quiet = sine(440, 0.5, 0.001);
    const input = new Float32Array(loud.length + quiet.length);
    input.set(loud, 0);
    input.set(quiet, loud.length);
    const { channels, report } = applyCleanup([input], SR, {
      ...defaultCleanup(), enabled: true, gateThresholdDb: -40,
    });
    const rms = (a: Float32Array) => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length);
    expect(rms(channels[0].slice(0, loud.length))).toBeGreaterThan(0.3);
    expect(rms(channels[0].slice(loud.length))).toBeLessThan(rms(quiet) * 0.5);
    expect(report.gatedRatio).toBeGreaterThan(0.2);
  });
  it("disabled cleanup is transparent", () => {
    const input = sine(440, 0.2, 0.5);
    const { channels } = applyCleanup([input], SR, defaultCleanup());
    expect(channels[0][100]).toBeCloseTo(input[100], 6);
  });
});

describe("timing", () => {
  it("aligns onsets to guide and reports shifts", () => {
    const target = [blob("a", 1.05, 1.5), blob("b", 2.1, 2.6)];
    const guide = [blob("g1", 1.0, 1.45), blob("g2", 2.0, 2.5)];
    const result = alignBlobsToGuide(target, guide, { strength: 1, alignEnds: true });
    expect(result.matched).toBe(2);
    expect(result.blobs[0].timingShiftSec).toBeCloseTo(-0.05, 3);
    expect(result.blobs[1].timingShiftSec).toBeCloseTo(-0.1, 3);
    expect(result.meanShiftMs).toBeCloseTo(75, 0);
    expect(hasTimingEdits(result.blobs)).toBe(true);
  });
  it("warp moves energy earlier for a negative shift", () => {
    const input = new Float32Array(SR);
    // burst at 0.5s
    for (let i = Math.round(0.5 * SR); i < Math.round(0.6 * SR); i++) input[i] = 0.8;
    const blobs = [{ ...blob("a", 0.5, 0.6), timingShiftSec: -0.1 }];
    const { channels, warpedNotes } = warpNoteTiming([input], SR, blobs);
    expect(warpedNotes).toBe(1);
    const energyAt = (sec: number) => {
      let s = 0;
      for (let i = Math.round(sec * SR); i < Math.round((sec + 0.05) * SR); i++) s += Math.abs(channels[0][i]);
      return s;
    };
    expect(energyAt(0.42)).toBeGreaterThan(energyAt(0.55));
  });
});

describe("harmony planning", () => {
  it("chord tones snap in the shift direction", () => {
    const scale = { keyRoot: 0, scale: "major" as const };
    // C major chord, source E4(64) +4st -> G#(68) -> nearest chord tone G(67) or C(72); direction up prefers search order
    const target = harmonyTargetMidi(64, 4, scale, parseChord("C"));
    expect([67, 72]).toContain(target);
    expect(parseChord("Am")?.quality).toBe("minor");
    expect(parseChord("F#m7")).toEqual({ root: 6, quality: "min7" });
    expect(parseChord("xyz")).toBeNull();
  });
  it("chorus voices are detuned/delayed near-unisons", () => {
    const voices = chorusVoices(4);
    expect(voices).toHaveLength(4);
    expect(voices.every((v) => v.semitones === 0)).toBe(true);
    expect(new Set(voices.map((v) => v.detuneCents)).size).toBeGreaterThan(1);
  });
});

describe("midi export", () => {
  it("encodes a valid SMF header and note events", () => {
    const notes = blobsToMidiNotes([blob("a", 0, 0.5, 69), blob("b", 0.5, 1, 72)]);
    const bytes = encodeMidiFile(notes, 120, "test");
    expect(String.fromCharCode(...bytes.slice(0, 4))).toBe("MThd");
    expect(bytes).toContain(0x90);
    expect(notes[0].midi).toBe(69);
  });
});

describe("automation", () => {
  it("interpolates and holds ends", () => {
    const points = [{ time: 1, value: -10 }, { time: 3, value: 0 }];
    expect(automationValueAt(points, 0, -3)).toBe(-10);
    expect(automationValueAt(points, 2, -3)).toBeCloseTo(-5);
    expect(automationValueAt(points, 9, -3)).toBe(0);
    expect(automationValueAt([], 1, -3)).toBe(-3);
  });
  it("upsert replaces nearby points and clamps", () => {
    const lane = upsertAutomationPoint([{ time: 1, value: -10 }], { time: 1.01, value: 99 }, "volumeDb");
    expect(lane).toHaveLength(1);
    expect(lane[0].value).toBe(6);
  });
});

describe("mastering", () => {
  it("profile mastering sets target and moves volume toward it", () => {
    const mix = [sine(440, 2, 0.1), sine(440, 2, 0.1)];
    const plan = planProfileMastering(mix, SR, defaultMaster(), "loud");
    expect(plan.master.targetLufs).toBe(-8.5);
    expect(plan.master.limiterEnabled).toBe(true);
    expect(plan.summary).toContain("LUFS");
  });
  it("reference matching derives EQ from band balance", () => {
    const mix = [sine(200, 2, 0.4), sine(200, 2, 0.4)];
    const ref = [sine(6000, 2, 0.4), sine(6000, 2, 0.4)];
    const plan = planReferenceMastering(mix, ref, SR, defaultMaster());
    expect(plan.master.eqHighDb).toBeGreaterThan(0);
    expect(plan.reference.lufs).toBeGreaterThan(-20);
  });
});
