import { describe, expect, it } from "vitest";
import {
  defaultMaster,
  defaultPitchSettings,
  defaultSpaceBus,
  defaultTrackFx,
} from "../src/audio/presets";
import {
  AgentToolError,
  applyProjectOp,
  listNotes,
  projectOverview,
  type OpContext,
} from "../src/agent/projectOps";
import {
  TOOL_DEFS,
  parseToolArgs,
} from "../src/agent/toolSchemas";
import type {
  AudioClip,
  PitchBlob,
  StudioProject,
  Track,
} from "../src/types/studio";

const ctx: OpContext = { selectedTrackId: "t1", selectedClipId: "c1" };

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

function makeProject(): StudioProject {
  const clip: AudioClip = {
    id: "c1",
    name: "vocal take",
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
    blobs: [
      blob("b1", 0, 1, 60.4, 60),
      blob("b2", 1, 2, 62.3, 62),
      blob("b3", 2, 3, 64.45, 64),
      blob("b4", 3, 4, 65.1, 65),
    ],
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
    loop: { enabled: true, startTime: 0, endTime: 4 },
  };
}

describe("tool schemas", () => {
  it("defines every tool once with annotations", () => {
    const names = TOOL_DEFS.map((d) => d.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toContain("apply_reference_notes");
    expect(names).toContain("create_harmony_from_reference");
    for (const def of TOOL_DEFS) {
      expect(def.description.length).toBeGreaterThan(40);
      expect(def.annotations.openWorldHint).toBe(false);
    }
    const del = TOOL_DEFS.find((d) => d.name === "delete_track");
    expect(del?.annotations.destructiveHint).toBe(true);
  });

  it("rejects out-of-range and malformed args", () => {
    expect(() => parseToolArgs("set_track_mixer", { trackId: "t1", patch: { pan: 5 } })).toThrow();
    expect(() => parseToolArgs("delete_track", { trackId: "t1" })).toThrow();
    expect(() => parseToolArgs("edit_notes", { trackId: "t1" })).toThrow();
    expect(() =>
      parseToolArgs("apply_reference_notes", {
        trackId: "t1",
        notes: Array.from({ length: 5001 }, () => ({ startTime: 0, endTime: 1, midi: 60 })),
      }),
    ).toThrow();
  });

  it("validates batch operations with per-tool schemas", () => {
    const ok = parseToolArgs("apply_batch", {
      operations: [
        { tool: "set_project", args: { patch: { bpm: 128 } } },
        { tool: "delete_clip", args: { trackId: "t1", clipId: "c1", confirm: true } },
      ],
    });
    expect(ok).toBeTruthy();
    expect(() =>
      parseToolArgs("apply_batch", {
        operations: [{ tool: "transport", args: { action: "play" } }],
      }),
    ).toThrow();
    expect(() =>
      parseToolArgs("apply_batch", {
        operations: [{ tool: "set_project", args: { patch: { bpm: 9999 } } }],
      }),
    ).toThrow();
  });
});

describe("project ops", () => {
  it("overview exposes ids and selection without PCM", () => {
    const overview = projectOverview(makeProject(), {
      selectedTrackId: "t1",
      selectedClipId: "c1",
      topTab: "pitch",
      isPlaying: false,
      isRecording: false,
      playheadTime: 0,
      canUndo: false,
      canRedo: false,
    });
    const tracks = overview.tracks as Array<Record<string, unknown>>;
    expect(tracks[0].id).toBe("t1");
    expect(JSON.stringify(overview)).not.toContain("rawChannels");
  });

  it("list_notes reports cents deviation and pagination", () => {
    const res = listNotes(makeProject(), { trackId: "t1", limit: 2 }, ctx);
    expect(res.totalNotes).toBe(4);
    expect(res.returned).toBe(2);
    expect(res.truncated).toBe(true);
    const notes = res.notes as Array<Record<string, unknown>>;
    expect(notes[0].centsFromTarget).toBe(40);
  });

  it("edit_notes transposes selected blobs only and marks reprocess", () => {
    const project = makeProject();
    const outcome = applyProjectOp(
      project,
      "edit_notes",
      { trackId: "t1", blobIds: ["b2"], transposeSemitones: 2 },
      ctx,
    );
    const blobs = outcome.project.tracks[0].clips[0].blobs;
    expect(blobs.find((b) => b.id === "b2")?.targetMidi).toBe(64);
    expect(blobs.find((b) => b.id === "b1")?.targetMidi).toBe(60);
    expect(outcome.reprocessTrackIds).toEqual(["t1"]);
    // Original snapshot untouched (batch draft semantics).
    expect(project.tracks[0].clips[0].blobs[1].targetMidi).toBe(62);
  });

  it("edit_notes by range + snap + overrides", () => {
    const outcome = applyProjectOp(
      makeProject(),
      "edit_notes",
      {
        trackId: "t1",
        range: { startTime: 0.5, endTime: 2.5 },
        setTargetMidi: 61,
        snapToScale: true,
        correctionOverride: 0.5,
        gainDbDelta: -3,
      },
      ctx,
    );
    const blobs = outcome.project.tracks[0].clips[0].blobs;
    // b1,b2,b3 overlap the range; 61 (C#) snaps to 60 or 62 in C major.
    for (const id of ["b1", "b2", "b3"]) {
      const b = blobs.find((x) => x.id === id)!;
      expect([60, 62]).toContain(b.targetMidi);
      expect(b.correctionOverride).toBe(0.5);
      expect(b.gainDb).toBe(-3);
    }
    expect(blobs.find((b) => b.id === "b4")?.targetMidi).toBe(65);
  });

  it("unknown ids are actionable errors", () => {
    expect(() =>
      applyProjectOp(makeProject(), "edit_notes", { trackId: "nope", transposeSemitones: 1 }, ctx),
    ).toThrow(AgentToolError);
    expect(() =>
      applyProjectOp(
        makeProject(),
        "edit_notes",
        { trackId: "t1", blobIds: ["missing"], transposeSemitones: 1 },
        ctx,
      ),
    ).toThrow(/list_notes/);
  });

  it("set_track_fx partial patch keeps other modules", () => {
    const project = makeProject();
    const outcome = applyProjectOp(
      project,
      "set_track_fx",
      { trackId: "t1", eq: { highGain: 6 }, order: ["comp", "eq", "sat", "mod"] },
      ctx,
    );
    const fx = outcome.project.tracks[0].fx;
    expect(fx.eq.highGain).toBe(6);
    expect(fx.eq.lowGain).toBe(project.tracks[0].fx.eq.lowGain);
    expect(fx.order[0]).toBe("comp");
    expect(fx.comp).toEqual(project.tracks[0].fx.comp);
  });

  it("apply_preset rejects unknown preset ids with the known list", () => {
    expect(() =>
      applyProjectOp(
        makeProject(),
        "apply_preset",
        { trackId: "t1", kind: "pitch", presetId: "nope" },
        ctx,
      ),
    ).toThrow(/natural/);
    const outcome = applyProjectOp(
      makeProject(),
      "apply_preset",
      { trackId: "t1", kind: "pitch", presetId: "kerokero" },
      ctx,
    );
    expect(outcome.project.tracks[0].pitch.correction).toBe(1);
  });

  it("delete_track refuses the last track", () => {
    expect(() =>
      applyProjectOp(makeProject(), "delete_track", { trackId: "t1", confirm: true }, ctx),
    ).toThrow(/last remaining/);
  });

  it("batch-style chaining: draft ops compose, failure leaves draft uncommitted", () => {
    const project = makeProject();
    const step1 = applyProjectOp(project, "set_project", { patch: { bpm: 140 } }, ctx);
    expect(step1.project.bpm).toBe(140);
    expect(() =>
      applyProjectOp(step1.project, "delete_track", { trackId: "t1", confirm: true }, ctx),
    ).toThrow();
    // The caller only commits after every op succeeds, so the original
    // project is still the live one.
    expect(project.bpm).toBe(120);
  });
});

describe("strict schemas and no-op detection", () => {
  it("rejects unknown keys at every level", () => {
    expect(() =>
      parseToolArgs("set_track_mixer", { trackId: "t1", patch: { pan: 0 }, extra: 1 }),
    ).toThrow();
    expect(() =>
      parseToolArgs("set_track_mixer", { trackId: "t1", patch: { pann: 0 } }),
    ).toThrow();
    expect(() =>
      parseToolArgs("get_project_overview", { verbose: true }),
    ).toThrow();
    expect(() =>
      parseToolArgs("apply_reference_notes", {
        trackId: "t1",
        notes: [{ startTime: 0, endTime: 1, midi: 60, velocity: 90 }],
      }),
    ).toThrow();
  });

  it("rejects empty patches", () => {
    expect(() =>
      parseToolArgs("set_track_mixer", { trackId: "t1", patch: {} }),
    ).toThrow(/empty/);
    expect(() => parseToolArgs("set_project", { patch: {} })).toThrow(/empty/);
    expect(() =>
      parseToolArgs("set_pitch_settings", { trackId: "t1", patch: {} }),
    ).toThrow(/empty/);
    expect(() =>
      parseToolArgs("set_space_and_master", { space: {} }),
    ).toThrow(/empty/);
    expect(() =>
      parseToolArgs("set_track_fx", { trackId: "t1", eq: {} }),
    ).toThrow(/empty/);
  });

  it("splitAtTime is exclusive with other edits", () => {
    expect(() =>
      parseToolArgs("edit_notes", {
        trackId: "t1",
        blobIds: ["b1"],
        splitAtTime: 0.5,
        transposeSemitones: 2,
      }),
    ).toThrow(/exclusive/);
    expect(
      parseToolArgs("edit_notes", {
        trackId: "t1",
        blobIds: ["b1"],
        splitAtTime: 0.5,
      }),
    ).toBeTruthy();
  });

  it("no-op edits report changed:false and return the original project", () => {
    const project = makeProject();
    const outcome = applyProjectOp(
      project,
      "set_track_mixer",
      { trackId: "t1", patch: { pan: 0, volumeDb: 0 } },
      ctx,
    );
    expect(outcome.changed).toBe(false);
    expect(outcome.result.changed).toBe(false);
    expect(outcome.project).toBe(project);
    expect(outcome.reprocessTrackIds).toEqual([]);

    const real = applyProjectOp(
      project,
      "set_track_mixer",
      { trackId: "t1", patch: { pan: 0.25 } },
      ctx,
    );
    expect(real.changed).toBe(true);
    expect(real.result.changed).toBe(true);
  });
});
