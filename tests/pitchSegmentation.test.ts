import { describe, expect, it } from "vitest";
import { createDemoStems } from "../src/dsp/demoAudio";
import { analyzePitch, segmentPitchBlobs } from "../src/dsp/pitchAnalysis";
import { compileTargetPitchCurve } from "../src/dsp/psola";
import type { PitchFrame, PitchSettings } from "../src/types/studio";

// Beethoven Symphony No. 9 "Ode to Joy" theme as synthesized by the demo.
const EXPECTED_NOTES = [
  64, 64, 65, 67, 67, 65, 64, 62, 60, 60, 62, 64, 64, 62, 62,
  64, 64, 65, 67, 67, 65, 64, 62, 60, 60, 62, 64, 62, 60, 60,
];
const NOTE_START_BEATS = [
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13.5, 14,
  16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29.5, 30,
];

const POP_SETTINGS: PitchSettings = {
  enabled: true,
  bypass: false,
  keyRoot: 0,
  scale: "major",
  customNotes: new Array(12).fill(true),
  scaleLock: true,
  correction: 0.92,
  retuneSpeedMs: 28,
  vibratoCut: 0.22,
  formantShift: 0,
  preserveConsonants: true,
};

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

describe("demo song (Ode to Joy) segmentation", () => {
  it("detects all 30 notes including same-pitch repeats", () => {
    const { stems } = createDemoStems(44100);
    const analysis = analyzePitch(stems[0].channels, 44100, 0, "major");
    expect(analysis.blobs.length).toBe(EXPECTED_NOTES.length);
    expect(analysis.blobs.map((b) => b.targetMidi)).toEqual(EXPECTED_NOTES);
  });

  it("corrects every note onto its written pitch, including the 9th (C4)", () => {
    const { stems } = createDemoStems(44100);
    const analysis = analyzePitch(stems[0].channels, 44100, 0, "major");
    const curve = compileTargetPitchCurve(
      analysis,
      analysis.blobs,
      POP_SETTINGS,
      [],
    );
    NOTE_START_BEATS.forEach((beat, i) => {
      const t0 = beat * 0.5 + 0.12;
      const vals: number[] = [];
      analysis.frames.forEach((f, fi) => {
        if (f.time >= t0 && f.time <= t0 + 0.2 && curve.targetMidis[fi] > 0) {
          vals.push(curve.targetMidis[fi]);
        }
      });
      expect(vals.length).toBeGreaterThan(0);
      expect(Math.abs(median(vals) - EXPECTED_NOTES[i])).toBeLessThan(0.5);
    });
  });
});

function makeFrames(
  notes: Array<{ midi: number; durSec: number; dip?: boolean; vibrato?: number }>,
): PitchFrame[] {
  const hop = 256 / 44100;
  const frames: PitchFrame[] = [];
  let t = 0;
  notes.forEach((note, ni) => {
    const count = Math.round(note.durSec / hop);
    for (let i = 0; i < count; i++) {
      const local = i * hop;
      const vib = note.vibrato
        ? Math.sin(2 * Math.PI * 5.4 * local) * note.vibrato *
          Math.min(1, Math.max(0, (local - 0.14) / 0.18))
        : 0;
      // Energy dip at the head of a re-articulated note.
      const dipGain =
        note.dip && ni > 0 ? Math.min(1, 0.15 + local / 0.05) : 1;
      frames.push({
        time: t,
        freq: 440,
        midi: note.midi + vib,
        confidence: 0.99,
        rms: 0.2 * dipGain,
        voiced: true,
      });
      t += hop;
    }
  });
  return frames;
}

describe("segmentPitchBlobs boundary detection", () => {
  it("splits same-pitch repeats at an energy dip", () => {
    const frames = makeFrames([
      { midi: 64, durSec: 0.5 },
      { midi: 64, durSec: 0.5, dip: true },
      { midi: 64, durSec: 0.5, dip: true },
    ]);
    const blobs = segmentPitchBlobs(frames, 0, "major");
    expect(blobs.length).toBe(3);
    expect(blobs.every((b) => b.targetMidi === 64)).toBe(true);
  });

  it("splits a flat-sung semitone step without an energy dip", () => {
    const frames = makeFrames([
      { midi: 64.05, durSec: 0.5 },
      { midi: 64.62, durSec: 0.5 }, // F sung 38 cents flat, legato
      { midi: 67.05, durSec: 0.5 },
    ]);
    const blobs = segmentPitchBlobs(frames, 0, "major");
    expect(blobs.map((b) => b.targetMidi)).toEqual([64, 65, 67]);
  });

  it("does not split a long vibrato note", () => {
    const frames = makeFrames([{ midi: 64, durSec: 1.9, vibrato: 0.45 }]);
    const blobs = segmentPitchBlobs(frames, 0, "major");
    expect(blobs.length).toBe(1);
    expect(blobs[0].targetMidi).toBe(64);
  });

  it("keeps a held note with slow drift as one blob", () => {
    const hop = 256 / 44100;
    const frames: PitchFrame[] = [];
    for (let i = 0; i < Math.round(1.2 / hop); i++) {
      frames.push({
        time: i * hop,
        freq: 440,
        midi: 63.8 + (i * hop) * 0.25, // drifts up 30 cents over the note
        confidence: 0.99,
        rms: 0.2,
        voiced: true,
      });
    }
    const blobs = segmentPitchBlobs(frames, 0, "major");
    expect(blobs.length).toBe(1);
  });
});
