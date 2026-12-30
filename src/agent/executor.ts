import { audioEngine } from "../audio/audioEngine";
import type { StudioProject, TopViewTab } from "../types/studio";
import {
  AgentToolError,
  analyzeAudioOp,
  analyzeTempoOp,
  applyProjectOp,
  exportMidiNotesOp,
  findTrack,
  listNotes,
  listPresets,
  projectOverview,
  trackDetails,
  type OpContext,
} from "./projectOps";
import { measureLoudness } from "../dsp/loudness";
import { planProfileMastering } from "../audio/mastering";
import {
  BATCHABLE_TOOLS,
  isToolName,
  parseToolArgs,
  type ApplyBatchArgs,
  type BatchableTool,
  type ToolArgs,
  type ToolName,
} from "./toolSchemas";

/**
 * Browser-side MCP tool executor. The Worker relays {tool, args} over the
 * tab's WebSocket; this module re-validates with the shared zod schemas and
 * runs the tool against the live studio store. Mutations are computed as
 * pure project transformations and committed once, so every agent edit is
 * exactly one undo step and shows up in the UI immediately.
 */

export interface AgentStoreApi {
  project: StudioProject;
  selectedTrackId: string | null;
  selectedClipId: string | null;
  topTab: TopViewTab;
  isPlaying: boolean;
  isRecording: boolean;
  canUndo: boolean;
  canRedo: boolean;
  commitAgentProject: (
    next: StudioProject,
    options?: { reprocessTrackIds?: string[]; statusMessage?: string },
  ) => void;
  setSelectedTrackId: (id: string) => void;
  setSelectedClipId: (id: string | null) => void;
  setTopTab: (tab: TopViewTab) => void;
  setActiveFxModule: (
    module: "eq" | "comp" | "sat" | "mod" | "space" | "master",
  ) => void;
  setConsoleExpanded: (expanded: boolean) => void;
  undo: () => boolean;
  redo: () => boolean;
  playTransport: (fromTime?: number) => Promise<void>;
  pauseTransport: () => void;
  stopTransport: () => void;
  seekTransport: (timeSec: number) => void;
  setStatusMessage: (message: string) => void;
}

export type AgentLogEntry = {
  id: number;
  at: number;
  tool: string;
  ok: boolean;
  detail: string;
};

/** Play must not hang the queue when autoplay policy blocks ctx.resume(). */
export const PLAY_TIMEOUT_MS = 2000;

const READ_TOOLS = new Set<ToolName>([
  "get_project_overview",
  "get_track",
  "analyze_audio",
  "list_notes",
  "list_presets",
  "analyze_tempo",
  "measure_loudness",
  "export_midi_notes",
]);

export class AgentExecutor {
  private queue: Promise<unknown> = Promise.resolve();
  private cancelled = new Set<string>();
  /** Bumped by cancelPending(); queued calls from older epochs never run. */
  private epoch = 0;

  constructor(
    private getApi: () => AgentStoreApi,
    private onLog: (entry: Omit<AgentLogEntry, "id">) => void,
  ) {}

  /** Mark a relayed request cancelled (DO timed out before it started). */
  cancel(requestId: string): void {
    this.cancelled.add(requestId);
  }

  /**
   * Drop every queued (not yet started) call — used when the connection is
   * disabled/revoked so stale edits cannot land after the user cut access.
   * A call already executing synchronously cannot be aborted.
   */
  cancelPending(): void {
    this.epoch++;
  }

  /**
   * Run one tool call, serialized with every other call so snapshots never
   * go stale mid-edit. Returns a JSON-able result; throws Error on failure.
   */
  execute(
    requestId: string,
    tool: string,
    rawArgs: unknown,
    deadlineMs?: number,
  ): Promise<Record<string, unknown>> {
    const epoch = this.epoch;
    const run = this.queue.then(async () => {
      if (epoch !== this.epoch) {
        throw new AgentToolError(
          "Agent connection was disabled before this call ran. Nothing was applied.",
        );
      }
      if (this.cancelled.delete(requestId)) {
        throw new AgentToolError(
          "Request was cancelled before execution (relay timeout). Nothing was applied.",
        );
      }
      if (deadlineMs !== undefined && Date.now() > deadlineMs) {
        throw new AgentToolError(
          "Request deadline passed while queued; not executed. Nothing was applied.",
        );
      }
      const started = Date.now();
      try {
        const result = await this.dispatch(tool, rawArgs);
        this.onLog({
          at: started,
          tool,
          ok: true,
          detail: summarizeResult(tool, result),
        });
        return result;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.onLog({ at: started, tool, ok: false, detail: message });
        throw err instanceof Error ? err : new Error(message);
      }
    });
    // Keep the queue alive after failures.
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async dispatch(
    tool: string,
    rawArgs: unknown,
  ): Promise<Record<string, unknown>> {
    if (!isToolName(tool)) {
      throw new AgentToolError(`Unknown tool "${tool}".`);
    }
    const args = parseToolArgs(tool, rawArgs);
    const api = this.getApi();
    const ctx: OpContext = {
      selectedTrackId: api.selectedTrackId,
      selectedClipId: api.selectedClipId,
    };

    // While the human is recording, only reads and view moves are allowed;
    // an edit/transport change mid-take would corrupt the recording flow.
    if (api.isRecording && !READ_TOOLS.has(tool) && tool !== "select_and_view") {
      throw new AgentToolError(
        "録音中はエージェント編集できません (recording in progress; only read tools and select_and_view are allowed until the take ends).",
      );
    }

    if (READ_TOOLS.has(tool)) {
      switch (tool) {
        case "get_project_overview":
          return projectOverview(api.project, {
            selectedTrackId: api.selectedTrackId,
            selectedClipId: api.selectedClipId,
            topTab: api.topTab,
            isPlaying: api.isPlaying,
            isRecording: api.isRecording,
            playheadTime: audioEngine.getPlayheadTime(),
            canUndo: api.canUndo,
            canRedo: api.canRedo,
          });
        case "get_track":
          return trackDetails(
            findTrack(api.project, (args as ToolArgs<"get_track">).trackId),
          );
        case "analyze_audio":
          return analyzeAudioOp(api.project, args as ToolArgs<"analyze_audio">, ctx);
        case "list_notes":
          return listNotes(api.project, args as ToolArgs<"list_notes">, ctx);
        case "list_presets":
          return listPresets(args as ToolArgs<"list_presets">);
        case "analyze_tempo":
          return analyzeTempoOp(api.project, args as ToolArgs<"analyze_tempo">, ctx);
        case "export_midi_notes":
          return exportMidiNotesOp(api.project, args as ToolArgs<"export_midi_notes">);
        case "measure_loudness": {
          const a = args as ToolArgs<"measure_loudness">;
          const { channels, sampleRate } = await audioEngine.renderMixOffline(
            api.project,
            a.trackId ? { soloTrackId: a.trackId } : {},
          );
          const report = measureLoudness(channels, sampleRate);
          const fmt = (v: number) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : null);
          return {
            trackId: a.trackId ?? null,
            integratedLufs: fmt(report.integratedLufs),
            truePeakDb: fmt(report.truePeakDb),
            samplePeakDb: fmt(report.samplePeakDb),
          };
        }
        default:
          throw new AgentToolError(`Tool "${tool}" is not readable.`);
      }
    }

    if (tool === "apply_batch") {
      return this.applyBatch(args as unknown as ApplyBatchArgs, ctx);
    }

    if ((BATCHABLE_TOOLS as readonly string[]).includes(tool)) {
      const outcome = applyProjectOp(
        api.project,
        tool as BatchableTool,
        args,
        ctx,
      );
      if (outcome.changed) {
        api.commitAgentProject(outcome.project, {
          reprocessTrackIds: outcome.reprocessTrackIds,
          statusMessage: `AIエージェント: ${tool} を適用しました（元に戻すで取り消せます）`,
        });
      }
      this.applySelection(outcome.selection);
      return outcome.result;
    }

    switch (tool) {
      case "apply_mastering": {
        const a = args as ToolArgs<"apply_mastering">;
        const { channels, sampleRate } = await audioEngine.renderMixOffline(api.project);
        const plan = planProfileMastering(
          channels,
          sampleRate,
          api.project.master,
          a.profile ?? "loud",
          a.strength ?? 0.7,
        );
        api.commitAgentProject(
          { ...api.project, master: plan.master },
          { statusMessage: `AIエージェント: マスタリング適用 — ${plan.summary}` },
        );
        return { profile: a.profile ?? "loud", summary: plan.summary, master: plan.master };
      }
      case "select_and_view": {
        const a = args as ToolArgs<"select_and_view">;
        let trackId = a.trackId;
        if (a.clipId && !trackId) {
          const owner = api.project.tracks.find((t) =>
            t.clips.some((c) => c.id === a.clipId),
          );
          if (!owner) {
            throw new AgentToolError(`Unknown clipId "${a.clipId}".`);
          }
          trackId = owner.id;
        }
        if (trackId) {
          const track = findTrack(api.project, trackId);
          if (a.clipId && !track.clips.some((c) => c.id === a.clipId)) {
            throw new AgentToolError(
              `Clip "${a.clipId}" does not belong to track "${trackId}".`,
            );
          }
          api.setSelectedTrackId(trackId);
        }
        if (a.clipId) api.setSelectedClipId(a.clipId);
        if (a.tab) {
          api.setConsoleExpanded(false);
          api.setTopTab(a.tab);
        }
        if (a.fxModule) {
          api.setActiveFxModule(a.fxModule);
          api.setConsoleExpanded(false);
          api.setTopTab("effects");
        }
        const fresh = this.getApi();
        return {
          selectedTrackId: fresh.selectedTrackId,
          selectedClipId: fresh.selectedClipId,
          tab: fresh.topTab,
        };
      }
      case "transport": {
        const a = args as ToolArgs<"transport">;
        if (a.action === "play") {
          // ctx.resume() can stay pending forever under autoplay policy;
          // never let it stall the serialized queue.
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              api.playTransport(a.timeSec),
              new Promise<never>((_, reject) => {
                timer = setTimeout(
                  () =>
                    reject(
                      new AgentToolError(
                        "再生を開始できませんでした。ブラウザの自動再生ブロックの可能性があります。HanautAIの画面を一度クリックしてから再試行してください。",
                      ),
                    ),
                  PLAY_TIMEOUT_MS,
                );
              }),
            ]);
          } finally {
            if (timer !== undefined) clearTimeout(timer);
          }
        } else if (a.action === "pause") {
          api.pauseTransport();
        } else if (a.action === "stop") {
          api.stopTransport();
        } else {
          api.seekTransport(a.timeSec ?? 0);
        }
        const fresh = this.getApi();
        return {
          action: a.action,
          // playTransport resolves only once playback started; pause/stop
          // are synchronous. Seek keeps whatever state was current.
          isPlaying:
            a.action === "play"
              ? true
              : a.action === "seek"
                ? fresh.isPlaying
                : false,
          playheadTime:
            Math.round(audioEngine.getPlayheadTime() * 1000) / 1000,
        };
      }
      case "undo": {
        const did = api.undo();
        const fresh = this.getApi();
        return {
          undone: did,
          canUndo: fresh.canUndo,
          canRedo: fresh.canRedo,
          trackCount: fresh.project.tracks.length,
          selectedTrackId: fresh.selectedTrackId,
        };
      }
      case "redo": {
        const did = api.redo();
        const fresh = this.getApi();
        return {
          redone: did,
          canUndo: fresh.canUndo,
          canRedo: fresh.canRedo,
          trackCount: fresh.project.tracks.length,
          selectedTrackId: fresh.selectedTrackId,
        };
      }
      default:
        throw new AgentToolError(`Tool "${tool}" is not implemented.`);
    }
  }

  private applyBatch(
    args: ApplyBatchArgs,
    ctx: OpContext,
  ): Record<string, unknown> {
    const api = this.getApi();
    let draft = api.project;
    const results: Record<string, unknown>[] = [];
    const reprocess = new Set<string>();
    let selection: { trackId?: string; clipId?: string | null; tab?: TopViewTab } | undefined;
    let anyChanged = false;
    for (const [index, op] of args.operations.entries()) {
      try {
        const outcome = applyProjectOp(
          draft,
          op.tool as BatchableTool,
          op.args as Record<string, unknown>,
          ctx,
        );
        draft = outcome.project;
        outcome.reprocessTrackIds.forEach((id) => reprocess.add(id));
        if (outcome.selection) selection = outcome.selection;
        anyChanged = anyChanged || outcome.changed;
        results.push({ index, tool: op.tool, ...outcome.result });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        throw new AgentToolError(
          `apply_batch failed at operation ${index} (${op.tool}): ${message} Nothing was applied.`,
        );
      }
    }
    if (anyChanged) {
      api.commitAgentProject(draft, {
        reprocessTrackIds: [...reprocess],
        statusMessage: `AIエージェント: ${args.operations.length}件の編集を一括適用しました（元に戻す1回で取り消せます）`,
      });
    }
    this.applySelection(selection);
    return { appliedOperations: args.operations.length, results };
  }

  private applySelection(
    selection?: { trackId?: string; clipId?: string | null; tab?: TopViewTab },
  ): void {
    if (!selection) return;
    const api = this.getApi();
    if (selection.trackId) api.setSelectedTrackId(selection.trackId);
    if (selection.clipId !== undefined) api.setSelectedClipId(selection.clipId);
    if (selection.tab) {
      api.setConsoleExpanded(false);
      api.setTopTab(selection.tab);
    }
  }
}

function summarizeResult(tool: string, result: Record<string, unknown>): string {
  const bits: string[] = [];
  if (typeof result.editedNotes === "number") bits.push(`${result.editedNotes}ノート`);
  if (typeof result.matched === "number") {
    bits.push(`参照一致 ${result.matched}/${Number(result.matched) + Number(result.unmatched ?? 0)}`);
  }
  if (typeof result.newTrackId === "string") bits.push(`新規トラック ${result.newTrackId}`);
  if (typeof result.appliedOperations === "number") bits.push(`${result.appliedOperations}操作`);
  if (result.dryRun === true) bits.push("dryRun");
  return bits.length ? `${tool}: ${bits.join(" / ")}` : tool;
}
