import { z } from "zod";

/**
 * Shared MCP tool definitions for HanautAI agent access.
 *
 * This module is imported by BOTH the Cloudflare Worker (which registers the
 * tools with the official MCP SDK) and the browser tab (which re-validates
 * every call before touching the studio store). Keep it free of DOM / Worker
 * specific imports so it bundles cleanly in both places.
 *
 * All times are seconds on the clip/timeline, pitches are MIDI note numbers
 * (69 = A4), gains are dB. Raw PCM is never exposed through these tools.
 */

const id = z.string().min(1).max(200);
const finite = z.number().finite();

/** Patch objects must carry at least one field; an empty patch is a no-op bug. */
function nonEmptyPatch<T extends z.ZodType<Record<string, unknown>>>(schema: T) {
  return schema.refine((v) => Object.keys(v).length > 0, {
    message: "patch must not be empty",
  });
}

export const scaleTypeSchema = z.enum([
  "chromatic",
  "major",
  "minor",
  "harmonicMinor",
  "majorPentatonic",
  "minorPentatonic",
  "hirajoshi",
  "custom",
]);

export const trackRoleSchema = z.enum([
  "vocal",
  "harmony",
  "instrument",
  "bass",
  "drums",
]);

const pitchPatchSchema = nonEmptyPatch(
  z.strictObject({
    enabled: z.boolean(),
    bypass: z.boolean(),
    keyRoot: z.number().int().min(0).max(11).describe("0=C, 1=C#, ... 11=B"),
    scale: scaleTypeSchema,
    customNotes: z.array(z.boolean()).length(12),
    scaleLock: z.boolean(),
    correction: finite.min(0).max(1).describe("0=no correction, 1=full snap to target"),
    retuneSpeedMs: finite.min(0).max(250),
    vibratoCut: finite.min(-0.5).max(1).describe("1=flat, 0=natural, -0.5=exaggerated"),
    formantShift: finite.min(-12).max(12).describe("semitones"),
    preserveConsonants: z.boolean(),
    flexTune: finite.min(0).max(1).describe("Notes already close to target corrected less"),
  })
  .partial());

const eqPatchSchema = nonEmptyPatch(
  z.strictObject({
    enabled: z.boolean(),
    hpfEnabled: z.boolean(),
    hpfFreq: finite.min(20).max(400),
    lowFreq: finite.min(40).max(500),
    lowGain: finite.min(-15).max(15),
    midFreq: finite.min(200).max(6000),
    midGain: finite.min(-15).max(15),
    midQ: finite.min(0.3).max(10),
    highFreq: finite.min(2000).max(16000),
    highGain: finite.min(-15).max(15),
  })
  .partial());

const compPatchSchema = nonEmptyPatch(
  z.strictObject({
    enabled: z.boolean(),
    threshold: finite.min(-50).max(0),
    ratio: finite.min(1).max(20),
    attackMs: finite.min(0.5).max(100),
    releaseMs: finite.min(10).max(1000),
    knee: finite.min(0).max(30),
    makeupDb: finite.min(-6).max(24),
    deEsserAmount: finite.min(0).max(1),
    deEsserFreq: finite.min(4000).max(10000),
    gateThreshold: finite.min(-80).max(-20).describe("-80 = gate off"),
  })
  .partial());

const satPatchSchema = nonEmptyPatch(
  z.strictObject({
    enabled: z.boolean(),
    mode: z.enum(["tube", "tape", "crisp", "lofi"]),
    drive: finite.min(0).max(1),
    tone: finite.min(-1).max(1),
    mix: finite.min(0).max(1),
  })
  .partial());

const modPatchSchema = nonEmptyPatch(
  z.strictObject({
    enabled: z.boolean(),
    mode: z.enum(["doubler", "chorus", "wide"]),
    rate: finite.min(0.1).max(5),
    depth: finite.min(0).max(1),
    mix: finite.min(0).max(1),
  })
  .partial());

const spacePatchSchema = nonEmptyPatch(
  z.strictObject({
    reverbType: z.enum(["hall", "plate", "room", "booth", "cathedral"]),
    reverbReturnDb: finite.min(-30).max(6),
    reverbDecay: finite.min(0.4).max(5),
    reverbPreDelayMs: finite.min(0).max(100),
    reverbDamping: finite.min(1500).max(14000),
    reverbWidth: finite.min(0).max(1),
    delaySync: z.enum(["1/4", "1/8", "1/8D", "1/16", "free"]),
    delayReturnDb: finite.min(-30).max(6),
    delayTimeMs: finite.min(40).max(1000),
    delayFeedback: finite.min(0).max(0.85),
    delayHighCut: finite.min(1200).max(12000),
    delayPingPong: z.boolean(),
  })
  .partial());

const masterPatchSchema = nonEmptyPatch(
  z.strictObject({
    volumeDb: finite.min(-60).max(6),
    mono: z.boolean(),
    width: finite.min(0).max(1.6),
    eqLowDb: finite.min(-6).max(6),
    eqMidDb: finite.min(-6).max(6),
    eqHighDb: finite.min(-6).max(6),
    glueEnabled: z.boolean(),
    glueThreshold: finite.min(-30).max(0),
    glueRatio: finite.min(1.5).max(6),
    limiterEnabled: z.boolean(),
    limiterCeilingDb: finite.min(-3).max(0),
    targetLufs: finite.min(-30).max(-4).nullable().describe("Export loudness normalization target; null disables"),
  })
  .partial());

const referenceNoteSchema = z.strictObject({
  startTime: finite.min(0).max(36000).describe("seconds in the reference timeline"),
  endTime: finite.min(0).max(36000),
  midi: finite.min(12).max(120).describe("MIDI note number, fractional allowed"),
  confidence: finite.min(0).max(1).optional(),
});

const referenceNotesFields = {
  notes: z
    .array(referenceNoteSchema)
    .min(1)
    .max(5000)
    .describe("Reference note list, e.g. transcribed from a separated lead/harmony stem"),
  timeOffsetSec: finite
    .min(-3600)
    .max(3600)
    .optional()
    .describe("Added to every reference time after scaling (default 0)"),
  timeScale: z
    .union([finite.min(0.01).max(100), z.literal("proportional")])
    .optional()
    .describe(
      'Multiplier for reference times (default 1 = same timeline as the clip). Pass "proportional" only when the reference span should be stretched onto the clip duration',
    ),
  snapToScale: z
    .boolean()
    .optional()
    .describe("Snap adopted targets to the track key/scale (default false; reference pitch class is kept, folded to the nearest octave)"),
  minConfidence: finite
    .min(0)
    .max(1)
    .optional()
    .describe("Drop reference notes below this confidence (default 0)"),
};

export const TOOL_SCHEMAS = {
  get_project_overview: z.strictObject({}),
  get_track: z.strictObject({ trackId: id }),
  analyze_audio: z.strictObject({
    trackId: id.optional().describe("Defaults to the selected track"),
    clipId: id.optional().describe("Defaults to the selected/first clip of the track"),
    source: z.enum(["raw", "processed"]).optional().describe("Default raw"),
  }),
  list_notes: z.strictObject({
    trackId: id,
    clipId: id.optional(),
    startTime: finite.min(0).optional(),
    endTime: finite.min(0).optional(),
    limit: z.number().int().min(1).max(1000).optional().describe("Default 200"),
    offset: z.number().int().min(0).optional(),
  }),
  edit_notes: z
    .strictObject({
      trackId: id,
      clipId: id.optional(),
      blobIds: z.array(id).min(1).max(5000).optional(),
      range: z
        .strictObject({ startTime: finite.min(0), endTime: finite.min(0) })
        .optional()
        .describe("Select notes overlapping this clip-time range"),
      setTargetMidi: finite.min(12).max(120).optional(),
      transposeSemitones: finite.min(-24).max(24).optional(),
      transposeCents: finite.min(-2400).max(2400).optional(),
      snapToScale: z.boolean().optional(),
      correctionOverride: finite.min(0).max(1).nullable().optional(),
      vibratoScaleOverride: finite.min(0).max(2).nullable().optional(),
      formantOverride: finite.min(-12).max(12).nullable().optional(),
      gainDb: finite.min(-24).max(12).optional().describe("Set per-note gain"),
      gainDbDelta: finite.min(-24).max(24).optional(),
      timingShiftSec: finite.min(-0.5).max(0.5).optional().describe("Note timing shift in seconds"),
      timingStretch: finite.min(0.5).max(2).optional().describe("Note duration multiplier"),
      sibilantGainDb: finite.min(-40).max(12).optional().describe("Gain for sibilant/consonant material near the note"),
      reset: z
        .boolean()
        .optional()
        .describe("Reset targets to the detected pitch and clear overrides (applied first)"),
      splitAtTime: finite
        .min(0)
        .optional()
        .describe("Split one selected note at this clip time; exclusive with other edits"),
    })
    .refine(
      (v) =>
        v.setTargetMidi !== undefined ||
        v.transposeSemitones !== undefined ||
        v.transposeCents !== undefined ||
        v.snapToScale !== undefined ||
        v.correctionOverride !== undefined ||
        v.vibratoScaleOverride !== undefined ||
        v.formantOverride !== undefined ||
        v.gainDb !== undefined ||
        v.gainDbDelta !== undefined ||
        v.timingShiftSec !== undefined ||
        v.timingStretch !== undefined ||
        v.sibilantGainDb !== undefined ||
        v.reset === true ||
        v.splitAtTime !== undefined,
      { message: "edit_notes needs at least one edit operation" },
    )
    .refine((v) => !(v.blobIds && v.range), {
      message: "Pass either blobIds or range, not both",
    })
    .refine(
      (v) =>
        v.splitAtTime === undefined ||
        (v.setTargetMidi === undefined &&
          v.transposeSemitones === undefined &&
          v.transposeCents === undefined &&
          v.snapToScale === undefined &&
          v.correctionOverride === undefined &&
          v.vibratoScaleOverride === undefined &&
          v.formantOverride === undefined &&
          v.gainDb === undefined &&
          v.gainDbDelta === undefined &&
          v.timingShiftSec === undefined &&
          v.timingStretch === undefined &&
          v.sibilantGainDb === undefined &&
          v.reset !== true),
      { message: "splitAtTime is exclusive with other edits; split first, then edit" },
    ),
  set_pitch_settings: z.strictObject({
    trackId: id,
    patch: pitchPatchSchema,
    snapNotesToScale: z
      .boolean()
      .optional()
      .describe("Also re-snap every note target to the (new) key/scale"),
  }),
  set_track_mixer: z.strictObject({
    trackId: id,
    patch: nonEmptyPatch(
      z.strictObject({
        name: z.string().min(1).max(120),
        role: trackRoleSchema,
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
        trimDb: finite.min(-18).max(18),
        phaseInvert: z.boolean(),
        volumeDb: finite.min(-60).max(6),
        pan: finite.min(-1).max(1),
        mute: z.boolean(),
        solo: z.boolean(),
        armed: z.boolean(),
        sendReverb: finite.min(0).max(1),
        sendDelay: finite.min(0).max(1),
      }).partial(),
    ),
  }),
  set_track_fx: z
    .strictObject({
      trackId: id,
      order: z
        .array(z.enum(["eq", "comp", "sat", "mod"]))
        .length(4)
        .optional()
        .describe("Full module order; must contain eq/comp/sat/mod exactly once"),
      eq: eqPatchSchema.optional(),
      comp: compPatchSchema.optional(),
      sat: satPatchSchema.optional(),
      mod: modPatchSchema.optional(),
    })
    .refine((v) => v.order || v.eq || v.comp || v.sat || v.mod, {
      message: "set_track_fx needs order and/or a module patch",
    })
    .refine((v) => !v.order || new Set(v.order).size === 4, {
      message: "order must contain eq/comp/sat/mod exactly once",
    }),
  set_space_and_master: z
    .strictObject({
      space: spacePatchSchema.optional(),
      master: masterPatchSchema.optional(),
    })
    .refine((v) => v.space || v.master, {
      message: "Pass space and/or master patch",
    }),
  set_project: z.strictObject({
    patch: nonEmptyPatch(
      z.strictObject({
        name: z.string().min(1).max(200),
        bpm: finite.min(40).max(240),
        timeSig: z.number().int().min(2).max(12),
        loop: nonEmptyPatch(
          z.strictObject({
            enabled: z.boolean(),
            startTime: finite.min(0),
            endTime: finite.min(0),
          }).partial(),
        ),
      }).partial(),
    ),
  }),
  list_presets: z.strictObject({
    kind: z.enum(["pitch", "channel", "all"]).optional().describe("Default all"),
  }),
  apply_preset: z.strictObject({
    trackId: id,
    kind: z.enum(["pitch", "channel"]),
    presetId: id.describe("Preset id from list_presets"),
  }),
  create_harmony_track: z.strictObject({
    sourceTrackId: id,
    semitones: finite.min(-24).max(24).optional().describe("Default +4, snapped to scale"),
    name: z.string().min(1).max(120).optional(),
  }),
  add_track: z.strictObject({
    role: trackRoleSchema.optional().describe("Default vocal"),
    name: z.string().min(1).max(120).optional(),
  }),
  auto_mix: z.strictObject({}),
  detect_key: z.strictObject({
    trackId: id,
    clipId: id.optional(),
    apply: z
      .boolean()
      .optional()
      .describe("Write the detected key/scale to the track (default false = report only)"),
    snapNotes: z
      .boolean()
      .optional()
      .describe("When applying, also snap note targets to the detected scale (default true)"),
  }),
  analyze_tempo: z.strictObject({ trackId: id, clipId: id.optional() }),
  stretch_clip_to_tempo: z.strictObject({
    trackId: id,
    clipId: id.optional(),
    targetBpm: finite.min(40).max(240).optional().describe("Default: project BPM"),
    force: z
      .boolean()
      .optional()
      .describe("Stretch even when tempo-detection confidence is low"),
  }),
  apply_reference_notes: z.strictObject({
    trackId: id,
    clipId: id.optional(),
    role: z
      .enum(["lead", "harmony"])
      .optional()
      .describe("What the reference represents (default lead); recorded in the result/log"),
    dryRun: z
      .boolean()
      .optional()
      .describe("Report matching statistics without changing the project"),
    ...referenceNotesFields,
  }),
  create_harmony_from_reference: z.strictObject({
    sourceTrackId: id.describe("Track whose clip audio is pitch-shifted into the harmony"),
    clipId: id.optional(),
    name: z.string().min(1).max(120).optional(),
    dryRun: z.boolean().optional(),
    ...referenceNotesFields,
  }),
  select_and_view: z
    .strictObject({
      trackId: id.optional(),
      clipId: id.optional(),
      tab: z.enum(["pitch", "effects", "timeline"]).optional(),
      fxModule: z.enum(["eq", "comp", "sat", "mod", "space", "master"]).optional(),
    })
    .refine((v) => v.trackId || v.clipId || v.tab || v.fxModule, {
      message: "Pass at least one of trackId/clipId/tab/fxModule",
    }),
  transport: z
    .strictObject({
      action: z.enum(["play", "pause", "stop", "seek"]),
      timeSec: finite.min(0).optional().describe("Seek target, or start position for play"),
    })
    .refine((v) => v.action !== "seek" || v.timeSec !== undefined, {
      message: "seek needs timeSec",
    }),
  undo: z.strictObject({}),
  redo: z.strictObject({}),
  align_to_guide: z.strictObject({
    trackId: id,
    clipId: id.optional(),
    guideTrackId: id.describe("Track whose note onsets are the timing guide"),
    strength: finite.min(0).max(1).optional().describe("Default 1"),
    alignEnds: z.boolean().optional().describe("Also stretch note durations toward guide ends"),
  }),
  set_cleanup: z.strictObject({
    trackId: id,
    patch: nonEmptyPatch(
      z.strictObject({
        enabled: z.boolean(),
        gateThresholdDb: finite.min(-80).max(-20),
        breathReduction: finite.min(0).max(1),
        noiseReduction: finite.min(0).max(1),
        silenceGate: z.boolean(),
      }).partial(),
    ),
  }),
  set_automation: z
    .strictObject({
      trackId: id,
      param: z.enum(["volumeDb", "pan", "sendReverb", "sendDelay"]),
      points: z
        .array(z.strictObject({ time: finite.min(0), value: finite }))
        .max(500)
        .optional()
        .describe("Replace the whole lane with these points"),
      addPoint: z.strictObject({ time: finite.min(0), value: finite }).optional(),
      clear: z.boolean().optional(),
    })
    .refine((v) => v.points !== undefined || v.addPoint !== undefined || v.clear === true, {
      message: "Pass points, addPoint, or clear=true",
    }),
  create_harmony_voices: z.strictObject({
    sourceTrackId: id,
    preset: z
      .enum(["upper", "lower", "sandwich", "full", "octave", "chorus2", "chorus4", "chorus6", "chorus8"])
      .describe("Voice set; chorusN multiplies near-unison voices"),
    chord: z
      .string()
      .min(1)
      .max(12)
      .optional()
      .describe('Chord name like "C", "Am", "F#m7" — harmony targets snap to chord tones'),
  }),
  split_clip: z.strictObject({
    trackId: id,
    clipId: id,
    timeSec: finite.min(0).describe("Timeline position to split at"),
  }),
  set_clip_fades: z.strictObject({
    trackId: id,
    clipId: id,
    fadeInSec: finite.min(0).max(10).optional(),
    fadeOutSec: finite.min(0).max(10).optional(),
    crossfadeNextSec: finite.min(0).max(2).optional().describe("Crossfade into the next clip"),
  }),
  select_take: z.strictObject({
    trackId: id,
    clipId: id.describe("Take clip to make active; other takes in its group are muted"),
  }),
  measure_loudness: z.strictObject({
    trackId: id.optional().describe("Measure one track solo; default whole mix"),
  }),
  apply_mastering: z.strictObject({
    profile: z
      .enum(["streaming", "loud", "natural"])
      .optional()
      .describe("Target profile (default loud = -8.5 LUFS)"),
    strength: finite.min(0).max(1).optional(),
  }),
  export_midi_notes: z.strictObject({
    trackId: id,
  }),
  delete_track: z.strictObject({
    trackId: id,
    confirm: z.literal(true).describe("Must be true; deletion is undoable in the UI"),
  }),
  delete_clip: z.strictObject({
    trackId: id,
    clipId: id,
    confirm: z.literal(true),
  }),
} as const;

export type ToolName = keyof typeof TOOL_SCHEMAS | "apply_batch";
export type ToolArgs<T extends keyof typeof TOOL_SCHEMAS> = z.infer<
  (typeof TOOL_SCHEMAS)[T]
>;

/** Tools allowed inside apply_batch: project mutations only, one undo step. */
export const BATCHABLE_TOOLS = [
  "edit_notes",
  "set_pitch_settings",
  "set_track_mixer",
  "set_track_fx",
  "set_space_and_master",
  "set_project",
  "apply_preset",
  "create_harmony_track",
  "create_harmony_from_reference",
  "add_track",
  "auto_mix",
  "detect_key",
  "stretch_clip_to_tempo",
  "apply_reference_notes",
  "align_to_guide",
  "set_cleanup",
  "set_automation",
  "create_harmony_voices",
  "split_clip",
  "set_clip_fades",
  "select_take",
  "delete_track",
  "delete_clip",
] as const;
export type BatchableTool = (typeof BATCHABLE_TOOLS)[number];

function batchOp<T extends BatchableTool>(tool: T) {
  return z.strictObject({ tool: z.literal(tool), args: TOOL_SCHEMAS[tool] });
}

const batchOperationSchema = z.discriminatedUnion("tool", [
  batchOp("edit_notes"),
  batchOp("set_pitch_settings"),
  batchOp("set_track_mixer"),
  batchOp("set_track_fx"),
  batchOp("set_space_and_master"),
  batchOp("set_project"),
  batchOp("apply_preset"),
  batchOp("create_harmony_track"),
  batchOp("create_harmony_from_reference"),
  batchOp("add_track"),
  batchOp("auto_mix"),
  batchOp("detect_key"),
  batchOp("stretch_clip_to_tempo"),
  batchOp("apply_reference_notes"),
  batchOp("align_to_guide"),
  batchOp("set_cleanup"),
  batchOp("set_automation"),
  batchOp("create_harmony_voices"),
  batchOp("split_clip"),
  batchOp("set_clip_fades"),
  batchOp("select_take"),
  batchOp("delete_track"),
  batchOp("delete_clip"),
]);

export const applyBatchSchema = z.strictObject({
  operations: z
    .array(batchOperationSchema)
    .min(1)
    .max(50)
    .describe(
      "Mutations applied in order to a draft; if any fails, nothing is applied. The whole batch is one undo step.",
    ),
});
export type ApplyBatchArgs = z.infer<typeof applyBatchSchema>;

export interface ToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface ToolDef {
  name: ToolName;
  title: string;
  description: string;
  annotations: ToolAnnotations;
}

const read = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const write = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const writeIdempotent = { ...write, idempotentHint: true };
const destructive = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };

export const TOOL_DEFS: ToolDef[] = [
  {
    name: "get_project_overview",
    title: "Project overview",
    description:
      "Read the open HanautAI project: name, BPM, loop, every track/clip (ids, role, mixer summary, pitch key/scale, note counts), current selection and transport state. Call this first to learn track/clip ids. Audio PCM is never returned.",
    annotations: read,
  },
  {
    name: "get_track",
    title: "Track details",
    description:
      "Read one track in full: mixer, pitch-correction settings, FX chain (EQ/comp/saturation/modulation + order) and clip metadata. Use before editing so patches are informed.",
    annotations: read,
  },
  {
    name: "analyze_audio",
    title: "Analyze audio",
    description:
      "Analyze a clip inside the browser and return statistics only: peak/RMS/crest dB, silence and clipping ratios, band-energy distribution, pitch deviation from note targets (mean/max cents, % within 25 cents, worst notes), detected key and tempo. Use to decide corrections and mix moves without hearing the audio.",
    annotations: read,
  },
  {
    name: "list_notes",
    title: "List pitch notes",
    description:
      "List detected pitch notes (blobs) of a clip with id, start/end seconds, rawMidi (detected), targetMidi (correction goal), cents deviation and per-note overrides. Supports time range, limit and offset. Note ids feed edit_notes.",
    annotations: read,
  },
  {
    name: "edit_notes",
    title: "Edit pitch notes",
    description:
      "Bulk-edit pitch notes selected by blobIds, by time range, or all notes of a clip. Operations apply in order: reset, setTargetMidi, transposeSemitones/Cents, snapToScale, then correction/vibrato/formant overrides and gain. splitAtTime splits a single selected note instead. Pitch reprocessing (PSOLA) runs automatically; the edit is one undo step and visible immediately in the UI.",
    annotations: write,
  },
  {
    name: "set_pitch_settings",
    title: "Pitch correction settings",
    description:
      "Patch a track's pitch-correction settings (keyRoot 0=C..11=B, scale, correction 0..1, retuneSpeedMs, vibratoCut, formantShift semitones, enabled/bypass). Optionally re-snap all note targets to the new scale. Reprocesses audio.",
    annotations: writeIdempotent,
  },
  {
    name: "set_track_mixer",
    title: "Track mixer",
    description:
      "Patch track mixer fields: name, role, color, trimDb, phaseInvert, volumeDb (-60..6), pan (-1..1), mute, solo, armed, sendReverb, sendDelay (0..1).",
    annotations: writeIdempotent,
  },
  {
    name: "set_track_fx",
    title: "Track FX chain",
    description:
      "Patch a track's insert FX: module order (eq/comp/sat/mod) and partial EQ (4-band + HPF), compressor/de-esser/gate, saturation and modulation/doubler settings. Only passed fields change.",
    annotations: writeIdempotent,
  },
  {
    name: "set_space_and_master",
    title: "Space bus and master",
    description:
      "Patch the shared space bus (reverb type/decay/return, tempo-synced delay) and/or the master bus (volume, width, 3-band EQ, glue compressor, limiter ceiling).",
    annotations: writeIdempotent,
  },
  {
    name: "set_project",
    title: "Project settings",
    description: "Patch project name, bpm (40..240), timeSig (beats per bar) and loop region.",
    annotations: writeIdempotent,
  },
  {
    name: "list_presets",
    title: "List presets",
    description:
      "List built-in pitch-correction presets and channel FX presets with ids, labels and their settings, for use with apply_preset.",
    annotations: read,
  },
  {
    name: "apply_preset",
    title: "Apply preset",
    description:
      "Apply a pitch preset (correction character) or channel FX preset (EQ/comp/sat/mod + sends) to a track by presetId from list_presets.",
    annotations: writeIdempotent,
  },
  {
    name: "create_harmony_track",
    title: "Create harmony track",
    description:
      "Duplicate a vocal track into a new harmony track shifted by semitones (default +4) with targets snapped to the track scale and PSOLA reprocessed. Returns the new track id.",
    annotations: write,
  },
  {
    name: "add_track",
    title: "Add track",
    description: "Add an empty track (role vocal/harmony/instrument/bass/drums). Returns its id.",
    annotations: write,
  },
  {
    name: "auto_mix",
    title: "Auto mix",
    description:
      "Run HanautAI's built-in auto mix: gain-stages tracks to a common reference, applies role-based balance/EQ/comp/sends, detects vocal keys and snaps notes. One undo step; a good starting point before fine-tuning.",
    annotations: write,
  },
  {
    name: "detect_key",
    title: "Detect key",
    description:
      "Detect key root and major/minor scale from a clip's pitch notes with confidence. Report-only by default; pass apply=true to write it to the track (and optionally snap note targets).",
    annotations: write,
  },
  {
    name: "analyze_tempo",
    title: "Analyze tempo",
    description:
      "Estimate a clip's tempo (BPM + confidence) from onset periodicity and compare it with the project BPM.",
    annotations: read,
  },
  {
    name: "stretch_clip_to_tempo",
    title: "Stretch clip to tempo",
    description:
      "Time-stretch a clip so its detected tempo matches targetBpm (default project BPM), preserving pitch and remapping note targets. Refuses low-confidence detections unless force=true.",
    annotations: write,
  },
  {
    name: "apply_reference_notes",
    title: "Apply reference notes",
    description:
      "Align an external reference note list [{startTime,endTime,midi,confidence?}] — e.g. transcribed from a lead/harmony stem separated from the original song with Demucs/UVR — onto a clip's notes and set their targetMidi by maximum time overlap. Reference times use the clip timeline by default (timeScale=1); pass a numeric timeScale or 'proportional' explicitly to stretch, then timeOffsetSec shifts. Adopted pitch classes are folded to the octave nearest each note (harmony role: one global octave offset for the whole line). dryRun=true reports matched/unmatched counts and mean/max cents deviation before vs after without changing anything. Applying is one undo step and reprocesses pitch.",
    annotations: write,
  },
  {
    name: "create_harmony_from_reference",
    title: "Create harmony from reference notes",
    description:
      "Create a new harmony track from a source vocal clip whose note targets follow an external harmony reference note list (e.g. the separated harmony stem of the original song), instead of a fixed interval shift. Same alignment/statistics as apply_reference_notes (one global octave offset from the lead line; notes with no reference overlap are muted); dryRun reports without creating. Returns the new track id when applied.",
    annotations: write,
  },
  {
    name: "select_and_view",
    title: "Select and view",
    description:
      "Move the human's view: select a track/clip and switch tab (pitch/effects/timeline) or FX module, so the user can see what you are about to edit or just edited.",
    annotations: writeIdempotent,
  },
  {
    name: "transport",
    title: "Transport",
    description:
      "Control playback: play (optionally from timeSec), pause, stop (back to loop start), seek. Play can fail if the browser blocks audio before user interaction; that is returned as an error.",
    annotations: write,
  },
  {
    name: "undo",
    title: "Undo",
    description: "Undo the last project edit (agent or human). Reports whether anything was undone.",
    annotations: write,
  },
  {
    name: "redo",
    title: "Redo",
    description: "Redo the last undone project edit. Reports whether anything was redone.",
    annotations: write,
  },
  {
    name: "apply_batch",
    title: "Apply batch of edits",
    description:
      "Apply up to 50 project mutations (edit_notes, set_*, apply_preset, harmony/add/delete, auto_mix, detect_key, stretch, reference notes) atomically: all are validated against a draft first, and if any operation fails nothing is applied. The whole batch is a single undo step. Prefer this for multi-step corrections.",
    annotations: write,
  },
  {
    name: "align_to_guide",
    title: "Align timing to guide track",
    description:
      "VocAlign-style timing alignment: shift each note onset of a clip toward the nearest note onset of a guide track (strength 0..1, optional end alignment stretching durations). Reports matched count and mean/max shift. One undo step, reprocesses audio.",
    annotations: write,
  },
  {
    name: "set_cleanup",
    title: "Vocal cleanup settings",
    description:
      "Patch per-track cleanup: expander/gate threshold, breath reduction, stationary noise reduction, silence gate. Applied offline in the processing chain; reprocesses audio.",
    annotations: writeIdempotent,
  },
  {
    name: "set_automation",
    title: "Track automation",
    description:
      "Set volumeDb/pan/sendReverb/sendDelay automation lanes: replace a lane with points [{time,value}], add one point, or clear. Reflected in playback and export.",
    annotations: writeIdempotent,
  },
  {
    name: "create_harmony_voices",
    title: "Create harmony voices",
    description:
      "Generate multiple harmony tracks at once: upper/lower/sandwich/full/octave voice sets or chorus2/4/6/8 near-unison multiplication with detune/delay/formant humanization. Optional chord name (e.g. Am, F#m7) snaps targets to chord tones instead of the scale. Returns new track ids.",
    annotations: write,
  },
  {
    name: "split_clip",
    title: "Split clip",
    description: "Split a clip at a timeline position with short edge fades. One undo step.",
    annotations: write,
  },
  {
    name: "set_clip_fades",
    title: "Clip fades / crossfade",
    description: "Set clip fade-in/out seconds and/or crossfade into the next clip on the track.",
    annotations: writeIdempotent,
  },
  {
    name: "select_take",
    title: "Select comping take",
    description:
      "Comping: make one take clip active and mute the other takes in its take group (loop/punch recording creates these groups).",
    annotations: writeIdempotent,
  },
  {
    name: "measure_loudness",
    title: "Measure loudness",
    description:
      "Render the mix (or one track solo) offline and report integrated LUFS (BS.1770 gated), true-peak dB and sample-peak dB. Read-only.",
    annotations: read,
  },
  {
    name: "apply_mastering",
    title: "AI mastering profile",
    description:
      "Analyze the rendered mix and apply master EQ/glue/volume toward a target profile: streaming (-14 LUFS), loud (-8.5 LUFS, default), natural (-16 LUFS). Sets the export loudness target too. One undo step.",
    annotations: write,
  },
  {
    name: "export_midi_notes",
    title: "Export notes as MIDI data",
    description:
      "Return the track's notes as MIDI note data [{startSec,endSec,midi,velocity}] (audio-to-MIDI). The human can also download a .mid file from the UI menu.",
    annotations: read,
  },
  {
    name: "delete_track",
    title: "Delete track",
    description:
      "Delete a track and its clips. Requires confirm=true. Undoable in the UI, but treat as destructive.",
    annotations: destructive,
  },
  {
    name: "delete_clip",
    title: "Delete clip",
    description: "Delete one clip from a track. Requires confirm=true. Undoable in the UI.",
    annotations: destructive,
  },
];

export const TOOL_NAMES = TOOL_DEFS.map((d) => d.name);

export function isToolName(name: string): name is ToolName {
  return (TOOL_NAMES as string[]).includes(name);
}

/** Validate raw args for a tool; throws a readable Error on failure. */
export function parseToolArgs(name: ToolName, raw: unknown): Record<string, unknown> {
  const schema = name === "apply_batch" ? applyBatchSchema : TOOL_SCHEMAS[name];
  const parsed = schema.safeParse(raw ?? {});
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("; ");
    throw new Error(`Invalid arguments for ${name}: ${issues}`);
  }
  return parsed.data as Record<string, unknown>;
}
