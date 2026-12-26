import { describe, expect, it, vi } from "vitest";
import {
  defaultMaster,
  defaultPitchSettings,
  defaultSpaceBus,
  defaultTrackFx,
} from "../src/audio/presets";
import { AgentExecutor, type AgentStoreApi } from "../src/agent/executor";
import type { StudioProject, Track } from "../src/types/studio";

function makeProject(): StudioProject {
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
    pitch: defaultPitchSettings("vocal"),
    fx: defaultTrackFx("vocal"),
    clips: [
      {
        id: "c1",
        name: "take",
        startTime: 0,
        offset: 0,
        duration: 2,
        totalDuration: 2,
        gainDb: 0,
        fadeIn: 0,
        fadeOut: 0,
        rawChannels: [new Float32Array(44100)],
        sampleRate: 44100,
        waveformPeaks: [],
        analysis: null,
        blobs: [
          {
            id: "b1",
            startTime: 0,
            endTime: 1,
            rawMidi: 60.4,
            targetMidi: 60,
            correctionOverride: null,
            vibratoScaleOverride: null,
            formantOverride: null,
            gainDb: 0,
            meanEnergy: 0.2,
          },
        ],
        drawnPitch: [],
        processedChannels: null,
      },
    ],
  };
  return {
    name: "Test",
    bpm: 120,
    timeSig: 4,
    tracks: [track],
    spaceBus: defaultSpaceBus(),
    master: defaultMaster(),
    loop: { enabled: false, startTime: 0, endTime: 2 },
  };
}

function makeApi() {
  const state = {
    project: makeProject(),
    commits: 0,
    selectedTrackId: "t1" as string | null,
    selectedClipId: "c1" as string | null,
  };
  const api: AgentStoreApi = {
    get project() {
      return state.project;
    },
    get selectedTrackId() {
      return state.selectedTrackId;
    },
    get selectedClipId() {
      return state.selectedClipId;
    },
    topTab: "pitch",
    isPlaying: false,
    isRecording: false,
    canUndo: false,
    canRedo: false,
    commitAgentProject: (next) => {
      state.commits++;
      state.project = next;
    },
    setSelectedTrackId: (id) => {
      state.selectedTrackId = id;
    },
    setSelectedClipId: (id) => {
      state.selectedClipId = id;
    },
    setTopTab: vi.fn(),
    setActiveFxModule: vi.fn(),
    setConsoleExpanded: vi.fn(),
    undo: () => false,
    redo: () => false,
    playTransport: async () => undefined,
    pauseTransport: vi.fn(),
    stopTransport: vi.fn(),
    seekTransport: vi.fn(),
    setStatusMessage: vi.fn(),
  };
  return { api, state };
}

describe("AgentExecutor", () => {
  it("executes a mutation, commits once, and logs it", async () => {
    const { api, state } = makeApi();
    const logs: Array<{ tool: string; ok: boolean }> = [];
    const executor = new AgentExecutor(
      () => api,
      (entry) => logs.push(entry),
    );
    const result = await executor.execute("r1", "edit_notes", {
      trackId: "t1",
      blobIds: ["b1"],
      transposeSemitones: 2,
    });
    expect(result.editedNotes).toBe(1);
    expect(state.commits).toBe(1);
    expect(state.project.tracks[0].clips[0].blobs[0].targetMidi).toBe(62);
    expect(logs).toEqual([expect.objectContaining({ tool: "edit_notes", ok: true })]);
  });

  it("apply_batch is atomic: a failing op commits nothing", async () => {
    const { api, state } = makeApi();
    const executor = new AgentExecutor(() => api, () => undefined);
    await expect(
      executor.execute("r1", "apply_batch", {
        operations: [
          { tool: "set_project", args: { patch: { bpm: 140 } } },
          { tool: "delete_track", args: { trackId: "t1", confirm: true } },
        ],
      }),
    ).rejects.toThrow(/Nothing was applied/);
    expect(state.commits).toBe(0);
    expect(state.project.bpm).toBe(120);
  });

  it("apply_batch commits once for many ops", async () => {
    const { api, state } = makeApi();
    const executor = new AgentExecutor(() => api, () => undefined);
    const result = await executor.execute("r1", "apply_batch", {
      operations: [
        { tool: "set_project", args: { patch: { bpm: 140 } } },
        {
          tool: "edit_notes",
          args: { trackId: "t1", blobIds: ["b1"], setTargetMidi: 64 },
        },
        {
          tool: "apply_reference_notes",
          args: {
            trackId: "t1",
            notes: [{ startTime: 0, endTime: 1, midi: 65 }],
            timeScale: 1,
            dryRun: true,
          },
        },
      ],
    });
    expect(result.appliedOperations).toBe(3);
    expect(state.commits).toBe(1);
    expect(state.project.bpm).toBe(140);
    // dryRun inside the batch did not overwrite the edit_notes target.
    expect(state.project.tracks[0].clips[0].blobs[0].targetMidi).toBe(64);
  });

  it("rejects unknown tools and invalid args without committing", async () => {
    const { api, state } = makeApi();
    const executor = new AgentExecutor(() => api, () => undefined);
    await expect(executor.execute("r1", "export_wav", {})).rejects.toThrow(
      /Unknown tool/,
    );
    await expect(
      executor.execute("r2", "set_track_mixer", {
        trackId: "t1",
        patch: { pan: 99 },
      }),
    ).rejects.toThrow(/Invalid arguments/);
    expect(state.commits).toBe(0);
  });

  it("cancelled requests never execute", async () => {
    const { api, state } = makeApi();
    const executor = new AgentExecutor(() => api, () => undefined);
    executor.cancel("r9");
    await expect(
      executor.execute("r9", "set_project", { patch: { bpm: 90 } }),
    ).rejects.toThrow(/cancelled/);
    expect(state.commits).toBe(0);
  });

  it("serializes concurrent calls against fresh snapshots", async () => {
    const { api, state } = makeApi();
    const executor = new AgentExecutor(() => api, () => undefined);
    const [a, b] = await Promise.all([
      executor.execute("r1", "edit_notes", {
        trackId: "t1",
        blobIds: ["b1"],
        transposeSemitones: 1,
      }),
      executor.execute("r2", "edit_notes", {
        trackId: "t1",
        blobIds: ["b1"],
        transposeSemitones: 1,
      }),
    ]);
    expect(a.editedNotes).toBe(1);
    expect(b.editedNotes).toBe(1);
    // Second call saw the first call's result: 60 -> 61 -> 62.
    expect(state.project.tracks[0].clips[0].blobs[0].targetMidi).toBe(62);
  });
});
