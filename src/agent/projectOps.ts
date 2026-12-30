import { buildAutoMixProject } from "../audio/autoMix";
import {
  CHANNEL_FX_PRESETS,
  PITCH_PRESETS,
  defaultPitchSettings,
  defaultTrackFx,
} from "../audio/presets";
import { alignBlobsToReference } from "../audio/referencePitch";
import { isHealthyAudio } from "../dsp/audioGuard";
import {
  NOTE_NAMES,
  detectKeyAndScale,
  midiToName,
  snapMidiToScale,
} from "../dsp/musicTheory";
import {
  analyzePitch,
  computeMinMaxPeaks,
  splitPitchBlob,
} from "../dsp/pitchAnalysis";
import { synthesizePsola } from "../dsp/psola";
import { detectTempo } from "../dsp/tempo";
import { timeStretchChannels } from "../dsp/timeStretch";
import { alignBlobsToGuide } from "../dsp/timing";
import { defaultCleanup } from "../dsp/cleanup";
import { AUTOMATION_RANGES, sortPoints, upsertAutomationPoint } from "../dsp/automation";
import { chorusVoices, harmonyTargetMidi, parseChord, HARMONY_PRESETS } from "../dsp/harmony";
import { blobsToMidiNotes } from "../dsp/midiExport";
import type {
  AudioClip,
  PitchBlob,
  StudioProject,
  TopViewTab,
  Track,
} from "../types/studio";
import { analyzeClipAudio } from "./analysis";
import { alignBlobsToReferenceNotes } from "./referenceNotes";
import type { BatchableTool, ToolArgs } from "./toolSchemas";

/**
 * Pure project transformations behind the MCP tools. Every mutation takes a
 * project snapshot and returns a new project plus a JSON-able result, so
 * apply_batch can chain operations on a draft and commit exactly once
 * (one undo step, nothing applied on failure). The browser executor commits
 * through the studio store, which re-runs PSOLA for `reprocessTrackIds`.
 */

export class AgentToolError extends Error {}

export interface OpContext {
  selectedTrackId: string | null;
  selectedClipId: string | null;
}

export interface OpOutcome {
  project: StudioProject;
  result: Record<string, unknown>;
  reprocessTrackIds: string[];
  selection?: { trackId?: string; clipId?: string | null; tab?: TopViewTab };
  /** False for report-only outcomes (dryRun, detect_key without apply). */
  changed: boolean;
}

const clamp = (v: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, v));
const round = (v: number, d = 3) => Math.round(v * 10 ** d) / 10 ** d;

let uidCounter = 1;
export function agentNextId(prefix: string): string {
  return `${prefix}_agent_${Date.now().toString(36)}_${uidCounter++}`;
}

export function findTrack(project: StudioProject, trackId: string): Track {
  const track = project.tracks.find((t) => t.id === trackId);
  if (!track) {
    throw new AgentToolError(
      `Unknown trackId "${trackId}". Known tracks: ${project.tracks
        .map((t) => `${t.id} (${t.name})`)
        .join(", ")}`,
    );
  }
  return track;
}

export function resolveClip(
  track: Track,
  clipId: string | undefined,
  ctx: OpContext,
): AudioClip {
  if (clipId) {
    const clip = track.clips.find((c) => c.id === clipId);
    if (!clip) {
      throw new AgentToolError(
        `Unknown clipId "${clipId}" on track "${track.id}". Known clips: ${
          track.clips.map((c) => c.id).join(", ") || "(none)"
        }`,
      );
    }
    return clip;
  }
  const selected = track.clips.find((c) => c.id === ctx.selectedClipId);
  const clip = selected ?? track.clips[0];
  if (!clip) {
    throw new AgentToolError(
      `Track "${track.id}" (${track.name}) has no clips yet. Ask the user to record or import audio first.`,
    );
  }
  return clip;
}

function replaceTrack(
  project: StudioProject,
  next: Track,
): StudioProject {
  return {
    ...project,
    tracks: project.tracks.map((t) => (t.id === next.id ? next : t)),
  };
}

function clipSummary(clip: AudioClip): Record<string, unknown> {
  return {
    id: clip.id,
    name: clip.name,
    startTime: round(clip.startTime),
    duration: round(clip.duration),
    totalDuration: round(clip.totalDuration),
    gainDb: clip.gainDb,
    fadeIn: clip.fadeIn,
    fadeOut: clip.fadeOut,
    sampleRate: clip.sampleRate,
    channels: clip.rawChannels.length,
    hasPitchAnalysis: clip.analysis !== null,
    noteCount: clip.blobs.length,
  };
}

export function trackSummary(track: Track): Record<string, unknown> {
  return {
    id: track.id,
    name: track.name,
    role: track.role,
    color: track.color,
    volumeDb: track.volumeDb,
    pan: track.pan,
    mute: track.mute,
    solo: track.solo,
    pitchEnabled: track.pitch.enabled && !track.pitch.bypass,
    keyRoot: track.pitch.keyRoot,
    keyName: NOTE_NAMES[track.pitch.keyRoot],
    scale: track.pitch.scale,
    clips: track.clips.map(clipSummary),
  };
}

export function projectOverview(
  project: StudioProject,
  extra: {
    selectedTrackId: string | null;
    selectedClipId: string | null;
    topTab: TopViewTab;
    isPlaying: boolean;
    isRecording: boolean;
    playheadTime: number;
    canUndo: boolean;
    canRedo: boolean;
  },
): Record<string, unknown> {
  return {
    name: project.name,
    bpm: project.bpm,
    timeSig: project.timeSig,
    loop: project.loop,
    tracks: project.tracks.map(trackSummary),
    selection: {
      trackId: extra.selectedTrackId,
      clipId: extra.selectedClipId,
      tab: extra.topTab,
    },
    transport: {
      isPlaying: extra.isPlaying,
      isRecording: extra.isRecording,
      playheadTime: round(extra.playheadTime),
    },
    canUndo: extra.canUndo,
    canRedo: extra.canRedo,
    note: "Audio PCM stays in the browser; use analyze_audio/list_notes for statistics and note data.",
  };
}

export function trackDetails(track: Track): Record<string, unknown> {
  return {
    id: track.id,
    name: track.name,
    role: track.role,
    color: track.color,
    mixer: {
      trimDb: track.trimDb,
      phaseInvert: track.phaseInvert,
      volumeDb: track.volumeDb,
      pan: track.pan,
      mute: track.mute,
      solo: track.solo,
      armed: track.armed,
      sendReverb: track.sendReverb,
      sendDelay: track.sendDelay,
    },
    pitch: { ...track.pitch, keyName: NOTE_NAMES[track.pitch.keyRoot] },
    fx: track.fx,
    clips: track.clips.map(clipSummary),
  };
}

export function listNotes(
  project: StudioProject,
  args: ToolArgs<"list_notes">,
  ctx: OpContext,
): Record<string, unknown> {
  const track = findTrack(project, args.trackId);
  const clip = resolveClip(track, args.clipId, ctx);
  const start = args.startTime ?? 0;
  const end = args.endTime ?? Number.POSITIVE_INFINITY;
  if (end <= start) throw new AgentToolError("endTime must be greater than startTime");
  const inRange = clip.blobs.filter(
    (b) => b.endTime > start && b.startTime < end,
  );
  const limit = args.limit ?? 200;
  const offset = args.offset ?? 0;
  const page = inRange.slice(offset, offset + limit);
  return {
    trackId: track.id,
    clipId: clip.id,
    totalNotes: inRange.length,
    offset,
    returned: page.length,
    truncated: offset + page.length < inRange.length,
    notes: page.map((b) => ({
      id: b.id,
      startTime: round(b.startTime),
      endTime: round(b.endTime),
      duration: round(b.endTime - b.startTime),
      rawMidi: round(b.rawMidi, 2),
      rawNote: midiToName(b.rawMidi),
      targetMidi: b.targetMidi,
      targetNote: midiToName(b.targetMidi),
      centsFromTarget: Math.round((b.rawMidi - b.targetMidi) * 100),
      centsFromNearestSemitone: Math.round(
        (b.rawMidi - Math.round(b.rawMidi)) * 100,
      ),
      correctionOverride: b.correctionOverride,
      vibratoScaleOverride: b.vibratoScaleOverride,
      formantOverride: b.formantOverride,
      gainDb: b.gainDb,
    })),
  };
}

export function listPresets(
  args: ToolArgs<"list_presets">,
): Record<string, unknown> {
  const kind = args.kind ?? "all";
  return {
    ...(kind !== "channel"
      ? {
          pitchPresets: PITCH_PRESETS.map((p) => ({
            id: p.id,
            label: p.label,
            desc: p.desc,
            patch: p.patch,
          })),
        }
      : {}),
    ...(kind !== "pitch"
      ? {
          channelPresets: CHANNEL_FX_PRESETS.map((p) => ({
            id: p.id,
            label: p.label,
            desc: p.desc,
            sendReverb: p.sendReverb,
            sendDelay: p.sendDelay,
            fx: p.fx,
          })),
        }
      : {}),
  };
}

function editNotes(
  project: StudioProject,
  args: ToolArgs<"edit_notes">,
  ctx: OpContext,
): OpOutcome {
  const track = findTrack(project, args.trackId);
  const clip = resolveClip(track, args.clipId, ctx);
  if (!clip.analysis && clip.blobs.length === 0) {
    throw new AgentToolError(
      `Clip "${clip.id}" has no pitch notes (not analyzed or no voiced notes).`,
    );
  }

  let selected: PitchBlob[];
  if (args.blobIds) {
    const byId = new Map(clip.blobs.map((b) => [b.id, b]));
    const unknown = args.blobIds.filter((id) => !byId.has(id));
    if (unknown.length > 0) {
      throw new AgentToolError(
        `Unknown blobIds on clip "${clip.id}": ${unknown.join(", ")}. Use list_notes to get current ids.`,
      );
    }
    selected = args.blobIds.map((id) => byId.get(id)!);
  } else if (args.range) {
    if (args.range.endTime <= args.range.startTime) {
      throw new AgentToolError("range.endTime must be greater than range.startTime");
    }
    selected = clip.blobs.filter(
      (b) => b.endTime > args.range!.startTime && b.startTime < args.range!.endTime,
    );
    if (selected.length === 0) {
      throw new AgentToolError(
        `No notes overlap range ${args.range.startTime}..${args.range.endTime}s on clip "${clip.id}".`,
      );
    }
  } else {
    selected = [...clip.blobs];
  }
  const selectedIds = new Set(selected.map((b) => b.id));

  let nextBlobs: PitchBlob[];
  if (args.splitAtTime !== undefined) {
    if (selected.length !== 1) {
      throw new AgentToolError(
        `splitAtTime needs exactly one selected note, got ${selected.length}. Pass a single blobId.`,
      );
    }
    if (!clip.analysis) {
      throw new AgentToolError("Splitting needs pitch analysis frames on the clip.");
    }
    nextBlobs = splitPitchBlob(
      clip.blobs,
      selected[0].id,
      args.splitAtTime,
      clip.analysis.frames,
    );
    if (nextBlobs.length === clip.blobs.length) {
      throw new AgentToolError(
        `splitAtTime ${args.splitAtTime} is too close to the note edges (${round(selected[0].startTime)}..${round(selected[0].endTime)}s).`,
      );
    }
  } else {
    nextBlobs = clip.blobs.map((b) => {
      if (!selectedIds.has(b.id)) return b;
      let next = { ...b };
      if (args.reset) {
        next = {
          ...next,
          targetMidi: snapMidiToScale(
            b.rawMidi,
            track.pitch.keyRoot,
            track.pitch.scale,
            track.pitch.customNotes,
          ),
          correctionOverride: null,
          vibratoScaleOverride: null,
          formantOverride: null,
          retuneOverride: null,
          timingShiftSec: 0,
          timingStretch: 1,
          sibilantGainDb: 0,
          gainDb: 0,
        };
      }
      if (args.setTargetMidi !== undefined) {
        next.targetMidi = clamp(args.setTargetMidi, 12, 120);
      }
      const transpose =
        (args.transposeSemitones ?? 0) + (args.transposeCents ?? 0) / 100;
      if (transpose !== 0) {
        next.targetMidi = clamp(next.targetMidi + transpose, 12, 120);
      }
      if (args.snapToScale) {
        next.targetMidi = snapMidiToScale(
          next.targetMidi,
          track.pitch.keyRoot,
          track.pitch.scale,
          track.pitch.customNotes,
        );
      }
      if (args.correctionOverride !== undefined) {
        next.correctionOverride =
          args.correctionOverride === null
            ? null
            : clamp(args.correctionOverride, 0, 1);
      }
      if (args.vibratoScaleOverride !== undefined) {
        next.vibratoScaleOverride =
          args.vibratoScaleOverride === null
            ? null
            : clamp(args.vibratoScaleOverride, 0, 2);
      }
      if (args.formantOverride !== undefined) {
        next.formantOverride =
          args.formantOverride === null
            ? null
            : clamp(args.formantOverride, -12, 12);
      }
      if (args.gainDb !== undefined) next.gainDb = clamp(args.gainDb, -24, 12);
      if (args.gainDbDelta !== undefined) {
        next.gainDb = clamp(next.gainDb + args.gainDbDelta, -24, 12);
      }
      if (args.timingShiftSec !== undefined) {
        next.timingShiftSec = clamp(args.timingShiftSec, -0.5, 0.5);
      }
      if (args.timingStretch !== undefined) {
        next.timingStretch = clamp(args.timingStretch, 0.5, 2);
      }
      if (args.sibilantGainDb !== undefined) {
        next.sibilantGainDb = clamp(args.sibilantGainDb, -40, 12);
      }
      return next;
    });
  }

  const nextTrack: Track = {
    ...track,
    clips: track.clips.map((c) =>
      c.id === clip.id ? { ...c, blobs: nextBlobs } : c,
    ),
  };
  return {
    project: replaceTrack(project, nextTrack),
    result: {
      trackId: track.id,
      clipId: clip.id,
      editedNotes: selected.length,
      totalNotes: nextBlobs.length,
      split: args.splitAtTime !== undefined,
    },
    reprocessTrackIds: [track.id],
    selection: { trackId: track.id, clipId: clip.id, tab: "pitch" },
    changed: true,
  };
}

function harmonyTrackFrom(
  project: StudioProject,
  source: Track,
  clips: AudioClip[],
  name: string,
): Track {
  const colors = ["#38bdf8", "#c084fc", "#34d399", "#fbbf24", "#fb7185", "#60a5fa", "#f472b6", "#2dd4bf"];
  return {
    ...source,
    id: agentNextId("track"),
    name,
    role: "harmony",
    color: colors[project.tracks.length % colors.length],
    volumeDb: -5.5,
    pan: source.pan === 0 ? 0.25 : -source.pan,
    armed: false,
    sendReverb: Math.min(1, source.sendReverb + 0.14),
    pitch: {
      ...source.pitch,
      enabled: true,
      bypass: false,
      correction: 0.94,
      retuneSpeedMs: 25,
      vibratoCut: 0.35,
    },
    fx: defaultTrackFx("harmony"),
    clips,
  };
}

function processedClipCopy(
  clip: AudioClip,
  blobs: PitchBlob[],
  pitch: Track["pitch"],
  nameSuffix: string,
): AudioClip {
  const synthesized = clip.analysis
    ? synthesizePsola(clip.rawChannels, clip.analysis, blobs, pitch, [])
    : null;
  return {
    ...clip,
    id: agentNextId("clip"),
    name: `${clip.name} ${nameSuffix}`,
    blobs,
    drawnPitch: [],
    processedChannels: isHealthyAudio(synthesized) ? synthesized : null,
  };
}

/** Structural equality for change detection (typed arrays by value). */
export function projectsEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
    return false;
  }
  if (ArrayBuffer.isView(a) || ArrayBuffer.isView(b)) {
    if (!ArrayBuffer.isView(a) || !ArrayBuffer.isView(b)) return false;
    const av = a as Float32Array;
    const bv = b as Float32Array;
    if (av.length !== bv.length) return false;
    for (let i = 0; i < av.length; i++) if (!Object.is(av[i], bv[i])) return false;
    return true;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((v, i) => projectsEqual(v, b[i]));
  }
  const aKeys = Object.keys(a as Record<string, unknown>);
  const bKeys = Object.keys(b as Record<string, unknown>);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((k) =>
    projectsEqual(
      (a as Record<string, unknown>)[k],
      (b as Record<string, unknown>)[k],
    ),
  );
}

/**
 * Apply one batchable mutation to a draft project. Throws AgentToolError.
 * Outcomes whose project is structurally identical to the input are
 * reported as changed:false so callers do not commit a no-op undo step.
 */
export function applyProjectOp(
  project: StudioProject,
  tool: BatchableTool,
  rawArgs: Record<string, unknown>,
  ctx: OpContext,
): OpOutcome {
  const outcome = applyProjectOpInner(project, tool, rawArgs, ctx);
  const changed = outcome.changed && !projectsEqual(project, outcome.project);
  return {
    ...outcome,
    project: changed ? outcome.project : project,
    reprocessTrackIds: changed ? outcome.reprocessTrackIds : [],
    result: { ...outcome.result, changed },
    changed,
  };
}

function applyProjectOpInner(
  project: StudioProject,
  tool: BatchableTool,
  rawArgs: Record<string, unknown>,
  ctx: OpContext,
): OpOutcome {
  switch (tool) {
    case "edit_notes":
      return editNotes(project, rawArgs as ToolArgs<"edit_notes">, ctx);

    case "set_pitch_settings": {
      const args = rawArgs as ToolArgs<"set_pitch_settings">;
      const track = findTrack(project, args.trackId);
      const pitch = { ...track.pitch, ...args.patch };
      pitch.correction = clamp(pitch.correction, 0, 1);
      pitch.retuneSpeedMs = clamp(pitch.retuneSpeedMs, 0, 250);
      pitch.vibratoCut = clamp(pitch.vibratoCut, -0.5, 1);
      pitch.formantShift = clamp(pitch.formantShift, -12, 12);
      const clips = args.snapNotesToScale
        ? track.clips.map((c) => ({
            ...c,
            blobs: c.blobs.map((b) => ({
              ...b,
              targetMidi: snapMidiToScale(
                b.rawMidi,
                pitch.keyRoot,
                pitch.scale,
                pitch.customNotes,
              ),
            })),
          }))
        : track.clips;
      return {
        project: replaceTrack(project, { ...track, pitch, clips }),
        result: { trackId: track.id, pitch: { ...pitch, keyName: NOTE_NAMES[pitch.keyRoot] } },
        reprocessTrackIds: [track.id],
        changed: true,
      };
    }

    case "set_track_mixer": {
      const args = rawArgs as ToolArgs<"set_track_mixer">;
      const track = findTrack(project, args.trackId);
      const next = { ...track, ...args.patch };
      next.trimDb = clamp(next.trimDb, -18, 18);
      next.volumeDb = clamp(next.volumeDb, -60, 6);
      next.pan = clamp(next.pan, -1, 1);
      next.sendReverb = clamp(next.sendReverb, 0, 1);
      next.sendDelay = clamp(next.sendDelay, 0, 1);
      return {
        project: replaceTrack(project, next),
        result: { track: trackSummary(next) },
        reprocessTrackIds: [],
        changed: true,
      };
    }

    case "set_track_fx": {
      const args = rawArgs as ToolArgs<"set_track_fx">;
      const track = findTrack(project, args.trackId);
      const fx = {
        order: args.order ?? track.fx.order,
        eq: { ...track.fx.eq, ...args.eq },
        comp: { ...track.fx.comp, ...args.comp },
        sat: { ...track.fx.sat, ...args.sat },
        mod: { ...track.fx.mod, ...args.mod },
      };
      return {
        project: replaceTrack(project, { ...track, fx }),
        result: { trackId: track.id, fx },
        reprocessTrackIds: [],
        selection: { trackId: track.id, tab: "effects" },
        changed: true,
      };
    }

    case "set_space_and_master": {
      const args = rawArgs as ToolArgs<"set_space_and_master">;
      const next: StudioProject = {
        ...project,
        spaceBus: { ...project.spaceBus, ...args.space },
        master: { ...project.master, ...args.master },
      };
      return {
        project: next,
        result: { spaceBus: next.spaceBus, master: next.master },
        reprocessTrackIds: [],
        changed: true,
      };
    }

    case "set_project": {
      const args = rawArgs as ToolArgs<"set_project">;
      const loop = { ...project.loop, ...args.patch.loop };
      if (loop.endTime <= loop.startTime) {
        throw new AgentToolError(
          `loop.endTime (${loop.endTime}) must be greater than loop.startTime (${loop.startTime})`,
        );
      }
      const next: StudioProject = {
        ...project,
        ...(args.patch.name !== undefined ? { name: args.patch.name } : {}),
        ...(args.patch.bpm !== undefined
          ? { bpm: clamp(args.patch.bpm, 40, 240) }
          : {}),
        ...(args.patch.timeSig !== undefined
          ? { timeSig: clamp(Math.round(args.patch.timeSig), 2, 12) }
          : {}),
        loop,
      };
      return {
        project: next,
        result: {
          name: next.name,
          bpm: next.bpm,
          timeSig: next.timeSig,
          loop: next.loop,
        },
        reprocessTrackIds: [],
        changed: true,
      };
    }

    case "apply_preset": {
      const args = rawArgs as ToolArgs<"apply_preset">;
      const track = findTrack(project, args.trackId);
      if (args.kind === "pitch") {
        const preset = PITCH_PRESETS.find((p) => p.id === args.presetId);
        if (!preset) {
          throw new AgentToolError(
            `Unknown pitch preset "${args.presetId}". Known: ${PITCH_PRESETS.map((p) => p.id).join(", ")}`,
          );
        }
        const next = { ...track, pitch: { ...track.pitch, ...preset.patch } };
        return {
          project: replaceTrack(project, next),
          result: { trackId: track.id, kind: "pitch", presetId: preset.id, label: preset.label },
          reprocessTrackIds: [track.id],
          changed: true,
        };
      }
      const preset = CHANNEL_FX_PRESETS.find((p) => p.id === args.presetId);
      if (!preset) {
        throw new AgentToolError(
          `Unknown channel preset "${args.presetId}". Known: ${CHANNEL_FX_PRESETS.map((p) => p.id).join(", ")}`,
        );
      }
      const next = {
        ...track,
        fx: structuredClone(preset.fx),
        sendReverb: preset.sendReverb,
        sendDelay: preset.sendDelay,
      };
      return {
        project: replaceTrack(project, next),
        result: { trackId: track.id, kind: "channel", presetId: preset.id, label: preset.label },
        reprocessTrackIds: [],
        selection: { trackId: track.id, tab: "effects" },
        changed: true,
      };
    }

    case "create_harmony_track": {
      const args = rawArgs as ToolArgs<"create_harmony_track">;
      const source = findTrack(project, args.sourceTrackId);
      if (source.clips.length === 0) {
        throw new AgentToolError(`Source track "${source.id}" has no clips to harmonize.`);
      }
      const semitones = args.semitones ?? 4;
      const pitch = {
        ...source.pitch,
        enabled: true,
        bypass: false,
        correction: 0.94,
        retuneSpeedMs: 25,
        vibratoCut: 0.35,
      };
      const clips = source.clips.map((c) =>
        processedClipCopy(
          c,
          c.blobs.map((b) => ({
            ...b,
            id: agentNextId("blob"),
            targetMidi: snapMidiToScale(
              b.targetMidi + semitones,
              pitch.keyRoot,
              pitch.scale,
              pitch.customNotes,
            ),
          })),
          pitch,
          `(${semitones >= 0 ? "+" : ""}${semitones}st)`,
        ),
      );
      const harmony = harmonyTrackFrom(
        project,
        source,
        clips,
        args.name ?? `${source.name} ハモリ(${semitones >= 0 ? "+" : ""}${semitones})`,
      );
      return {
        project: { ...project, tracks: [...project.tracks, harmony] },
        result: { newTrackId: harmony.id, name: harmony.name, semitones },
        reprocessTrackIds: [],
        selection: { trackId: harmony.id, clipId: clips[0]?.id ?? null, tab: "pitch" },
        changed: true,
      };
    }

    case "add_track": {
      const args = rawArgs as ToolArgs<"add_track">;
      const role = args.role ?? "vocal";
      const colors = ["#38bdf8", "#c084fc", "#34d399", "#fbbf24", "#fb7185", "#60a5fa", "#f472b6", "#2dd4bf"];
      const track: Track = {
        id: agentNextId("track"),
        name: args.name ?? `${role} ${project.tracks.length + 1}`,
        role,
        color: colors[project.tracks.length % colors.length],
        trimDb: 0,
        phaseInvert: false,
        volumeDb: 0,
        pan: 0,
        mute: false,
        solo: false,
        armed: false,
        sendReverb: role === "vocal" || role === "harmony" ? 0.25 : 0.08,
        sendDelay: role === "vocal" ? 0.12 : 0,
        pitch: defaultPitchSettings(role),
        fx: defaultTrackFx(role),
        clips: [],
      };
      return {
        project: { ...project, tracks: [...project.tracks, track] },
        result: { newTrackId: track.id, name: track.name, role },
        reprocessTrackIds: [],
        selection: { trackId: track.id, clipId: null },
        changed: true,
      };
    }

    case "auto_mix": {
      const mixed = buildAutoMixProject(project);
      if (!mixed) {
        throw new AgentToolError(
          "Auto mix needs at least one track with audible clips.",
        );
      }
      let next = mixed.project;
      const detectedKeys: Record<string, unknown>[] = [];
      for (const trackId of mixed.analyzedVocalTrackIds) {
        const track = next.tracks.find((t) => t.id === trackId);
        const clip = track?.clips.find((c) => c.analysis);
        if (!track || !clip?.analysis) continue;
        const detected = detectKeyAndScale(clip.analysis.frames, clip.blobs);
        const pitch = {
          ...track.pitch,
          keyRoot: detected.keyRoot,
          scale: detected.scale,
          scaleLock: true,
        };
        const updated: Track = {
          ...track,
          pitch,
          clips: track.clips.map((c) => ({
            ...c,
            blobs: c.blobs.map((b) => ({
              ...b,
              targetMidi: snapMidiToScale(
                b.rawMidi,
                pitch.keyRoot,
                pitch.scale,
                pitch.customNotes,
              ),
            })),
          })),
        };
        next = replaceTrack(next, updated);
        detectedKeys.push({
          trackId,
          keyRoot: detected.keyRoot,
          rootName: NOTE_NAMES[detected.keyRoot],
          scale: detected.scale,
          confidence: round(detected.confidence),
        });
      }
      return {
        project: next,
        result: {
          summary: mixed.summary,
          mixedTrackIds: mixed.mixedTrackIds,
          detectedKeys,
        },
        reprocessTrackIds: mixed.vocalTrackIds,
        changed: true,
      };
    }

    case "detect_key": {
      const args = rawArgs as ToolArgs<"detect_key">;
      const track = findTrack(project, args.trackId);
      const clip = resolveClip(track, args.clipId, ctx);
      if (!clip.analysis || clip.blobs.length === 0) {
        throw new AgentToolError(
          `Clip "${clip.id}" has no pitch notes to detect a key from.`,
        );
      }
      const detected = detectKeyAndScale(clip.analysis.frames, clip.blobs);
      const result = {
        trackId: track.id,
        clipId: clip.id,
        keyRoot: detected.keyRoot,
        rootName: NOTE_NAMES[detected.keyRoot],
        scale: detected.scale,
        confidence: round(detected.confidence),
        applied: args.apply === true,
      };
      if (!args.apply) {
        return { project, result, reprocessTrackIds: [], changed: false };
      }
      const pitch = {
        ...track.pitch,
        keyRoot: detected.keyRoot,
        scale: detected.scale,
        scaleLock: true,
      };
      const clips =
        args.snapNotes === false
          ? track.clips
          : track.clips.map((c) => ({
              ...c,
              blobs: c.blobs.map((b) => ({
                ...b,
                targetMidi: snapMidiToScale(
                  b.rawMidi,
                  pitch.keyRoot,
                  pitch.scale,
                  pitch.customNotes,
                ),
              })),
            }));
      return {
        project: replaceTrack(project, { ...track, pitch, clips }),
        result,
        reprocessTrackIds: [track.id],
        changed: true,
      };
    }

    case "stretch_clip_to_tempo": {
      const args = rawArgs as ToolArgs<"stretch_clip_to_tempo">;
      const track = findTrack(project, args.trackId);
      const clip = resolveClip(track, args.clipId, ctx);
      const targetBpm = args.targetBpm ?? project.bpm;
      const est = detectTempo(clip.rawChannels, clip.sampleRate);
      if (!est) {
        throw new AgentToolError(
          "Could not detect a tempo (clip silent or shorter than ~2s).",
        );
      }
      if (est.confidence < 0.6 && !args.force) {
        throw new AgentToolError(
          `Detected ${est.bpm} BPM with low confidence (${Math.round(est.confidence * 100)}%). Pass force=true to stretch anyway.`,
        );
      }
      const factor = est.bpm / targetBpm;
      if (Math.abs(factor - 1) < 0.01) {
        return {
          project,
          result: {
            trackId: track.id,
            clipId: clip.id,
            detectedBpm: est.bpm,
            confidence: round(est.confidence),
            targetBpm,
            stretched: false,
            reason: "already at target tempo",
          },
          reprocessTrackIds: [],
          changed: false,
        };
      }
      if (factor < 0.5 || factor > 2) {
        throw new AgentToolError(
          `Detected ${est.bpm} BPM vs target ${targetBpm} BPM is more than 2x apart; refusing to stretch.`,
        );
      }
      const stretched = timeStretchChannels(clip.rawChannels, factor);
      const analysis = analyzePitch(
        stretched,
        clip.sampleRate,
        track.pitch.keyRoot,
        track.pitch.scale,
        track.pitch.customNotes,
      );
      const totalDuration = (stretched[0]?.length ?? 0) / clip.sampleRate;
      const aligned = alignBlobsToReference(
        analysis.blobs.map((b) => ({ ...b })),
        clip.blobs,
        clip.totalDuration,
        totalDuration,
        track.pitch,
      );
      const nextClip: AudioClip = {
        ...clip,
        rawChannels: stretched,
        totalDuration,
        duration: clip.duration * factor,
        offset: clip.offset * factor,
        waveformPeaks: computeMinMaxPeaks(stretched, 360),
        analysis,
        blobs: aligned.blobs,
        drawnPitch: clip.drawnPitch.map((pt) => ({ ...pt, time: pt.time * factor })),
        processedChannels: null,
      };
      const nextTrack: Track = {
        ...track,
        clips: track.clips.map((c) => (c.id === clip.id ? nextClip : c)),
      };
      return {
        project: replaceTrack(project, nextTrack),
        result: {
          trackId: track.id,
          clipId: clip.id,
          detectedBpm: est.bpm,
          confidence: round(est.confidence),
          targetBpm,
          stretchFactor: round(factor, 4),
          stretched: true,
          newDurationSec: round(totalDuration),
        },
        reprocessTrackIds: [track.id],
        changed: true,
      };
    }

    case "apply_reference_notes": {
      const args = rawArgs as ToolArgs<"apply_reference_notes">;
      const track = findTrack(project, args.trackId);
      const clip = resolveClip(track, args.clipId, ctx);
      if (clip.blobs.length === 0) {
        throw new AgentToolError(
          `Clip "${clip.id}" has no pitch notes to align reference notes onto.`,
        );
      }
      let aligned;
      try {
        aligned = alignBlobsToReferenceNotes(clip.blobs, args.notes, {
          clipDuration: clip.totalDuration,
          timeOffsetSec: args.timeOffsetSec,
          timeScale: args.timeScale,
          snapToScale: args.snapToScale,
          minConfidence: args.minConfidence,
          pitch: track.pitch,
          octaveMode: args.role === "harmony" ? "globalOffset" : "nearestRaw",
        });
      } catch (err) {
        throw new AgentToolError(err instanceof Error ? err.message : String(err));
      }
      const result = {
        trackId: track.id,
        clipId: clip.id,
        role: args.role ?? "lead",
        dryRun: args.dryRun === true,
        ...aligned.stats,
      };
      if (args.dryRun) {
        return { project, result, reprocessTrackIds: [], changed: false };
      }
      if (aligned.stats.matched === 0) {
        throw new AgentToolError(
          "No reference notes overlapped the clip notes. Check timeScale/timeOffsetSec, or run with dryRun=true to inspect.",
        );
      }
      const nextTrack: Track = {
        ...track,
        pitch: { ...track.pitch, enabled: true, bypass: false },
        clips: track.clips.map((c) =>
          c.id === clip.id ? { ...c, blobs: aligned.blobs } : c,
        ),
      };
      return {
        project: replaceTrack(project, nextTrack),
        result,
        reprocessTrackIds: [track.id],
        selection: { trackId: track.id, clipId: clip.id, tab: "pitch" },
        changed: true,
      };
    }

    case "create_harmony_from_reference": {
      const args = rawArgs as ToolArgs<"create_harmony_from_reference">;
      const source = findTrack(project, args.sourceTrackId);
      const clip = resolveClip(source, args.clipId, ctx);
      if (clip.blobs.length === 0) {
        throw new AgentToolError(
          `Clip "${clip.id}" has no pitch notes to align the harmony reference onto.`,
        );
      }
      let aligned;
      try {
        aligned = alignBlobsToReferenceNotes(clip.blobs, args.notes, {
          clipDuration: clip.totalDuration,
          timeOffsetSec: args.timeOffsetSec,
          timeScale: args.timeScale,
          snapToScale: args.snapToScale,
          minConfidence: args.minConfidence,
          pitch: source.pitch,
          octaveMode: "globalOffset",
          muteUnmatched: true,
        });
      } catch (err) {
        throw new AgentToolError(err instanceof Error ? err.message : String(err));
      }
      const result: Record<string, unknown> = {
        sourceTrackId: source.id,
        clipId: clip.id,
        role: "harmony",
        dryRun: args.dryRun === true,
        ...aligned.stats,
      };
      if (args.dryRun) {
        return { project, result, reprocessTrackIds: [], changed: false };
      }
      if (aligned.stats.matched === 0) {
        throw new AgentToolError(
          "No harmony reference notes overlapped the clip notes. Check timeScale/timeOffsetSec, or run with dryRun=true to inspect.",
        );
      }
      const pitch = {
        ...source.pitch,
        enabled: true,
        bypass: false,
        correction: 0.94,
        retuneSpeedMs: 25,
        vibratoCut: 0.35,
      };
      const harmonyClip = processedClipCopy(
        clip,
        aligned.blobs.map((b) => ({ ...b, id: agentNextId("blob") })),
        pitch,
        "(harmony ref)",
      );
      const harmony = harmonyTrackFrom(
        project,
        source,
        [harmonyClip],
        args.name ?? `${source.name} ハモリ(参照)`,
      );
      result.newTrackId = harmony.id;
      result.name = harmony.name;
      return {
        project: { ...project, tracks: [...project.tracks, harmony] },
        result,
        reprocessTrackIds: [],
        selection: { trackId: harmony.id, clipId: harmonyClip.id, tab: "pitch" },
        changed: true,
      };
    }

    case "align_to_guide": {
      const args = rawArgs as ToolArgs<"align_to_guide">;
      const track = findTrack(project, args.trackId);
      const guide = findTrack(project, args.guideTrackId);
      const clip = resolveClip(track, args.clipId, ctx);
      const guideClip = guide.clips.find((c) => !c.muted) ?? guide.clips[0];
      if (!guideClip || guideClip.blobs.length === 0) {
        throw new AgentToolError(`Guide track "${guide.id}" has no pitch notes.`);
      }
      const guideBlobs = guideClip.blobs.map((b) => ({
        ...b,
        startTime: b.startTime + guideClip.startTime - clip.startTime,
        endTime: b.endTime + guideClip.startTime - clip.startTime,
      }));
      const aligned = alignBlobsToGuide(clip.blobs, guideBlobs, {
        strength: args.strength ?? 1,
        alignEnds: args.alignEnds ?? false,
      });
      const nextTrack: Track = {
        ...track,
        clips: track.clips.map((c) => (c.id === clip.id ? { ...c, blobs: aligned.blobs } : c)),
      };
      return {
        project: replaceTrack(project, nextTrack),
        result: {
          trackId: track.id,
          clipId: clip.id,
          guideTrackId: guide.id,
          matched: aligned.matched,
          meanShiftMs: round(aligned.meanShiftMs, 1),
          maxShiftMs: round(aligned.maxShiftMs, 1),
        },
        reprocessTrackIds: [track.id],
        selection: { trackId: track.id, clipId: clip.id, tab: "pitch" },
        changed: true,
      };
    }

    case "set_cleanup": {
      const args = rawArgs as ToolArgs<"set_cleanup">;
      const track = findTrack(project, args.trackId);
      const cleanup = { ...defaultCleanup(), ...track.cleanup, ...args.patch };
      cleanup.gateThresholdDb = clamp(cleanup.gateThresholdDb, -80, -20);
      cleanup.breathReduction = clamp(cleanup.breathReduction, 0, 1);
      cleanup.noiseReduction = clamp(cleanup.noiseReduction, 0, 1);
      return {
        project: replaceTrack(project, { ...track, cleanup }),
        result: { trackId: track.id, cleanup },
        reprocessTrackIds: [track.id],
        changed: true,
      };
    }

    case "set_automation": {
      const args = rawArgs as ToolArgs<"set_automation">;
      const track = findTrack(project, args.trackId);
      let lane = track.automation?.[args.param] ?? [];
      if (args.clear) lane = [];
      if (args.points) {
        lane = args.points.map((p) => ({
          time: Math.max(0, p.time),
          value: clamp(p.value, AUTOMATION_RANGES[args.param].min, AUTOMATION_RANGES[args.param].max),
        }));
      }
      if (args.addPoint) lane = upsertAutomationPoint(lane, args.addPoint, args.param);
      const next: Track = {
        ...track,
        automation: { ...track.automation, [args.param]: sortPoints(lane) },
      };
      return {
        project: replaceTrack(project, next),
        result: { trackId: track.id, param: args.param, points: next.automation?.[args.param] },
        reprocessTrackIds: [],
        changed: true,
      };
    }

    case "create_harmony_voices": {
      const args = rawArgs as ToolArgs<"create_harmony_voices">;
      const source = findTrack(project, args.sourceTrackId);
      if (source.clips.length === 0) {
        throw new AgentToolError(`Source track "${source.id}" has no clips to harmonize.`);
      }
      const chord = args.chord ? parseChord(args.chord) : null;
      if (args.chord && !chord) {
        throw new AgentToolError(`Cannot parse chord "${args.chord}". Examples: C, Am, F#m7, G7.`);
      }
      const voices = args.preset.startsWith("chorus")
        ? chorusVoices(Number(args.preset.replace("chorus", "")) || 4)
        : HARMONY_PRESETS[args.preset];
      if (!voices) throw new AgentToolError(`Unknown harmony preset "${args.preset}".`);
      const created: Track[] = [];
      let draft = project;
      for (const voice of voices) {
        const pitch = {
          ...source.pitch,
          enabled: true,
          bypass: false,
          correction: 0.94,
          retuneSpeedMs: 25,
          vibratoCut: 0.35,
          formantShift: (source.pitch.formantShift ?? 0) + voice.formantShift,
        };
        const clips = source.clips
          .filter((c) => !c.muted)
          .map((c) => {
            const copy = processedClipCopy(
              c,
              c.blobs.map((b) => ({
                ...b,
                id: agentNextId("blob"),
                targetMidi:
                  harmonyTargetMidi(b.targetMidi, voice.semitones, pitch, chord) +
                  voice.detuneCents / 100,
              })),
              pitch,
              voice.label,
            );
            return { ...copy, startTime: c.startTime + voice.delayMs / 1000, muted: false };
          });
        const harmony = harmonyTrackFrom(
          draft,
          source,
          clips,
          `${source.name} ${voice.label}${args.chord ? ` (${args.chord})` : ""}`,
        );
        harmony.volumeDb = voice.volumeDb;
        harmony.pan = voice.pan;
        harmony.pitch = pitch;
        harmony.automation = undefined;
        created.push(harmony);
        draft = { ...draft, tracks: [...draft.tracks, harmony] };
      }
      return {
        project: draft,
        result: {
          newTrackIds: created.map((t) => t.id),
          names: created.map((t) => t.name),
          preset: args.preset,
          chord: args.chord ?? null,
        },
        reprocessTrackIds: [],
        selection: { trackId: created[0]?.id, clipId: created[0]?.clips[0]?.id ?? null, tab: "pitch" },
        changed: true,
      };
    }

    case "split_clip": {
      const args = rawArgs as ToolArgs<"split_clip">;
      const track = findTrack(project, args.trackId);
      const clip = track.clips.find((c) => c.id === args.clipId);
      if (!clip) throw new AgentToolError(`Unknown clipId "${args.clipId}" on track "${track.id}".`);
      const rel = args.timeSec - clip.startTime;
      if (rel <= 0.05 || rel >= clip.duration - 0.05) {
        throw new AgentToolError(
          `Split time ${args.timeSec}s is outside clip "${clip.id}" (${round(clip.startTime)}..${round(clip.startTime + clip.duration)}s) or too close to an edge.`,
        );
      }
      const fade = Math.min(0.01, rel / 2, (clip.duration - rel) / 2);
      const left: AudioClip = { ...clip, duration: rel, fadeOut: fade };
      const right: AudioClip = {
        ...clip,
        id: agentNextId("clip"),
        name: `${clip.name} (2)`,
        startTime: clip.startTime + rel,
        offset: clip.offset + rel,
        duration: clip.duration - rel,
        fadeIn: fade,
      };
      return {
        project: replaceTrack(project, {
          ...track,
          clips: track.clips.flatMap((c) => (c.id === clip.id ? [left, right] : [c])),
        }),
        result: { trackId: track.id, leftClipId: left.id, rightClipId: right.id, splitTimeSec: args.timeSec },
        reprocessTrackIds: [],
        selection: { trackId: track.id, clipId: right.id, tab: "timeline" },
        changed: true,
      };
    }

    case "set_clip_fades": {
      const args = rawArgs as ToolArgs<"set_clip_fades">;
      const track = findTrack(project, args.trackId);
      const clip = track.clips.find((c) => c.id === args.clipId);
      if (!clip) throw new AgentToolError(`Unknown clipId "${args.clipId}" on track "${track.id}".`);
      const sorted = [...track.clips].sort((a, b) => a.startTime - b.startTime);
      const nextClip = sorted[sorted.findIndex((c) => c.id === clip.id) + 1];
      if (args.crossfadeNextSec !== undefined && !nextClip) {
        throw new AgentToolError("crossfadeNextSec needs a following clip on the track.");
      }
      const clips = track.clips.map((c) => {
        if (c.id === clip.id) {
          return {
            ...c,
            fadeIn: args.fadeInSec !== undefined ? clamp(args.fadeInSec, 0, c.duration / 2) : c.fadeIn,
            fadeOut:
              args.crossfadeNextSec !== undefined
                ? clamp(args.crossfadeNextSec, 0, 2)
                : args.fadeOutSec !== undefined
                  ? clamp(args.fadeOutSec, 0, c.duration / 2)
                  : c.fadeOut,
          };
        }
        if (nextClip && c.id === nextClip.id && args.crossfadeNextSec !== undefined) {
          return { ...c, fadeIn: clamp(args.crossfadeNextSec, 0, 2) };
        }
        return c;
      });
      return {
        project: replaceTrack(project, { ...track, clips }),
        result: { trackId: track.id, clipId: clip.id },
        reprocessTrackIds: [],
        changed: true,
      };
    }

    case "select_take": {
      const args = rawArgs as ToolArgs<"select_take">;
      const track = findTrack(project, args.trackId);
      const clip = track.clips.find((c) => c.id === args.clipId);
      if (!clip) throw new AgentToolError(`Unknown clipId "${args.clipId}" on track "${track.id}".`);
      const clips = track.clips.map((c) => {
        if (c.id === clip.id) return { ...c, muted: false };
        if (clip.takeGroupId && c.takeGroupId === clip.takeGroupId) return { ...c, muted: true };
        return c;
      });
      return {
        project: replaceTrack(project, { ...track, clips }),
        result: { trackId: track.id, activeClipId: clip.id, takeGroupId: clip.takeGroupId ?? null },
        reprocessTrackIds: [],
        selection: { trackId: track.id, clipId: clip.id, tab: "timeline" },
        changed: true,
      };
    }

    case "delete_track": {
      const args = rawArgs as ToolArgs<"delete_track">;
      const track = findTrack(project, args.trackId);
      if (project.tracks.length <= 1) {
        throw new AgentToolError("Cannot delete the last remaining track.");
      }
      return {
        project: {
          ...project,
          tracks: project.tracks.filter((t) => t.id !== track.id),
        },
        result: { deletedTrackId: track.id, name: track.name },
        reprocessTrackIds: [],
        changed: true,
      };
    }

    case "delete_clip": {
      const args = rawArgs as ToolArgs<"delete_clip">;
      const track = findTrack(project, args.trackId);
      const clip = track.clips.find((c) => c.id === args.clipId);
      if (!clip) {
        throw new AgentToolError(
          `Unknown clipId "${args.clipId}" on track "${track.id}".`,
        );
      }
      return {
        project: replaceTrack(project, {
          ...track,
          clips: track.clips.filter((c) => c.id !== clip.id),
        }),
        result: { deletedClipId: clip.id, name: clip.name, trackId: track.id },
        reprocessTrackIds: [],
        changed: true,
      };
    }
  }
}

export function analyzeAudioOp(
  project: StudioProject,
  args: ToolArgs<"analyze_audio">,
  ctx: OpContext,
): Record<string, unknown> {
  const track = args.trackId
    ? findTrack(project, args.trackId)
    : (project.tracks.find((t) => t.id === ctx.selectedTrackId) ??
      project.tracks[0]);
  if (!track) throw new AgentToolError("Project has no tracks.");
  const clip = resolveClip(track, args.clipId, ctx);
  return analyzeClipAudio(track, clip, args.source ?? "raw");
}

export function analyzeTempoOp(
  project: StudioProject,
  args: ToolArgs<"analyze_tempo">,
  ctx: OpContext,
): Record<string, unknown> {
  const track = findTrack(project, args.trackId);
  const clip = resolveClip(track, args.clipId, ctx);
  const est = detectTempo(clip.rawChannels, clip.sampleRate);
  if (!est) {
    throw new AgentToolError(
      "Could not detect a tempo (clip silent or shorter than ~2s).",
    );
  }
  return {
    trackId: track.id,
    clipId: clip.id,
    detectedBpm: est.bpm,
    confidence: round(est.confidence),
    projectBpm: project.bpm,
    ratioToProject: round(est.bpm / project.bpm, 4),
  };
}

export function exportMidiNotesOp(
  project: StudioProject,
  args: ToolArgs<"export_midi_notes">,
): Record<string, unknown> {
  const track = findTrack(project, args.trackId);
  const notes = track.clips
    .filter((c) => !c.muted)
    .flatMap((c) => blobsToMidiNotes(c.blobs, c.startTime));
  return {
    trackId: track.id,
    bpm: project.bpm,
    noteCount: notes.length,
    notes: notes.map((n) => ({
      startSec: round(n.startSec),
      endSec: round(n.endSec),
      midi: n.midi,
      velocity: n.velocity,
    })),
  };
}
