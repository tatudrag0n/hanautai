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
  /** Omit for proportional scaling of the reference span onto the clip. */
  timeScale?: number;
  snapToScale?: boolean;
  minConfidence?: number;
  pitch: Pick<PitchSettings, "keyRoot" | "scale" | "customNotes">;
}

export interface ReferenceAlignStats {
  referenceNotesReceived: number;
  referenceNotesUsed: number;
  referenceNotesDropped: number;
  timeScaleApplied: number;
  timeOffsetSec: number;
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
    options.timeScale ??
    (refSpan > 0 && options.clipDuration > 0
      ? options.clipDuration / refSpan
      : 1);
  if (!Number.isFinite(scale) || scale <= 0) {
    throw new Error(`invalid timeScale ${scale}`);
  }
  const mapped = used.map((n) => ({
    start: n.startTime * scale + offset,
    end: n.endTime * scale + offset,
    midi: n.midi,
    confidence: n.confidence ?? 1,
  }));

  let matched = 0;
  const before: number[] = [];
  const after: number[] = [];
  const blobs = targetBlobs.map((tb) => {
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
    if (!best) return tb;
    matched++;
    const target =
      options.snapToScale === false
        ? Math.round(best.midi)
        : snapMidiToScale(
            best.midi,
            options.pitch.keyRoot,
            options.pitch.scale,
            options.pitch.customNotes,
          );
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
      matched,
      unmatched: targetBlobs.length - matched,
      meanAbsCentsBefore: mean(before),
      meanAbsCentsAfter: mean(after),
      maxAbsCentsBefore: max(before),
      maxAbsCentsAfter: max(after),
    },
  };
}
