import { describe, expect, it } from "vitest";
import {
  defaultMaster,
  defaultPitchSettings,
  defaultSpaceBus,
  defaultTrackFx,
} from "../src/audio/presets";
import { applyProjectOp, type OpContext } from "../src/agent/projectOps";
import {
  alignBlobsToReferenceNotes,
  normalizeReferenceNotes,
} from "../src/agent/referenceNotes";
import type {
  AudioClip,
  PitchBlob,
  StudioProject,
  Track,
} from "../src/types/studio";

const ctx: OpContext = { selectedTrackId: "t1", selectedClipId: "c1" };
const pitch = {
  keyRoot: 0,
  scale: "major" as const,
  customNotes: [true, false, true, false, true, true, false, true, false, true, false, true],
};

function blob(id: string, start: number, end: number, raw: number, target: number): PitchBlob {
  return {
    id,
    startTime: start,
    endTime: end,
    rawMidi: raw,
    targetMidi: target,
    correctionOverride: null,
    vibratoScaleOverride: null,
    formantOverride: null,
    gainDb: 0,
    meanEnergy: 0.2,
  };
}

const targetBlobs = [
  blob("b1", 0, 1, 60.4, 60),
  blob("b2", 1, 2, 62.3, 62),
  blob("b3", 2, 3, 64.45, 64),
  blob("b4", 3, 4, 65.1, 65),
];

describe("normalizeReferenceNotes", () => {
  it("sorts notes and drops low-confidence ones", () => {
    const { used, dropped } = normalizeReferenceNotes(
      [
        { startTime: 2, endTime: 3, midi: 64 },
        { startTime: 0, endTime: 1, midi: 60, confidence: 0.2 },
        { startTime: 1, endTime: 2, midi: 62, confidence: 0.9 },
      ],
      0.5,
    );
    expect(dropped).toBe(1);
    expect(used.map((n) => n.midi)).toEqual([62, 64]);
  });

  it("rejects invalid ranges and oversized lists", () => {
    expect(() =>
      normalizeReferenceNotes([{ startTime: 1, endTime: 1, midi: 60 }]),
    ).toThrow();
    expect(() =>
      normalizeReferenceNotes([{ startTime: 0, endTime: 1, midi: 200 }]),
    ).toThrow();
    expect(() =>
      normalizeReferenceNotes(
        Array.from({ length: 5001 }, () => ({ startTime: 0, endTime: 1, midi: 60 })),
      ),
    ).toThrow(/5000/);
  });
});

describe("alignBlobsToReferenceNotes", () => {
  it("default timeScale is 1 (same timeline), no implicit stretching", () => {
    // Reference is 8s long, clip is 4s. Without an explicit timeScale the
    // reference keeps its own timeline: only the first two notes overlap.
    const { blobs, stats } = alignBlobsToReferenceNotes(
      targetBlobs,
      [
        { startTime: 0, endTime: 2, midi: 60 },
        { startTime: 2, endTime: 4, midi: 62 },
        { startTime: 4, endTime: 6, midi: 64 },
        { startTime: 6, endTime: 8, midi: 65 },
      ],
      { clipDuration: 4, pitch },
    );
    expect(stats.timeScaleApplied).toBe(1);
    expect(stats.matched).toBe(4);
    // b1/b2 overlap the 0..2s note longest (tie -> first), b3/b4 the 2..4s.
    expect(blobs.map((b) => b.targetMidi)).toEqual([60, 60, 62, 62]);
  });

  it("proportional scaling only when explicitly requested", () => {
    const { blobs, stats } = alignBlobsToReferenceNotes(
      targetBlobs,
      [
        { startTime: 0, endTime: 2, midi: 60 },
        { startTime: 2, endTime: 4, midi: 62 },
        { startTime: 4, endTime: 6, midi: 64 },
        { startTime: 6, endTime: 8, midi: 65 },
      ],
      { clipDuration: 4, timeScale: "proportional", pitch },
    );
    expect(stats.timeScaleApplied).toBe(0.5);
    expect(stats.matched).toBe(4);
    expect(stats.unmatched).toBe(0);
    expect(blobs.map((b) => b.targetMidi)).toEqual([60, 62, 64, 65]);
  });

  it("folds reference pitch class to the octave nearest rawMidi", () => {
    // Reference transcribed an octave up: 72/74/76/77 over raw 60..65.
    const { blobs } = alignBlobsToReferenceNotes(
      targetBlobs,
      [
        { startTime: 0, endTime: 1, midi: 72 },
        { startTime: 1, endTime: 2, midi: 74 },
        { startTime: 2, endTime: 3, midi: 76 },
        { startTime: 3, endTime: 4, midi: 77 },
      ],
      { clipDuration: 4, pitch },
    );
    expect(blobs.map((b) => b.targetMidi)).toEqual([60, 62, 64, 65]);
  });

  it("harmony mode uses one global octave offset, preserving intervals", () => {
    // Harmony a third above lead but transcribed an octave up (76/79/81/83
    // over raw 60.4/62.3/64.45/65.1): median diff ~16 -> offset 12, so the
    // line lands at 64/67/69/71 as a whole instead of folding per note.
    const { blobs, stats } = alignBlobsToReferenceNotes(
      targetBlobs,
      [
        { startTime: 0, endTime: 1, midi: 76 },
        { startTime: 1, endTime: 2, midi: 79 },
        { startTime: 2, endTime: 3, midi: 81 },
        { startTime: 3, endTime: 4, midi: 83 },
      ],
      { clipDuration: 4, pitch, octaveMode: "globalOffset" },
    );
    expect(stats.octaveOffsetSemitones).toBe(12);
    expect(blobs.map((b) => b.targetMidi)).toEqual([64, 67, 69, 71]);
  });

  it("snapToScale defaults to false (chromatic reference kept)", () => {
    const { blobs } = alignBlobsToReferenceNotes(
      [blob("b1", 0, 1, 61.2, 61)],
      [{ startTime: 0, endTime: 1, midi: 61 }],
      { clipDuration: 1, pitch },
    );
    expect(blobs[0].targetMidi).toBe(61);
  });

  it("muteUnmatched silences blobs without reference overlap", () => {
    const { blobs, stats } = alignBlobsToReferenceNotes(
      targetBlobs,
      [{ startTime: 0, endTime: 1, midi: 64 }],
      { clipDuration: 4, pitch, octaveMode: "globalOffset", muteUnmatched: true },
    );
    expect(stats.matched).toBe(1);
    expect(blobs[0].gainDb).toBe(0);
    expect(blobs.slice(1).map((b) => b.gainDb)).toEqual([-60, -60, -60]);
  });

  it("honors explicit timeScale and offset; unmatched keep targets", () => {
    const { blobs, stats } = alignBlobsToReferenceNotes(
      targetBlobs,
      [{ startTime: 0, endTime: 1, midi: 67 }],
      { clipDuration: 4, timeScale: 1, timeOffsetSec: 2, pitch },
    );
    expect(stats.matched).toBe(1);
    expect(stats.unmatched).toBe(3);
    expect(blobs[2].targetMidi).toBe(67);
    expect(blobs[0].targetMidi).toBe(60);
  });

  it("reports before/after deviation statistics over matched notes", () => {
    const { stats } = alignBlobsToReferenceNotes(
      targetBlobs,
      [
        { startTime: 0, endTime: 1, midi: 60 },
        { startTime: 1, endTime: 2, midi: 64 },
      ],
      { clipDuration: 4, timeScale: 1, pitch },
    );
    // Before: |60.4-60|=40c, |62.3-62|=30c -> mean 35, max 40.
    expect(stats.meanAbsCentsBefore).toBe(35);
    expect(stats.maxAbsCentsBefore).toBe(40);
    // After: |60.4-60|=40c, |62.3-64|=170c -> mean 105, max 170.
    expect(stats.meanAbsCentsAfter).toBe(105);
    expect(stats.maxAbsCentsAfter).toBe(170);
  });

  it("overlapping reference notes resolve to longest overlap, then confidence", () => {
    const { blobs } = alignBlobsToReferenceNotes(
      [blob("b1", 0, 2, 60, 60)],
      [
        { startTime: 0, endTime: 2, midi: 62, confidence: 0.4 },
        { startTime: 0, endTime: 2, midi: 64, confidence: 0.9 },
        { startTime: 0, endTime: 0.5, midi: 67, confidence: 1 },
      ],
      { clipDuration: 2, timeScale: 1, pitch },
    );
    expect(blobs[0].targetMidi).toBe(64);
  });

  it("snapToScale=false keeps chromatic targets rounded", () => {
    const { blobs } = alignBlobsToReferenceNotes(
      [blob("b1", 0, 1, 60, 60)],
      [{ startTime: 0, endTime: 1, midi: 61.4 }],
      { clipDuration: 1, timeScale: 1, snapToScale: false, pitch },
    );
    expect(blobs[0].targetMidi).toBe(61);
  });
});

function makeProject(): StudioProject {
  const clip: AudioClip = {
    id: "c1",
    name: "vocal",
    startTime: 0,
    offset: 0,
    duration: 4,
    totalDuration: 4,
    gainDb: 0,
    fadeIn: 0,
    fadeOut: 0,
    rawChannels: [new Float32Array(44100 * 4)],
    sampleRate: 44100,
    waveformPeaks: [],
    analysis: {
      sampleRate: 44100,
      hopSize: 256,
      frameSize: 2048,
      duration: 4,
      frames: [],
      marks: [],
      blobs: [],
      waveformPeaks: new Float32Array(0),
    },
    blobs: targetBlobs.map((b) => ({ ...b })),
    drawnPitch: [],
    processedChannels: null,
  };
  const track: Track = {
    id: "t1",
    name: "Vocal",
    role: "vocal",
    color: "#38bdf8",
    trimDb: 0,
    phaseInvert: false,
    volumeDb: 0,
    pan: 0,
    mute: false,
    solo: false,
    armed: true,
    sendReverb: 0.2,
    sendDelay: 0.1,
    pitch: { ...defaultPitchSettings("vocal"), keyRoot: 0, scale: "major" },
    fx: defaultTrackFx("vocal"),
    clips: [clip],
  };
  return {
    name: "Test",
    bpm: 120,
    timeSig: 4,
    tracks: [track],
    spaceBus: defaultSpaceBus(),
    master: defaultMaster(),
    loop: { enabled: false, startTime: 0, endTime: 4 },
  };
}

const harmonyNotes = [
  { startTime: 0, endTime: 1, midi: 64 },
  { startTime: 1, endTime: 2, midi: 67 },
  { startTime: 2, endTime: 3, midi: 69 },
  { startTime: 3, endTime: 4, midi: 71 },
];

describe("reference note tools via project ops", () => {
  it("apply_reference_notes dryRun reports stats and changes nothing", () => {
    const project = makeProject();
    const outcome = applyProjectOp(
      project,
      "apply_reference_notes",
      { trackId: "t1", notes: harmonyNotes, timeScale: 1, dryRun: true },
      ctx,
    );
    expect(outcome.changed).toBe(false);
    expect(outcome.project).toBe(project);
    expect(outcome.result.matched).toBe(4);
    expect(outcome.result.meanAbsCentsAfter).toBeGreaterThan(0);
  });

  it("apply_reference_notes sets targets and enables pitch correction", () => {
    const outcome = applyProjectOp(
      makeProject(),
      "apply_reference_notes",
      { trackId: "t1", notes: harmonyNotes, timeScale: 1 },
      ctx,
    );
    expect(outcome.changed).toBe(true);
    const track = outcome.project.tracks[0];
    expect(track.pitch.enabled).toBe(true);
    expect(track.clips[0].blobs.map((b) => b.targetMidi)).toEqual([64, 67, 69, 71]);
    expect(outcome.reprocessTrackIds).toEqual(["t1"]);
  });

  it("create_harmony_from_reference builds a harmony track from reference notes", () => {
    const outcome = applyProjectOp(
      makeProject(),
      "create_harmony_from_reference",
      { sourceTrackId: "t1", notes: harmonyNotes, timeScale: 1 },
      ctx,
    );
    expect(outcome.project.tracks).toHaveLength(2);
    const harmony = outcome.project.tracks[1];
    expect(harmony.role).toBe("harmony");
    expect(harmony.clips[0].blobs.map((b) => b.targetMidi)).toEqual([64, 67, 69, 71]);
    expect(outcome.result.newTrackId).toBe(harmony.id);
    // Source track targets unchanged.
    expect(outcome.project.tracks[0].clips[0].blobs.map((b) => b.targetMidi)).toEqual([
      60, 62, 64, 65,
    ]);
  });

  it("create_harmony_from_reference dryRun creates nothing", () => {
    const project = makeProject();
    const outcome = applyProjectOp(
      project,
      "create_harmony_from_reference",
      { sourceTrackId: "t1", notes: harmonyNotes, timeScale: 1, dryRun: true },
      ctx,
    );
    expect(outcome.changed).toBe(false);
    expect(outcome.project.tracks).toHaveLength(1);
    expect(outcome.result.matched).toBe(4);
  });
});
