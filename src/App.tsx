import React, { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  Activity,
  AlignLeft,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Sliders,
  Upload,
  Volume2,
  Wand2,
} from "lucide-react";
import { audioEngine } from "./audio/audioEngine";
import { CHANNEL_FX_PRESETS } from "./audio/presets";
import { FeedbackHost } from "./components/common/FeedbackHost";
import { GlobalTooltip } from "./components/common/GlobalTooltip";
import { OnboardingModal } from "./components/modals/OnboardingModal";
import { EffectsRackView } from "./components/effects/EffectsRackView";
import { MixerConsole } from "./components/mixer/MixerConsole";
import { ShortcutsModal } from "./components/modals/ShortcutsModal";
import { CreditsModal } from "./components/modals/CreditsModal";
import { AgentPanel } from "./components/modals/AgentPanel";
import { useAgentConnection } from "./agent/useAgentConnection";
import type { AgentStoreApi } from "./agent/executor";
import { PitchStudio } from "./components/pitch/PitchStudio";
import { TimelineView } from "./components/timeline/TimelineView";
import { TopBar } from "./components/transport/TopBar";
import { useStudioStore } from "./store/useStudioStore";
import "./styles/enhancements.css";

export const App: React.FC = () => {
  const store = useStudioStore();
  const [theme, setTheme] = useState<"dark" | "light">(() => {
    try {
      const saved = localStorage.getItem("hanautai-theme");
      if (saved === "light" || saved === "dark") return saved;
    } catch {
      /* storage unavailable */
    }
    // 未設定なら OS の外観設定に合わせる（既定が暗い画面になるのを避ける）
    try {
      return window.matchMedia("(prefers-color-scheme: light)").matches
        ? "light"
        : "dark";
    } catch {
      return "dark";
    }
  });

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem("hanautai-theme", theme);
    } catch {
      /* storage unavailable */
    }
  }, [theme]);

  const [showHelp, setShowHelp] = useState(false);
  const [showCredits, setShowCredits] = useState(false);
  const [showAgent, setShowAgent] = useState(false);
  const [showOnboarding, setShowOnboarding] = useState(() => {
    try {
      return localStorage.getItem("hanautai-onboarded-v1") !== "1";
    } catch {
      return true;
    }
  });

  useEffect(() => {
    if (showOnboarding) return;
    try {
      localStorage.setItem("hanautai-onboarded-v1", "1");
    } catch {
      /* storage unavailable */
    }
  }, [showOnboarding]);
  const [uiMode, setUiMode] = useState<"simple" | "pro">(() => {
    try {
      return localStorage.getItem("hanautai-ui-mode") === "pro" ? "pro" : "simple";
    } catch {
      return "simple";
    }
  });
  const simple = uiMode === "simple";
  useEffect(() => {
    try {
      localStorage.setItem("hanautai-ui-mode", uiMode);
    } catch {
      /* ignore */
    }
    if (uiMode === "simple") {
      setTopTab((t) => (t === "pitch" ? t : "pitch"));
    }
  }, [uiMode]);
  const [consoleHeight, setConsoleHeight] = useState(260);
  // Mixer (volume faders) can be hidden entirely while pitch-editing;
  // pro mode defaults to hidden, simple mode keeps the split view.
  const [consoleHidden, setConsoleHidden] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem("hanautai-console-hidden");
      if (saved !== null) return saved === "1";
      return localStorage.getItem("hanautai-ui-mode") === "pro";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem("hanautai-console-hidden", consoleHidden ? "1" : "0");
    } catch {
      /* ignore */
    }
  }, [consoleHidden]);
  const [pitchSheet, setPitchSheet] = useState(false);

  // モバイル用ボトムシート: 開閉状態を html のクラスへ反映（CSS 側でスライド）
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("pitch-sheet-open", pitchSheet);
    return () => root.classList.remove("pitch-sheet-open");
  }, [pitchSheet]);

  // シート内のボタンを押したら閉じる（スライダー操作では閉じない）
  useEffect(() => {
    if (!pitchSheet) return;
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest(".pitch-topbar button") || t?.closest(".pitch-canvas")) {
        setPitchSheet(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [pitchSheet]);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const dragCounterRef = useRef(0);

  const {
    project,
    selectedTrack,
    selectedClip,
    selectedTrackId,
    setSelectedTrackId,
    selectedClipId,
    setSelectedClipId,
    topTab,
    setTopTab,
    activeFxModule,
    setActiveFxModule,
    consoleExpanded,
    setConsoleExpanded,
    isPlaying,
    isRecording,
    metronome,
    micMonitor,
    setMicMonitor,
    micLiveAutotune,
    setMicLiveAutotune,
    statusMessage,
    canUndo,
    canRedo,
    undo,
    redo,
    updateProject,
    updateTrack,
    updateTrackFx,
    updateTrackPitch,
    ensureClipAnalyzed,
    updateClipBlobs,
    updateClipDrawnPitch,
    splitBlobAtTime,
    autoDetectKey,
    autoMix,
    applyReferencePitch,
    analyzeClipTempo,
    stretchClipToProjectTempo,
    togglePlay,
    stopTransport,
    seekTransport,
    toggleMetronome,
    toggleRecord,
    addTrack,
    duplicateHarmonyTrack,
    deleteClip,
    deleteTrack,
    importAudioFiles,
    exportWavMix,
    exportProjectJson,
    importProjectJson,
    resetDemoProject,
    resetEmptyProject,
    updateSpaceBus,
    updateMaster,
  } = store;


  // AIエージェント（MCP）接続: 最新のstoreをref経由でエグゼキュータへ渡す。
  // Mutating calls are wrapped in flushSync: the executor queue advances on
  // microtasks, so without a synchronous re-render the next tool call would
  // read a stale storeRef snapshot and overwrite the previous edit
  // (e.g. parallel pan+volume calls losing one side, or an add_track id
  // being unknown to the immediately following call).
  const storeRef = useRef(store);
  storeRef.current = store;
  const agentConnection = useAgentConnection((): AgentStoreApi => {
    const st = storeRef.current;
    return {
      project: st.project,
      selectedTrackId: st.selectedTrackId,
      selectedClipId: st.selectedClipId,
      topTab: st.topTab,
      isPlaying: st.isPlaying,
      isRecording: st.isRecording,
      canUndo: st.canUndo,
      canRedo: st.canRedo,
      commitAgentProject: (next, options) =>
        flushSync(() => st.commitAgentProject(next, options)),
      setSelectedTrackId: (id) => flushSync(() => st.setSelectedTrackId(id)),
      setSelectedClipId: (id) => flushSync(() => st.setSelectedClipId(id)),
      setTopTab: (tab) => flushSync(() => st.setTopTab(tab)),
      setActiveFxModule: (module) =>
        flushSync(() => st.setActiveFxModule(module)),
      setConsoleExpanded: (expanded) =>
        flushSync(() => st.setConsoleExpanded(expanded)),
      undo: () => flushSync(() => st.undo()),
      redo: () => flushSync(() => st.redo()),
      playTransport: st.playTransport,
      pauseTransport: () => flushSync(() => st.pauseTransport()),
      stopTransport: () => flushSync(() => st.stopTransport()),
      seekTransport: st.seekTransport,
      setStatusMessage: (message) =>
        flushSync(() => st.setStatusMessage(message)),
    };
  });

  // タブ移動やミキサー拡大時はシートを閉じる
  useEffect(() => {
    if (topTab !== "pitch" || consoleExpanded) setPitchSheet(false);
  }, [topTab, consoleExpanded]);

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "SELECT" ||
          target.tagName === "TEXTAREA")
      ) {
        return;
      }

      if (e.code === "Space") {
        e.preventDefault();
        void togglePlay();
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        redo();
        return;
      }

      if (!e.metaKey && !e.ctrlKey && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === "r") {
          e.preventDefault();
          void toggleRecord();
        } else if (k === "m" && selectedTrack) {
          e.preventDefault();
          updateTrack(selectedTrack.id, (t) => ({ ...t, mute: !t.mute }), {
            recordHistory: true,
          });
        } else if (k === "s" && selectedTrack) {
          e.preventDefault();
          updateTrack(selectedTrack.id, (t) => ({ ...t, solo: !t.solo }), {
            recordHistory: true,
          });
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [redo, selectedTrack, togglePlay, toggleRecord, undo, updateTrack]);

  // 追加ショートカット: ヘルプ / ループ / トラック移動 / タブ切替 / 保存 / 先頭へ
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "SELECT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.key === "Escape") {
        setShowHelp(false);
        setShowCredits(false);
        setShowAgent(false);
        setShowOnboarding(false);
        setPitchSheet(false);
        return;
      }

      if (e.key === "?") {
        e.preventDefault();
        setShowHelp(true);
        return;
      }

      if (e.metaKey || e.ctrlKey) {
        if (e.key.toLowerCase() === "s") {
          e.preventDefault();
          exportProjectJson();
        }
        return;
      }

      if (e.altKey) return;

      if (e.key === "Home") {
        e.preventDefault();
        seekTransport(0);
        return;
      }

      if (
        (e.key === "Delete" || e.key === "Backspace") &&
        selectedClip &&
        selectedTrack
      ) {
        e.preventDefault();
        deleteClip(selectedTrack.id, selectedClip.id);
        return;
      }

      const k = e.key.toLowerCase();

      if (k === "l") {
        e.preventDefault();
        updateProject(
          (prev) => ({
            ...prev,
            loop: { ...prev.loop, enabled: !prev.loop.enabled },
          }),
          false,
        );
        return;
      }

      // A: 原音 / 補正後 の即時比較
      if (k === "a" && selectedTrack) {
        e.preventDefault();
        updateTrackPitch(selectedTrack.id, { bypass: !selectedTrack.pitch.bypass });
        return;
      }

      if (e.key === "[" || e.key === "]") {
        e.preventDefault();
        const list = project.tracks;
        if (list.length === 0) return;
        const at = list.findIndex((tr) => tr.id === selectedTrackId);
        const next = (at + (e.key === "]" ? 1 : -1) + list.length) % list.length;
        setSelectedTrackId(list[next].id);
        return;
      }

      if (k === "v") {
        e.preventDefault();
        setConsoleHidden((v) => !v);
        return;
      }

      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        const step = (e.shiftKey ? 1 : 5) * (e.key === "ArrowRight" ? 1 : -1);
        seekTransport(Math.max(0, audioEngine.getPlayheadTime() + step));
        return;
      }

      if (!simple && (k === "1" || k === "2" || k === "3")) {
        e.preventDefault();
        setConsoleExpanded(false);
        setTopTab(k === "1" ? "pitch" : k === "2" ? "effects" : "timeline");
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    deleteClip,
    exportProjectJson,
    project.tracks,
    seekTransport,
    selectedClip,
    selectedTrack,
    selectedTrackId,
    setConsoleExpanded,
    setSelectedTrackId,
    setTopTab,
    simple,
    updateProject,
    updateTrackPitch,
  ]);

  const handleSplitterDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = consoleHeight;

    const onMove = (ev: PointerEvent) => {
      const dy = startY - ev.clientY;
      const maxH = Math.max(280, window.innerHeight - 280);
      setConsoleHeight(Math.max(250, Math.min(maxH, startH + dy)));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const trackIdx = project.tracks.findIndex((t) => t.id === selectedTrackId);
  const stepTrack = (dir: -1 | 1) => {
    if (project.tracks.length === 0) return;
    const nextIdx =
      (trackIdx + dir + project.tracks.length) % project.tracks.length;
    setSelectedTrackId(project.tracks[nextIdx].id);
  };

  return (
    <div
      className="studio-root"
      onDragEnter={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          dragCounterRef.current++;
          setIsDraggingFile(true);
        }
      }}
      onDragLeave={() => {
        dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
        if (dragCounterRef.current === 0) setIsDraggingFile(false);
      }}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        dragCounterRef.current = 0;
        setIsDraggingFile(false);
        if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
          const audioFiles = Array.from(e.dataTransfer.files).filter(
            (f) =>
              f.type.startsWith("audio/") ||
              /\.(wav|mp3|ogg|flac|m4a|aac|webm)$/i.test(f.name),
          );
          if (audioFiles.length > 0) {
            e.preventDefault();
            void importAudioFiles(audioFiles, selectedTrackId, 0);
          }
        }
      }}
    >
      <TopBar
        projectName={project.name}
        selectedTrackName={selectedTrack?.name ?? "トラック"}
        bpm={project.bpm}
        timeSig={project.timeSig}
        loopEnabled={project.loop.enabled}
        isPlaying={isPlaying}
        isRecording={isRecording}
        metronome={metronome}
        micMonitor={micMonitor}
        micLiveAutotune={micLiveAutotune}
        canUndo={canUndo}
        canRedo={canRedo}
        theme={theme}
        onToggleTheme={() =>
          setTheme((t) => (t === "dark" ? "light" : "dark"))
        }
        onRenameProject={(name) =>
          updateProject((prev) => ({ ...prev, name }), true)
        }
        onTogglePlay={() => void togglePlay()}
        onStop={stopTransport}
        onReturnZero={() => seekTransport(0)}
        onToggleRecord={() => void toggleRecord()}
        onToggleLoop={() =>
          updateProject((prev) => ({
            ...prev,
            loop: { ...prev.loop, enabled: !prev.loop.enabled },
          }))
        }
        onToggleMetronome={toggleMetronome}
        onChangeBpm={(bpm) =>
          updateProject((prev) => ({ ...prev, bpm }), false)
        }
        onToggleMicMonitor={() => setMicMonitor((v) => !v)}
        onToggleMicLiveAutotune={() => setMicLiveAutotune((v) => !v)}
        onUndo={undo}
        onRedo={redo}
        onImportAudio={(files) => void importAudioFiles(files, selectedTrackId, 0)}
        onExportWav={(mode) => {
          if (mode === "loop") {
            void exportWavMix({ loopOnly: true, label: "loop" });
          } else if (mode === "stem" && selectedTrack) {
            void exportWavMix({
              soloTrackId: selectedTrack.id,
              label: selectedTrack.name,
            });
          } else {
            void exportWavMix({ label: "mix" });
          }
        }}
        onSaveProject={exportProjectJson}
        onLoadProject={(f) => void importProjectJson(f)}
        onResetDemo={resetDemoProject}
        onNewEmpty={resetEmptyProject}
        onOpenHelp={() => setShowHelp(true)}
        onOpenCredits={() => setShowCredits(true)}
        agentConnected={agentConnection.status === "connected"}
        onOpenAgent={() => setShowAgent(true)}
      />

      {/* Workspace Mode & Active Track Bar */}
      <div className="workspace-nav">
        <div className="nav-tabs">
          <button
            type="button"
            className={`nav-tab ${topTab === "pitch" && !consoleExpanded ? "active" : ""}`}
            onClick={() => {
              setConsoleExpanded(false);
              setTopTab("pitch");
            }}
          >
            <Activity size={14} />
            <span>ピッチ補正</span>
            {selectedTrack?.pitch.enabled && !selectedTrack.pitch.bypass && (
              <span className="tab-live-dot" title="このトラックのピッチ補正が有効" />
            )}
          </button>
          {!simple && (
          <button
            type="button"
            className={`nav-tab ${topTab === "effects" && !consoleExpanded ? "active" : ""}`}
            onClick={() => {
              setConsoleExpanded(false);
              setTopTab("effects");
            }}
          >
            <Sliders size={14} />
            <span>エフェクト</span>
          </button>
          )}
          {!simple && (
          <button
            type="button"
            className={`nav-tab ${topTab === "timeline" && !consoleExpanded ? "active" : ""}`}
            onClick={() => {
              setConsoleExpanded(false);
              setTopTab("timeline");
            }}
          >
            <AlignLeft size={14} />
            <span>タイムライン</span>
          </button>
          )}
          <button
            type="button"
            className={`nav-tab ${consoleExpanded ? "active" : ""}`}
            onClick={() => {
              setConsoleHidden(false);
              setConsoleExpanded(true);
            }}
            title="ミキサー（音量フェーダー）を全画面で開く"
          >
            <Volume2 size={14} />
            <span>ミキサー</span>
          </button>
        </div>

        {/* Compact Active Track Switcher (Never Overflows) */}
        <div className="active-track-switcher">
          <button
            type="button"
            className="mini-btn icon-sq"
            onClick={() => stepTrack(-1)}
            title="前のトラックへ"
          >
            <ChevronLeft size={13} />
          </button>
          <div className="track-select-box">
            <span
              className="dot"
              style={{ background: selectedTrack?.color ?? "#38bdf8" }}
            />
            <select
              value={selectedTrackId}
              onChange={(e) => setSelectedTrackId(e.target.value)}
              title="編集対象のトラックを切り替え"
            >
              {project.tracks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            className="mini-btn icon-sq"
            onClick={() => stepTrack(1)}
            title="次のトラックへ"
          >
            <ChevronRight size={13} />
          </button>
        </div>

        <div className="nav-right">
          <div className="mode-toggle" role="group" aria-label="表示モード">
            <button
              type="button"
              className={simple ? "active" : ""}
              onClick={() => setUiMode("simple")}
              title="主要な操作だけを表示します"
            >
              かんたん
            </button>
            <button
              type="button"
              className={!simple ? "active" : ""}
              onClick={() => setUiMode("pro")}
              title="全機能を表示します"
            >
              詳細
            </button>
          </div>
          <button
            type="button"
            className="auto-mix-btn"
            onClick={autoMix}
            title="全トラックを解析して、音量バランス・EQ・コンプ・ピッチ補正・マスターまで自動で整えます（元に戻すで取り消し可）"
          >
            <Wand2 size={13} /> おまかせMIX
          </button>
          <span className="status-pill" title={statusMessage}>
            {statusMessage}
          </span>
          <button
            type="button"
            className="mini-btn"
            onClick={() => {
              if (consoleExpanded) {
                setConsoleExpanded(false);
              } else {
                setConsoleHidden((v) => !v);
              }
            }}
            title="ミキサー（音量フェーダー）の表示/非表示を切り替え (Vキー)"
          >
            {consoleExpanded ? (
              <>
                <ChevronDown size={13} /> 分割表示
              </>
            ) : consoleHidden ? (
              <>
                <ChevronUp size={13} /> ミキサー表示
              </>
            ) : (
              <>
                <ChevronDown size={13} /> ミキサー非表示
              </>
            )}
          </button>
        </div>
      </div>

      {/* Step guide (simple mode): where am I, what is next */}
      {simple && (
        <div className="step-bar">
          <div className="steps">
            <span className="step done">1. 音を入れる</span>
            <span className="step-sep">→</span>
            <span className={`step ${!consoleExpanded ? "current" : "done"}`}>2. 整える</span>
            <span className="step-sep">→</span>
            <button
              type="button"
              className={`step step-btn ${consoleExpanded ? "current" : ""}`}
              onClick={() => setConsoleExpanded(true)}
              title="ミキサーを大きく開いて仕上げます"
            >
              3. 仕上げる
            </button>
          </div>
          <p className="next-hint">
            {selectedTrack && (selectedTrack.role === "vocal" || selectedTrack.role === "harmony") && !selectedTrack.pitch.enabled ? (
              <>
                次はこれ: 「{selectedTrack.name}」のピッチ補正をONにしよう
                <button
                  type="button"
                  className="mini-btn"
                  onClick={() =>
                    updateTrackPitch(selectedTrack.id, { enabled: true, bypass: false }, { recordHistory: true })
                  }
                >
                  補正をONにする
                </button>
              </>
            ) : consoleExpanded ? (
              <>仕上げ: 音量バランスを整えたら、メニューの「WAV書き出し」で完成です</>
            ) : (
              <>
                迷ったら「おまかせMIX」で全体を自動で整えられます
                <button type="button" className="mini-btn" onClick={autoMix}>
                  おまかせMIXを実行
                </button>
              </>
            )}
          </p>
        </div>
      )}

      {/* Main Split Workspace */}
      <main className="studio-main">
        {!consoleExpanded && selectedTrack && (
          <section className="top-deck">
            {topTab === "pitch" && (
              <PitchStudio
                track={selectedTrack}
                allTracks={project.tracks}
                clip={selectedClip}
                bpm={project.bpm}
                timeSig={project.timeSig}
                onSeek={seekTransport}
                onSelectTrack={setSelectedTrackId}
                onToggleSolo={() =>
                  updateTrack(
                    selectedTrack.id,
                    (t) => ({ ...t, solo: !t.solo }),
                    { recordHistory: true },
                  )
                }
                onUpdatePitch={(patch, opts) =>
                  updateTrackPitch(selectedTrack.id, patch, opts)
                }
                onEnsureAnalyzed={(clipId) =>
                  ensureClipAnalyzed(selectedTrack.id, clipId)
                }
                onReanalyze={
                  selectedClip
                    ? () => ensureClipAnalyzed(selectedTrack.id, selectedClip.id, true)
                    : undefined
                }
                onUpdateBlobs={(clipId, updater, rec) =>
                  updateClipBlobs(selectedTrack.id, clipId, updater, rec)
                }
                onUpdateDrawnPitch={(clipId, updater, rec) =>
                  updateClipDrawnPitch(selectedTrack.id, clipId, updater, rec)
                }
                onSplitBlob={(clipId, blobId, t) =>
                  splitBlobAtTime(selectedTrack.id, clipId, blobId, t)
                }
                onAutoDetectKey={() => autoDetectKey(selectedTrack.id)}
                onApplyReferencePitch={(file) => applyReferencePitch(selectedTrack.id, selectedClip?.id ?? null, file)}
                onAnalyzeTempo={() => analyzeClipTempo(selectedTrack.id, selectedClip?.id ?? null)}
                onStretchToTempo={() => stretchClipToProjectTempo(selectedTrack.id, selectedClip?.id ?? null)}
                onSetProjectBpm={(bpm) => updateProject((prev) => ({ ...prev, bpm }), true)}
                onGenerateHarmony={(semi) =>
                  duplicateHarmonyTrack(selectedTrack.id, semi)
                }
                onStartRecord={() => void toggleRecord()}
                simple={simple}
              />
            )}

            {topTab === "effects" && (
              <EffectsRackView
                track={selectedTrack}
                spaceBus={project.spaceBus}
                master={project.master}
                activeModule={activeFxModule}
                onSelectModule={setActiveFxModule}
                onUpdateTrackFx={(updater, rec) =>
                  updateTrackFx(selectedTrack.id, updater, rec)
                }
                onUpdateTrackSends={(rev, dly) =>
                  updateTrack(selectedTrack.id, (t) => ({
                    ...t,
                    sendReverb: rev,
                    sendDelay: dly,
                  }))
                }
                onUpdateSpaceBus={(patch) => updateSpaceBus(patch)}
                onUpdateMaster={(patch) => updateMaster(patch)}
                onApplyPreset={(presetId) => {
                  const found = CHANNEL_FX_PRESETS.find((p) => p.id === presetId);
                  if (!found) return;
                  updateTrack(
                    selectedTrack.id,
                    (t) => ({
                      ...t,
                      sendReverb: found.sendReverb,
                      sendDelay: found.sendDelay,
                      fx: structuredClone(found.fx),
                    }),
                    { recordHistory: true },
                  );
                }}
              />
            )}

            {topTab === "timeline" && (
              <TimelineView
                tracks={project.tracks}
                bpm={project.bpm}
                timeSig={project.timeSig}
                loop={project.loop}
                selectedTrackId={selectedTrackId}
                selectedClipId={selectedClip?.id ?? selectedClipId}
                onSelectTrack={setSelectedTrackId}
                onSelectClip={(tid, cid) => {
                  setSelectedTrackId(tid);
                  setSelectedClipId(cid);
                }}
                onSeek={seekTransport}
                onUpdateLoop={(loop) =>
                  updateProject((prev) => ({ ...prev, loop }), false)
                }
                onUpdateTrack={(tid, updater, rec) =>
                  updateTrack(tid, updater, { recordHistory: rec })
                }
                onImportFiles={(files, tid, t0) =>
                  void importAudioFiles(files, tid, t0)
                }
                onOpenPitchForClip={(tid, cid) => {
                  setSelectedTrackId(tid);
                  setSelectedClipId(cid);
                  ensureClipAnalyzed(tid, cid);
                  setTopTab("pitch");
                }}
              />
            )}
          </section>
        )}

        {!consoleExpanded && !consoleHidden && (
          <div
            className="deck-splitter"
            onPointerDown={handleSplitterDown}
            title="上下ドラッグでエディタとミキサーの比率を調整"
          >
            <span className="splitter-grip" />
          </div>
        )}

        {/* Bottom Mixing Console (hideable while pitch-editing) */}
        {(consoleExpanded || !consoleHidden) && (
        <section
          className={`bottom-console ${consoleExpanded ? "expanded" : ""}`}
          style={consoleExpanded ? undefined : { height: consoleHeight }}
        >
          <MixerConsole
            tracks={project.tracks}
            master={project.master}
            selectedTrackId={selectedTrackId}
            onSelectTrack={setSelectedTrackId}
            onUpdateTrack={(tid, updater, rec) =>
              updateTrack(tid, updater, { recordHistory: rec })
            }
            onDeleteTrack={deleteTrack}
            onAddTrack={(role) => addTrack(role)}
            onOpenPitch={(tid) => {
              setSelectedTrackId(tid);
              setConsoleExpanded(false);
              setTopTab("pitch");
            }}
            onOpenFxModule={(tid, mod) => {
              setSelectedTrackId(tid);
              setActiveFxModule(mod);
              setConsoleExpanded(false);
              setTopTab("effects");
            }}
            onUpdateMaster={(patch) => updateMaster(patch)}
            simple={simple}
          />
        </section>
        )}
      </main>

      {/* Mobile bottom navigation (phones only, shown via CSS) */}
      <nav className="mobile-nav" aria-label="画面切り替え">
        <button
          type="button"
          className={`mobile-nav-btn ${!consoleExpanded && topTab === "pitch" ? "active" : ""}`}
          onClick={() => {
            setConsoleExpanded(false);
            setTopTab("pitch");
          }}
        >
          <Activity size={20} />
          <span>ピッチ</span>
        </button>
        {!simple && (
        <button
          type="button"
          className={`mobile-nav-btn ${!consoleExpanded && topTab === "effects" ? "active" : ""}`}
          onClick={() => {
            setConsoleExpanded(false);
            setTopTab("effects");
          }}
        >
          <Sliders size={20} />
          <span>エフェクト</span>
        </button>
        )}
        {!simple && (
        <button
          type="button"
          className={`mobile-nav-btn ${!consoleExpanded && topTab === "timeline" ? "active" : ""}`}
          onClick={() => {
            setConsoleExpanded(false);
            setTopTab("timeline");
          }}
        >
          <AlignLeft size={20} />
          <span>タイムライン</span>
        </button>
        )}
        <button
          type="button"
          className={`mobile-nav-btn ${consoleExpanded ? "active" : ""}`}
          onClick={() => setConsoleExpanded(true)}
        >
          <Volume2 size={20} />
          <span>ミキサー</span>
        </button>
        <button
          type="button"
          className="mobile-nav-btn"
          onClick={() => setUiMode(simple ? "pro" : "simple")}
          title={simple ? "全機能を表示する詳細モードへ" : "かんたんモードへ戻る"}
        >
          <Sliders size={20} />
          <span>{simple ? "詳細モード" : "かんたん"}</span>
        </button>
      </nav>

      {topTab === "pitch" && !consoleExpanded && (
        <button
          type="button"
          className="pitch-sheet-fab"
          aria-expanded={pitchSheet}
          onClick={() => setPitchSheet((v) => !v)}
        >
          <Sliders size={16} />
          {pitchSheet ? "閉じる" : "音を整える"}
        </button>
      )}

      {isDraggingFile && (
        <div className="file-drop-overlay">
          <div className="file-drop-box">
            <Upload size={40} />
            <strong>ここに音声ファイルをドロップ</strong>
            <span>WAV / MP3 / OGG / FLAC を新規または選択中のトラックに読み込みます</span>
          </div>
        </div>
      )}

      {showHelp && <ShortcutsModal onClose={() => setShowHelp(false)} />}
      {showOnboarding && (
        <OnboardingModal
          onClose={() => setShowOnboarding(false)}
          onImportFiles={(files) => {
            setShowOnboarding(false);
            void importAudioFiles(files, selectedTrackId, 0);
          }}
          onStartRecord={() => {
            setShowOnboarding(false);
            void toggleRecord();
          }}
          onLoadDemo={() => {
            setShowOnboarding(false);
            resetDemoProject();
          }}
          onOpenHelp={() => {
            setShowOnboarding(false);
            setShowHelp(true);
          }}
        />
      )}
      {showCredits && <CreditsModal onClose={() => setShowCredits(false)} />}
      {showAgent && (
        <AgentPanel connection={agentConnection} onClose={() => setShowAgent(false)} />
      )}
      <GlobalTooltip />
      <FeedbackHost />
    </div>
  );
};

export default App;
