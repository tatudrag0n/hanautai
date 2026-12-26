import { snapMidiToScale } from "../dsp/musicTheory";
import type { PitchBlob, PitchSettings } from "../types/studio";

/**
 * Reference-note alignment (Phase 1 of the "separate the original song and
 * auto-correct against it" goal): an external agent separates lead/harmony
 * stems (Demucs/UVR locally), transcribes them to a note list, and sends the
 * notes here. Each target blob adopts the reference note with the longest
 * time overlap — the same rule as alignBlobsToReference for reference audio,
 * extended with explicit time scale/offset, confidence filtering, overlap
 * resolution and before/after deviation statistics.
 */

export interface ReferenceNote {
  startTime: number;
  endTime: number;
  midi: number;
  confidence?: number;
}

export interface ReferenceAlignOptions {
  /** Clip duration the reference is mapped onto (seconds). */
  clipDuration: number;
  timeOffsetSec?: number;
  /**
   * Multiplier for reference times. Default 1 (reference already shares the
   * clip timeline — the normal case for a stem separated from the same
   * song). Proportional stretching onto the clip happens only when the
   * caller explicitly passes "proportional".
   */
  timeScale?: number | "proportional";
  /** Default false: keep the reference pitch class as transcribed. */
  snapToScale?: boolean;
  minConfidence?: number;
  pitch: Pick<PitchSettings, "keyRoot" | "scale" | "customNotes">;
  /**
   * Octave handling for adopted targets. "nearestRaw" (lead) folds each
   * reference pitch class to the octave nearest the blob's rawMidi, so a
   * reference transcribed an octave off still corrects in place.
   * "globalOffset" (harmony) derives ONE octave offset from the median
   * reference-vs-raw difference of the whole line, preserving the harmony
   * interval contour instead of folding note by note.
   */
  octaveMode?: "nearestRaw" | "globalOffset";
  /** Mute blobs with no reference overlap (harmony creation). */
  muteUnmatched?: boolean;
}

export interface ReferenceAlignStats {
  referenceNotesReceived: number;
  referenceNotesUsed: number;
  referenceNotesDropped: number;
  timeScaleApplied: number;
  timeOffsetSec: number;
  /** Octave offset removed from reference targets (globalOffset mode). */
  octaveOffsetSemitones: number;
  matched: number;
  unmatched: number;
  /** Mean |raw - target| over matched blobs, cents. */
  meanAbsCentsBefore: number | null;
  meanAbsCentsAfter: number | null;
  maxAbsCentsBefore: number | null;
  maxAbsCentsAfter: number | null;
}

export interface ReferenceNotesResult {
  blobs: PitchBlob[];
  stats: ReferenceAlignStats;
}

const MAX_NOTES = 5000;

/**
 * Validate and normalize a reference note list: finite ranges, end > start,
 * midi in range, confidence filter, sorted by start. Overlapping reference
 * notes are kept (alignment picks the longest overlap; ties go to the
 * higher-confidence note). Throws on structurally invalid input.
 */
export function normalizeReferenceNotes(
  notes: ReferenceNote[],
  minConfidence = 0,
): { used: ReferenceNote[]; dropped: number } {
  if (!Array.isArray(notes) || notes.length === 0) {
    throw new Error("notes must be a non-empty array");
  }
  if (notes.length > MAX_NOTES) {
    throw new Error(`notes exceeds the ${MAX_NOTES} note limit (${notes.length})`);
  }
  let dropped = 0;
  const used: ReferenceNote[] = [];
  for (const [i, n] of notes.entries()) {
    if (
      !n ||
      !Number.isFinite(n.startTime) ||
      !Number.isFinite(n.endTime) ||
      !Number.isFinite(n.midi)
    ) {
      throw new Error(`notes[${i}] has non-finite startTime/endTime/midi`);
    }
    if (n.startTime < 0 || n.endTime <= n.startTime) {
      throw new Error(`notes[${i}] must satisfy 0 <= startTime < endTime`);
    }
    if (n.midi < 12 || n.midi > 120) {
      throw new Error(`notes[${i}].midi ${n.midi} is outside 12..120`);
    }
    if ((n.confidence ?? 1) < minConfidence) {
      dropped++;
      continue;
    }
    used.push({ ...n });
  }
  if (used.length === 0) {
    throw new Error("all reference notes were dropped by minConfidence");
  }
  used.sort((a, b) => a.startTime - b.startTime || a.endTime - b.endTime);
  return { used, dropped };
}

export function alignBlobsToReferenceNotes(
  targetBlobs: PitchBlob[],
  notes: ReferenceNote[],
  options: ReferenceAlignOptions,
): ReferenceNotesResult {
  const { used, dropped } = normalizeReferenceNotes(
    notes,
    options.minConfidence ?? 0,
  );
  const offset = options.timeOffsetSec ?? 0;
  const refSpan = Math.max(...used.map((n) => n.endTime));
  const scale =
    options.timeScale === "proportional"
      ? refSpan > 0 && options.clipDuration > 0
        ? options.clipDuration / refSpan
        : 1
      : (options.timeScale ?? 1);
  if (!Number.isFinite(scale) || scale <= 0) {
    throw new Error(`invalid timeScale ${scale}`);
  }
  const mapped = used.map((n) => ({
    start: n.startTime * scale + offset,
    end: n.endTime * scale + offset,
    midi: n.midi,
    confidence: n.confidence ?? 1,
  }));

  // First pass: pick the best-overlapping reference note per blob.
  const bestFor = targetBlobs.map((tb) => {
    let best: { overlap: number; midi: number; confidence: number } | null =
      null;
    for (const rb of mapped) {
      const overlap =
        Math.min(tb.endTime, rb.end) - Math.max(tb.startTime, rb.start);
      if (overlap <= 0) continue;
      if (
        !best ||
        overlap > best.overlap + 1e-9 ||
        (Math.abs(overlap - best.overlap) <= 1e-9 &&
          rb.confidence > best.confidence)
      ) {
        best = { overlap, midi: rb.midi, confidence: rb.confidence };
      }
    }
    return best;
  });

  // Harmony: one global octave offset from the median lead difference, so
  // a harmony line transcribed an octave off lands as a whole, while a
  // genuine +4/+7 interval (median diff within ±6) is left untouched.
  let octaveOffset = 0;
  if (options.octaveMode === "globalOffset") {
    const diffs = targetBlobs
      .map((tb, i) => (bestFor[i] ? bestFor[i]!.midi - tb.rawMidi : null))
      .filter((d): d is number => d !== null)
      .sort((a, b) => a - b);
    if (diffs.length > 0) {
      const median = diffs[Math.floor(diffs.length / 2)];
      octaveOffset = 12 * Math.round(median / 12);
    }
  }

  let matched = 0;
  const before: number[] = [];
  const after: number[] = [];
  const blobs = targetBlobs.map((tb, i) => {
    const best = bestFor[i];
    if (!best) {
      return options.muteUnmatched ? { ...tb, gainDb: -60 } : tb;
    }
    matched++;
    // Pitch class first (rounded, optionally scale-snapped), then octave.
    const pitchClass =
      options.snapToScale === true
        ? snapMidiToScale(
            best.midi,
            options.pitch.keyRoot,
            options.pitch.scale,
            options.pitch.customNotes,
          )
        : Math.round(best.midi);
    const target =
      options.octaveMode === "globalOffset"
        ? pitchClass - octaveOffset
        : pitchClass + 12 * Math.round((tb.rawMidi - pitchClass) / 12);
    before.push(Math.abs(tb.rawMidi - tb.targetMidi) * 100);
    after.push(Math.abs(tb.rawMidi - target) * 100);
    return { ...tb, targetMidi: target };
  });

  const mean = (xs: number[]) =>
    xs.length ? Math.round(xs.reduce((s, v) => s + v, 0) / xs.length) : null;
  const max = (xs: number[]) =>
    xs.length ? Math.round(Math.max(...xs)) : null;

  return {
    blobs,
    stats: {
      referenceNotesReceived: notes.length,
      referenceNotesUsed: used.length,
      referenceNotesDropped: dropped,
      timeScaleApplied: Math.round(scale * 10000) / 10000,
      timeOffsetSec: offset,
      octaveOffsetSemitones: octaveOffset,
      matched,
      unmatched: targetBlobs.length - matched,
      meanAbsCentsBefore: mean(before),
      meanAbsCentsAfter: mean(after),
      maxAbsCentsBefore: max(before),
      maxAbsCentsAfter: max(after),
    },
  };
}
