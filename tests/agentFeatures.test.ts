import { describe, expect, it } from "vitest";
import {
  defaultMaster,
  defaultPitchSettings,
  defaultSpaceBus,
  defaultTrackFx,
} from "../src/audio/presets";
import {
  applyProjectOp,
  exportMidiNotesOp,
  type OpContext,
} from "../src/agent/projectOps";
import { TOOL_DEFS, parseToolArgs } from "../src/agent/toolSchemas";
import type { AudioClip, PitchBlob, StudioProject, Track } from "../src/types/studio";

const ctx: OpContext = { selectedTrackId: "t1", selectedClipId: "c1" };

function blob(id: string, start: number, end: number, midi = 69): PitchBlob {
  return {
    id, startTime: start, endTime: end, rawMidi: midi, targetMidi: midi,
    correctionOverride: null, vibratoScaleOverride: null, formantOverride: null,
    gainDb: 0, meanEnergy: 0.2,
  };
}

function track(id: string, clipId: string, blobs: PitchBlob[]): Track {
  const clip: AudioClip = {
    id: clipId, name: `${id} clip`, startTime: 0, offset: 0, duration: 4,
    totalDuration: 4, gainDb: 0, fadeIn: 0, fadeOut: 0,
    rawChannels: [new Float32Array(44100 * 4)], sampleRate: 44100,
    waveformPeaks: [], analysis: null, blobs, drawnPitch: [], processedChannels: null,
  };
  return {
    id, name: id, role: "vocal", color: "#38bdf8", trimDb: 0, phaseInvert: false,
    volumeDb: 0, pan: 0, mute: false, solo: false, armed: false,
    sendReverb: 0.25, sendDelay: 0.1,
    pitch: defaultPitchSettings("vocal"), fx: defaultTrackFx("vocal"), clips: [clip],
  };
}

function makeProject(): StudioProject {
  return {
    name: "test", bpm: 120, timeSig: 4,
    tracks: [
      track("t1", "c1", [blob("b1", 1.05, 1.5), blob("b2", 2.1, 2.6, 72)]),
      track("t2", "c2", [blob("g1", 1.0, 1.45), blob("g2", 2.0, 2.5, 72)]),
    ],
    spaceBus: defaultSpaceBus(), master: defaultMaster(),
    loop: { enabled: false, startTime: 0, endTime: 16 },
  };
}

describe("new MCP tools", () => {
  it("registers 37 tools with schemas", () => {
    expect(TOOL_DEFS.length).toBe(37);
    for (const name of ["align_to_guide", "set_cleanup", "set_automation", "create_harmony_voices", "split_clip", "set_clip_fades", "select_take", "measure_loudness", "apply_mastering", "export_midi_notes"]) {
      expect(TOOL_DEFS.some((d) => d.name === name)).toBe(true);
    }
    expect(() => parseToolArgs("align_to_guide", { trackId: "t1", guideTrackId: "t2" })).not.toThrow();
    expect(() => parseToolArgs("set_automation", { trackId: "t1", param: "volumeDb" })).toThrow();
  });

  it("align_to_guide shifts notes toward guide onsets", () => {
    const outcome = applyProjectOp(makeProject(), "align_to_guide", {
      trackId: "t1", guideTrackId: "t2", strength: 1,
    }, ctx);
    expect(outcome.changed).toBe(true);
    expect(outcome.result.matched).toBe(2);
    const blobs = outcome.project.tracks[0].clips[0].blobs;
    expect(blobs[0].timingShiftSec).toBeCloseTo(-0.05, 3);
    expect(outcome.reprocessTrackIds).toContain("t1");
  });

  it("set_cleanup and set_automation patch the track", () => {
    let outcome = applyProjectOp(makeProject(), "set_cleanup", {
      trackId: "t1", patch: { enabled: true, breathReduction: 0.7 },
    }, ctx);
    expect(outcome.project.tracks[0].cleanup?.breathReduction).toBe(0.7);
    outcome = applyProjectOp(outcome.project, "set_automation", {
      trackId: "t1", param: "volumeDb",
      points: [{ time: 0, value: -6 }, { time: 2, value: 0 }],
    }, ctx);
    expect(outcome.project.tracks[0].automation?.volumeDb).toHaveLength(2);
  });

  it("create_harmony_voices makes multiple tracks, chord-aware", () => {
    const outcome = applyProjectOp(makeProject(), "create_harmony_voices", {
      sourceTrackId: "t1", preset: "sandwich", chord: "C",
    }, ctx);
    expect(outcome.project.tracks).toHaveLength(4);
    expect((outcome.result.newTrackIds as string[]).length).toBe(2);
    const chorus = applyProjectOp(makeProject(), "create_harmony_voices", {
      sourceTrackId: "t1", preset: "chorus4",
    }, ctx);
    expect(chorus.project.tracks).toHaveLength(6);
  });

  it("split_clip, fades and take selection", () => {
    let outcome = applyProjectOp(makeProject(), "split_clip", {
      trackId: "t1", clipId: "c1", timeSec: 2,
    }, ctx);
    expect(outcome.project.tracks[0].clips).toHaveLength(2);
    const rightId = outcome.result.rightClipId as string;
    outcome = applyProjectOp(outcome.project, "set_clip_fades", {
      trackId: "t1", clipId: "c1", crossfadeNextSec: 0.08,
    }, ctx);
    expect(outcome.project.tracks[0].clips[0].fadeOut).toBe(0.08);
    expect(outcome.project.tracks[0].clips.find((c) => c.id === rightId)?.fadeIn).toBe(0.08);

    const project = makeProject();
    project.tracks[0].clips[0].takeGroupId = "g";
    project.tracks[0].clips.push({
      ...project.tracks[0].clips[0], id: "c1b", name: "take2", takeGroupId: "g", muted: true,
    });
    const take = applyProjectOp(project, "select_take", { trackId: "t1", clipId: "c1b" }, ctx);
    expect(take.project.tracks[0].clips.find((c) => c.id === "c1")?.muted).toBe(true);
    expect(take.project.tracks[0].clips.find((c) => c.id === "c1b")?.muted).toBe(false);
  });

  it("edit_notes accepts timing and sibilant edits", () => {
    const outcome = applyProjectOp(makeProject(), "edit_notes", {
      trackId: "t1", blobIds: ["b1"], timingShiftSec: -0.03, sibilantGainDb: -6,
    }, ctx);
    const b = outcome.project.tracks[0].clips[0].blobs[0];
    expect(b.timingShiftSec).toBe(-0.03);
    expect(b.sibilantGainDb).toBe(-6);
  });

  it("export_midi_notes returns note data", () => {
    const result = exportMidiNotesOp(makeProject(), { trackId: "t1" });
    expect(result.noteCount).toBe(2);
    expect((result.notes as Array<{ midi: number }>)[0].midi).toBe(69);
  });
});
