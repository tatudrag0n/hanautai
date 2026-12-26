import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { audioEngine } from "../../audio/audioEngine";
import { PITCH_PRESETS } from "../../audio/presets";
import {
  formatCentsOffset,
  isMidiInScale,
  midiToName,
  NOTE_NAMES,
  snapMidiToScale,
} from "../../dsp/musicTheory";
import { compileTargetPitchCurve } from "../../dsp/psola";
import type {
  AudioClip,
  PitchBlob,
  PitchDrawPoint,
  PitchSettings,
} from "../../types/studio";

export type PitchTool = "move" | "split" | "draw" | "reset";

interface PitchEditorCanvasProps {
  clip: AudioClip;
  pitchSettings: PitchSettings;
  bpm: number;
  timeSig: number;
  trackColor: string;
  tool: PitchTool;
  selectedBlobIds: string[];
  onSelectBlobs: (ids: string[]) => void;
  onUpdateBlobs: (updater: (blobs: PitchBlob[]) => PitchBlob[], recordHistory?: boolean) => void;
  onUpdateDrawnPitch: (
    updater: (pts: PitchDrawPoint[]) => PitchDrawPoint[],
    recordHistory?: boolean,
  ) => void;
  onSplitBlob: (blobId: string, time: number) => void;
  onToggleCustomScaleNote?: (pc: number) => void;
  /** 上部ルーラーのクリック/ドラッグで再生位置を移動する */
  onSeek?: (timeSec: number) => void;
  /** Apply a pitch preset (or "reset") to only the given blobs. */
  onApplyPresetToBlobs?: (blobIds: string[], presetId: string) => void;
}

const MIN_MIDI = 24; // C1
const MAX_MIDI = 96; // C7
const PIANO_W = 54;
const RULER_H = 22;

export const PitchEditorCanvas: React.FC<PitchEditorCanvasProps> = ({
  clip,
  pitchSettings,
  bpm,
  timeSig,
  trackColor,
  tool,
  selectedBlobIds,
  onSelectBlobs,
  onUpdateBlobs,
  onUpdateDrawnPitch,
  onSplitBlob,
  onToggleCustomScaleNote,
  onSeek,
  onApplyPresetToBlobs,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const [zoomX, setZoomX] = useState(110); // pixels per second
  const [rowH, setRowH] = useState(14); // pixels per semitone
  const [scrollX, setScrollX] = useState(0);
  const [scrollMidiTop, setScrollMidiTop] = useState(76); // top visible MIDI
  const [rangeSel, setRangeSel] = useState<{ start: number; end: number } | null>(null);
  const [presetMenu, setPresetMenu] = useState<{ x: number; y: number; blobIds: string[] } | null>(null);
  const [hoverTime, setHoverTime] = useState<number | null>(null);
  const [hoverMidi, setHoverMidi] = useState<number | null>(null);

  // Auto-center vertically when switching clips
  useEffect(() => {
    if (clip.blobs.length > 0) {
      const avg =
        clip.blobs.reduce((s, b) => s + b.targetMidi, 0) / clip.blobs.length;
      setScrollMidiTop(Math.min(MAX_MIDI, Math.max(MIN_MIDI + 18, Math.round(avg + 9))));
    }
  }, [clip.id]);

  // Compile live target curve for visualization
  const compiledCurve = useMemo(() => {
    if (!clip.analysis) return null;
    return compileTargetPitchCurve(
      clip.analysis,
      clip.blobs,
      pitchSettings,
      clip.drawnPitch,
    );
  }, [clip.analysis, clip.blobs, clip.drawnPitch, pitchSettings]);

  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<{
    dist: number;
    midX: number;
    midY: number;
    initZoomX: number;
    initRowH: number;
    initScrollX: number;
    initScrollMidiTop: number;
  } | null>(null);
  const longPressRef = useRef<number | null>(null);
  const hoverBucketRef = useRef("");

  const dragStateRef = useRef<
    | {
        mode: "moveBlob";
        startX: number;
        startY: number;
        moved: boolean;
        blobIds: string[];
        initialTargets: Record<string, number>;
        lastAuditionMidi: number | null;
      }
    | {
        mode: "draw";
        points: PitchDrawPoint[];
      }
    | {
        mode: "seek";
      }
    | {
        mode: "range";
        startTime: number;
      }
    | {
        mode: "pan";
        startX: number;
        startY: number;
        initScrollX: number;
        initScrollMidiTop: number;
      }
    | null
  >(null);

  const timeToX = useCallback(
    (t: number) => PIANO_W + (t - scrollX) * zoomX,
    [scrollX, zoomX],
  );
  const xToTime = useCallback(
    (x: number) => scrollX + (x - PIANO_W) / zoomX,
    [scrollX, zoomX],
  );
  const midiToY = useCallback(
    (m: number) => (scrollMidiTop - m) * rowH,
    [rowH, scrollMidiTop],
  );
  const yToMidi = useCallback(
    (y: number) => scrollMidiTop - y / rowH,
    [rowH, scrollMidiTop],
  );

  const findBlobAt = useCallback(
    (time: number, midi: number): PitchBlob | null => {
      // Pixel-based tolerance: at rowH=14 the old 0.68-semitone band was
      // under 10px tall, so notes were hard to grab, especially by touch.
      const midiTol = Math.max(0.68, 13 / rowH);
      const timeTol = Math.max(0.02, 7 / zoomX);
      let best: PitchBlob | null = null;
      let bestScore = Infinity;
      for (const b of clip.blobs) {
        if (time < b.startTime - timeTol || time > b.endTime + timeTol) continue;
        const dm = Math.abs(midi - b.targetMidi);
        if (dm > midiTol) continue;
        const dt =
          time < b.startTime
            ? b.startTime - time
            : time > b.endTime
              ? time - b.endTime
              : 0;
        const score = dm / midiTol + dt / timeTol;
        if (score < bestScore) {
          bestScore = score;
          best = b;
        }
      }
      return best;
    },
    [clip.blobs, rowH, zoomX],
  );

  const maxScrollX = useCallback(() => {
    const cw = containerRef.current?.clientWidth ?? 800;
    const visible = (cw - PIANO_W) / zoomX;
    return Math.max(0, clip.startTime + clip.totalDuration - visible + 0.5);
  }, [clip.startTime, clip.totalDuration, zoomX]);

  const clampScrollX = useCallback(
    (v: number) => Math.max(0, Math.min(maxScrollX(), v)),
    [maxScrollX],
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const midiFloat = yToMidi(y);
    const midiInt = Math.round(midiFloat);

    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointersRef.current.size === 2) {
      // Second finger: cancel whatever the first was doing, start pinch.
      if (longPressRef.current !== null) {
        window.clearTimeout(longPressRef.current);
        longPressRef.current = null;
      }
      dragStateRef.current = null;
      setRangeSel(null);
      const [p1, p2] = [...pointersRef.current.values()];
      pinchRef.current = {
        dist: Math.hypot(p1.x - p2.x, p1.y - p2.y),
        midX: (p1.x + p2.x) / 2,
        midY: (p1.y + p2.y) / 2,
        initZoomX: zoomX,
        initRowH: rowH,
        initScrollX: scrollX,
        initScrollMidiTop: scrollMidiTop,
      };
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    // Clicking piano keyboard on the left
    if (x < PIANO_W) {
      if (e.altKey && onToggleCustomScaleNote) {
        onToggleCustomScaleNote(((midiInt % 12) + 12) % 12);
      } else {
        void audioEngine.playReferenceTone(midiInt, 0.3);
      }
      return;
    }

    // Right-drag: range-select notes, then apply a preset to just that range.
    if (e.button === 2) {
      e.preventDefault();
      setPresetMenu(null);
      const startTime = xToTime(x) - clip.startTime;
      e.currentTarget.setPointerCapture(e.pointerId);
      dragStateRef.current = { mode: "range", startTime };
      setRangeSel({ start: startTime, end: startTime });
      return;
    }

    // 上部ルーラー: クリック & ドラッグで再生位置をシーク（スクラブ）
    if (y < RULER_H && onSeek) {      e.currentTarget.setPointerCapture(e.pointerId);
      dragStateRef.current = { mode: "seek" };
      onSeek(Math.max(0, xToTime(Math.max(PIANO_W, x))));
      return;
    }

    // 再生バー（縦カーソル）を直接掴んでもシークできる。
    // ただしノートの上ではノート操作を優先する（再生位置付近のノートが掴めなかった）。
    if (onSeek && tool === "move") {
      const playX = timeToX(audioEngine.getPlayheadTime());
      const t0 = xToTime(x) - clip.startTime;
      if (Math.abs(x - playX) <= 7 && !findBlobAt(t0, midiFloat)) {
        e.currentTarget.setPointerCapture(e.pointerId);
        dragStateRef.current = { mode: "seek" };
        onSeek(Math.max(0, xToTime(Math.max(PIANO_W, x))));
        return;
      }
    }

    // Middle-mouse or Space/Alt pan
    if (e.button === 1 || e.altKey) {
      e.currentTarget.setPointerCapture(e.pointerId);
      dragStateRef.current = {
        mode: "pan",
        startX: e.clientX,
        startY: e.clientY,
        initScrollX: scrollX,
        initScrollMidiTop: scrollMidiTop,
      };
      return;
    }

    const t = xToTime(x) - clip.startTime;
    const hitBlob = findBlobAt(t, midiFloat);

    if (tool === "split") {
      if (hitBlob) {
        onSplitBlob(hitBlob.id, Math.max(hitBlob.startTime + 0.04, Math.min(hitBlob.endTime - 0.04, t)));
      }
      return;
    }

    if (tool === "reset") {
      if (hitBlob) {
        onUpdateBlobs(
          (blobs) =>
            blobs.map((b) =>
              b.id === hitBlob.id
                ? {
                    ...b,
                    targetMidi: pitchSettings.scaleLock
                      ? snapMidiToScale(
                          b.rawMidi,
                          pitchSettings.keyRoot,
                          pitchSettings.scale,
                          pitchSettings.customNotes,
                        )
                      : Math.round(b.rawMidi),
                    correctionOverride: null,
                    vibratoScaleOverride: null,
                    formantOverride: null,
                    gainDb: 0,
                  }
                : b,
            ),
          true,
        );
        onUpdateDrawnPitch(
          (pts) =>
            pts.filter((p) => p.time < hitBlob.startTime || p.time > hitBlob.endTime),
          true,
        );
      }
      return;
    }

    if (tool === "draw") {
      e.currentTarget.setPointerCapture(e.pointerId);
      const pt = { time: Math.max(0, t), midi: midiFloat };
      dragStateRef.current = { mode: "draw", points: [pt] };
      return;
    }

    // Move / Select tool
    if (hitBlob) {
      const alreadySelected = selectedBlobIds.includes(hitBlob.id);
      let nextIds: string[];
      if (e.shiftKey) {
        nextIds = alreadySelected
          ? selectedBlobIds.filter((id) => id !== hitBlob.id)
          : [...selectedBlobIds, hitBlob.id];
        onSelectBlobs(nextIds);
        // Shift+click on a selected note only deselects; dragging the rest
        // of the selection from that click was a surprise.
        if (alreadySelected) return;
      } else {
        nextIds = alreadySelected ? selectedBlobIds : [hitBlob.id];
        onSelectBlobs(nextIds);
      }

      const initialTargets: Record<string, number> = {};
      for (const b of clip.blobs) {
        if (nextIds.includes(b.id)) initialTargets[b.id] = b.targetMidi;
      }

      e.currentTarget.setPointerCapture(e.pointerId);
      dragStateRef.current = {
        mode: "moveBlob",
        startX: e.clientX,
        startY: e.clientY,
        moved: false,
        blobIds: nextIds,
        initialTargets,
        lastAuditionMidi: Math.round(hitBlob.targetMidi),
      };
      void audioEngine.playReferenceTone(hitBlob.targetMidi, 0.18);
    } else {
      onSelectBlobs([]);
      // Allow dragging empty space to pan horizontally/vertically gently
      e.currentTarget.setPointerCapture(e.pointerId);
      dragStateRef.current = {
        mode: "pan",
        startX: e.clientX,
        startY: e.clientY,
        initScrollX: scrollX,
        initScrollMidiTop: scrollMidiTop,
      };
    }

    // Touch has no right-drag: long-press enters range selection instead.
    if (e.pointerType === "touch" && tool === "move") {
      const startTime = t;
      longPressRef.current = window.setTimeout(() => {
        longPressRef.current = null;
        dragStateRef.current = { mode: "range", startTime };
        setRangeSel({ start: startTime, end: startTime });
        navigator.vibrate?.(15);
      }, 450);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    const t = xToTime(x) - clip.startTime;
    const m = yToMidi(y);
    // Hover state only when the readout actually changes; setting it on
    // every move re-rendered the whole editor at pointer rate.
    const bucket = `${Math.round(m * 2)}:${Math.round(t * 20)}`;
    if (bucket !== hoverBucketRef.current) {
      hoverBucketRef.current = bucket;
      setHoverTime(t);
      setHoverMidi(m);
    }

    if (pointersRef.current.has(e.pointerId)) {
      pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }
    const pinch = pinchRef.current;
    if (pinch && pointersRef.current.size >= 2) {
      const [p1, p2] = [...pointersRef.current.values()];
      const dist = Math.hypot(p1.x - p2.x, p1.y - p2.y);
      const midX = (p1.x + p2.x) / 2;
      const midY = (p1.y + p2.y) / 2;
      const scale = pinch.dist > 0 ? dist / pinch.dist : 1;
      const nextZoom = Math.max(45, Math.min(400, pinch.initZoomX * scale));
      const nextRow = Math.max(11, Math.min(32, pinch.initRowH * scale));
      const anchorX = pinch.midX - rect.left;
      const anchorY = pinch.midY - rect.top;
      const timeAt = pinch.initScrollX + (anchorX - PIANO_W) / pinch.initZoomX;
      const midiAt = pinch.initScrollMidiTop - anchorY / pinch.initRowH;
      setZoomX(nextZoom);
      setRowH(nextRow);
      setScrollX(
        clampScrollX(
          timeAt - (midX - rect.left - PIANO_W) / nextZoom,
        ),
      );
      setScrollMidiTop(
        Math.max(
          MIN_MIDI + 10,
          Math.min(MAX_MIDI, midiAt + (midY - rect.top) / nextRow),
        ),
      );
      return;
    }

    const ds = dragStateRef.current;
    if (
      longPressRef.current !== null &&
      ds &&
      (ds.mode === "moveBlob" || ds.mode === "pan") &&
      Math.hypot(e.clientX - ds.startX, e.clientY - ds.startY) > 10
    ) {
      window.clearTimeout(longPressRef.current);
      longPressRef.current = null;
    }
    if (!ds) {
      // 再生バーの上（または上部ルーラー）では掴んで動かせることを示す
      if (onSeek) {
        const playX = timeToX(audioEngine.getPlayheadTime());
        canvas.style.cursor = Math.abs(x - playX) <= 7 || y < RULER_H ? "col-resize" : "";
      }
      return;
    }

    if (ds.mode === "range") {
      setRangeSel({ start: ds.startTime, end: t });
      return;
    }

    if (ds.mode === "seek") {
      const rect2 = canvasRef.current?.getBoundingClientRect();
      if (!rect2 || !onSeek) return;
      const tx = e.clientX - rect2.left;
      onSeek(Math.max(0, xToTime(Math.max(PIANO_W, tx))));
      return;
    }

    if (ds.mode === "pan") {
      const dx = e.clientX - ds.startX;
      const dy = e.clientY - ds.startY;
      setScrollX(clampScrollX(ds.initScrollX - dx / zoomX));
      setScrollMidiTop(
        Math.max(MIN_MIDI + 10, Math.min(MAX_MIDI, ds.initScrollMidiTop + dy / rowH)),
      );
      return;
    }

    if (ds.mode === "draw") {
      ds.points.push({ time: Math.max(0, t), midi: m });
      onUpdateDrawnPitch((pts) => {
        const minT = Math.min(...ds.points.map((p) => p.time)) - 0.015;
        const maxT = Math.max(...ds.points.map((p) => p.time)) + 0.015;
        const kept = pts.filter((p) => p.time < minT || p.time > maxT);
        return [...kept, ...ds.points];
      }, false);
      return;
    }

    if (ds.mode === "moveBlob") {
      // Dead zone: a plain click must not nudge the note by a few cents.
      if (!ds.moved) {
        if (Math.hypot(e.clientX - ds.startX, e.clientY - ds.startY) < 4) {
          return;
        }
        ds.moved = true;
      }
      const dySemitones = (ds.startY - e.clientY) / rowH;
      const freeCentMode = e.shiftKey || !pitchSettings.scaleLock;

      let leadTarget = ds.lastAuditionMidi;
      onUpdateBlobs(
        (blobs) =>
          blobs.map((b) => {
            if (!ds.blobIds.includes(b.id)) return b;
            const rawNext = ds.initialTargets[b.id] + dySemitones;
            const snapped = freeCentMode
              ? Math.max(MIN_MIDI, Math.min(MAX_MIDI, rawNext))
              : snapMidiToScale(
                  rawNext,
                  pitchSettings.keyRoot,
                  pitchSettings.scale,
                  pitchSettings.customNotes,
                );
            if (b.id === ds.blobIds[0]) leadTarget = snapped;
            return { ...b, targetMidi: snapped };
          }),
        false,
      );

      if (
        leadTarget !== null &&
        Math.round(leadTarget) !== ds.lastAuditionMidi
      ) {
        ds.lastAuditionMidi = Math.round(leadTarget);
        void audioEngine.playReferenceTone(leadTarget, 0.14);
      }
    }
  };

  const cancelDrag = useCallback(() => {
    const ds = dragStateRef.current;
    dragStateRef.current = null;
    if (longPressRef.current !== null) {
      window.clearTimeout(longPressRef.current);
      longPressRef.current = null;
    }
    setRangeSel(null);
    if (ds?.mode === "moveBlob" && ds.moved) {
      onUpdateBlobs(
        (blobs) =>
          blobs.map((b) =>
            ds.blobIds.includes(b.id)
              ? { ...b, targetMidi: ds.initialTargets[b.id] }
              : b,
          ),
        false,
      );
    }
  }, [onUpdateBlobs]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && dragStateRef.current) cancelDrag();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [cancelDrag]);

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size < 2) pinchRef.current = null;
    if (longPressRef.current !== null) {
      window.clearTimeout(longPressRef.current);
      longPressRef.current = null;
    }
    const ds = dragStateRef.current;
    if (!ds) return;
    dragStateRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    if (ds.mode === "range") {
      const canvas = canvasRef.current;
      const rect = canvas?.getBoundingClientRect();
      const endTime = rect
        ? xToTime(e.clientX - rect.left) - clip.startTime
        : ds.startTime;
      const lo = Math.min(ds.startTime, endTime);
      const hi = Math.max(ds.startTime, endTime);
      const hit =
        hi - lo < 0.03
          ? findBlobAt(ds.startTime, yToMidi(rect ? e.clientY - rect.top : 0))
          : null;
      const ids = hit
        ? [hit.id]
        : clip.blobs
            .filter((b) => b.endTime >= lo && b.startTime <= hi)
            .map((b) => b.id);
      setRangeSel(null);
      if (ids.length > 0) {
        onSelectBlobs(ids);
        if (rect && onApplyPresetToBlobs) {
          setPresetMenu({
            x: e.clientX - rect.left,
            y: e.clientY - rect.top,
            blobIds: ids,
          });
        }
      }
      return;
    }
    if (ds.mode === "moveBlob") {
      if (ds.moved) onUpdateBlobs((b) => [...b], true);
    } else if (ds.mode === "draw") {
      onUpdateDrawnPitch((p) => [...p], true);
    }
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    if (x < PIANO_W) return;

    const t = xToTime(x) - clip.startTime;
    const m = yToMidi(y);
    const hit = findBlobAt(t, m);
    if (!hit) return;

    const snapped = snapMidiToScale(
      hit.rawMidi,
      pitchSettings.keyRoot,
      pitchSettings.scale,
      pitchSettings.customNotes,
    );
    onUpdateBlobs(
      (blobs) =>
        blobs.map((b) => (b.id === hit.id ? { ...b, targetMidi: snapped } : b)),
      true,
    );
    void audioEngine.playReferenceTone(snapped, 0.22);
  };

  const handleWheel = (e: WheelEvent) => {
    e.preventDefault();
    const rect = canvasRef.current?.getBoundingClientRect();
    // Normalize line/page deltas to pixels, then scale by amount so
    // trackpads and notched wheels both feel proportional.
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    const dx = e.deltaX * unit;
    const dy = e.deltaY * unit;

    if (e.ctrlKey || e.metaKey) {
      // カーソル下の時刻を固定したまま横方向に拡大縮小
      const factor = Math.exp(-dy * 0.0016);
      const next = Math.max(45, Math.min(400, zoomX * factor));
      if (Math.abs(next - zoomX) < 0.01) return;
      if (rect) {
        const x = e.clientX - rect.left;
        const timeAt = scrollX + (x - PIANO_W) / zoomX;
        setScrollX(clampScrollX(timeAt - (x - PIANO_W) / next));
      }
      setZoomX(next);
      return;
    }

    if (e.altKey) {
      // カーソル下の音程を固定したまま縦方向に拡大縮小
      const factor = Math.exp(-dy * 0.0016);
      const next = Math.max(11, Math.min(32, rowH * factor));
      if (Math.abs(next - rowH) < 0.01) return;
      if (rect) {
        const y = e.clientY - rect.top;
        const midiAt = scrollMidiTop - y / rowH;
        setScrollMidiTop(
          Math.max(MIN_MIDI + 10, Math.min(MAX_MIDI, midiAt + y / next)),
        );
      }
      setRowH(next);
      return;
    }

    if (Math.abs(dx) > Math.abs(dy) || e.shiftKey) {
      const delta = Math.abs(dx) > Math.abs(dy) ? dx : dy;
      setScrollX((s) => clampScrollX(s + delta / zoomX));
      return;
    }

    setScrollMidiTop((top) =>
      Math.max(MIN_MIDI + 10, Math.min(MAX_MIDI, top - dy / rowH)),
    );
  };

  // React の onWheel は passive で登録されるため preventDefault が効かない。
  // canvas へ直接、非 passive のリスナーを付ける。
  const wheelRef = useRef(handleWheel);
  useEffect(() => {
    wheelRef.current = handleWheel;
  });

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => wheelRef.current(e);
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  // Display pitch curve with 1-frame spikes removed; computed once per
  // analysis instead of on every animation frame.
  const drawMidis = useMemo(() => {
    if (!clip.analysis) return [];
    const frames = clip.analysis.frames;
    return frames.map((f, i) => {
      if (!f.voiced || f.midi <= 0) return 0;
      const prev = i > 0 && frames[i - 1].voiced ? frames[i - 1].midi : 0;
      const next =
        i < frames.length - 1 && frames[i + 1].voiced ? frames[i + 1].midi : 0;
      if (prev > 0 && next > 0) {
        const arr = [prev, f.midi, next].sort((x, y) => x - y);
        return arr[1];
      }
      return f.midi;
    });
  }, [clip.analysis]);

  // Render loop at 60fps for crisp live playhead + smooth vector curves.
  // The loop itself is installed once and calls the latest render closure
  // through a ref; re-installing it on every state change (hover, scroll)
  // made dragging stutter.
  const renderRef = useRef<() => void>(() => {});
  useEffect(() => {
    let rafId = 0;
    const loop = () => {
      renderRef.current();
      rafId = requestAnimationFrame(loop);
    };
    rafId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafId);
  }, []);

  useEffect(() => {
    const render = () => {
      const canvas = canvasRef.current;
      const container = containerRef.current;
      if (canvas && container) {
        const w = container.clientWidth;
        const h = container.clientHeight;
        const dpr = window.devicePixelRatio || 1;
        if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
          canvas.width = w * dpr;
          canvas.height = h * dpr;
        }

        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.save();
          ctx.scale(dpr, dpr);

          // 1. Background & MIDI Note Grid Lanes
          ctx.fillStyle = "#141a25";
          ctx.fillRect(0, 0, w, h);

          const topMidi = Math.ceil(scrollMidiTop);
          const bottomMidi = Math.floor(scrollMidiTop - h / rowH);

          for (let m = bottomMidi; m <= topMidi; m++) {
            if (m < MIN_MIDI || m > MAX_MIDI) continue;
            const yTop = midiToY(m + 0.5);
            const pc = ((m % 12) + 12) % 12;
            const inScale = isMidiInScale(
              m,
              pitchSettings.keyRoot,
              pitchSettings.scale,
              pitchSettings.customNotes,
            );
            const isBlack = [1, 3, 6, 8, 10].includes(pc);

            if (!inScale && pitchSettings.scaleLock) {
              ctx.fillStyle = "rgba(14, 19, 28, 0.96)";
            } else if (isBlack) {
              ctx.fillStyle = "#1a2130";
            } else {
              ctx.fillStyle = "#222a3a";
            }
            ctx.fillRect(PIANO_W, yTop, w - PIANO_W, rowH);

            // C-note anchor line
            ctx.strokeStyle =
              pc === 0
                ? "rgba(56, 189, 248, 0.25)"
                : "rgba(148, 163, 184, 0.08)";
            ctx.lineWidth = pc === 0 ? 1.2 : 1;
            ctx.beginPath();
            ctx.moveTo(PIANO_W, yTop + rowH);
            ctx.lineTo(w, yTop + rowH);
            ctx.stroke();

            // Subtle scale center dotted line
            if (inScale) {
              ctx.fillStyle =
                pc === pitchSettings.keyRoot
                  ? "rgba(56, 189, 248, 0.08)"
                  : "rgba(255, 255, 255, 0.015)";
              ctx.fillRect(PIANO_W, yTop, w - PIANO_W, rowH);
            }
          }

          // 2. Beat / Bar Vertical Grid
          const beatSec = 60 / Math.max(40, bpm);
          const startBeat = Math.max(0, Math.floor(scrollX / beatSec));
          const endBeat = Math.ceil((scrollX + (w - PIANO_W) / zoomX) / beatSec);
          for (let b = startBeat; b <= endBeat; b++) {
            const x = timeToX(b * beatSec);
            if (x < PIANO_W) continue;
            const isBar = b % Math.max(1, timeSig) === 0;
            ctx.strokeStyle = isBar
              ? "rgba(148, 163, 184, 0.26)"
              : "rgba(148, 163, 184, 0.08)";
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(x, 0);
            ctx.lineTo(x, h);
            ctx.stroke();

            if (isBar) {
              ctx.fillStyle = "#8b9ab0";
              ctx.font = "600 10px ui-monospace, monospace";
              ctx.fillText(`BAR ${Math.floor(b / timeSig) + 1}`, x + 4, 12);
            }
          }

          // 3. Waveform Backdrop along bottom
          if (clip.analysis && clip.analysis.waveformPeaks.length > 0) {
            const peaks = clip.analysis.waveformPeaks;
            const baseH = h - 22;
            ctx.fillStyle = "rgba(148, 163, 184, 0.14)";
            const bins = peaks.length;
            const binDur = clip.totalDuration / bins;
            for (let i = 0; i < bins; i++) {
              const bx = timeToX(clip.startTime + i * binDur);
              const bw = Math.max(1, binDur * zoomX);
              if (bx + bw < PIANO_W || bx > w) continue;
              const amp = peaks[i] * 34;
              ctx.fillRect(bx, baseH - amp, bw, amp * 1.4);
            }
          }

          // 4. Pitch Blobs (Melodyne-style capsules)
          for (const blob of clip.blobs) {
            const x1 = timeToX(clip.startTime + blob.startTime);
            const x2 = timeToX(clip.startTime + blob.endTime);
            if (x2 < PIANO_W || x1 > w) continue;

            const isSel = selectedBlobIds.includes(blob.id);
            const drawX = Math.max(PIANO_W, x1);
            const drawW = Math.max(4, x2 - drawX);

            // Ghost outline at raw pitch if shifted
            if (Math.abs(blob.targetMidi - blob.rawMidi) > 0.08) {
              const ry = midiToY(blob.rawMidi) - rowH * 0.42;
              ctx.strokeStyle = "rgba(148, 163, 184, 0.35)";
              ctx.setLineDash([3, 3]);
              ctx.lineWidth = 1;
              ctx.beginPath();
              ctx.roundRect(drawX, ry, drawW, rowH * 0.84, 2);
              ctx.stroke();
              ctx.setLineDash([]);
            }

            const cy = midiToY(blob.targetMidi);
            const bh = rowH * 0.88;
            const by = cy - bh * 0.5;

            ctx.fillStyle = isSel
              ? "rgba(56, 189, 248, 0.42)"
              : `${trackColor}44`;
            ctx.strokeStyle = isSel ? "#f8fafc" : trackColor;
            ctx.lineWidth = isSel ? 2 : 1.3;

            ctx.beginPath();
            ctx.roundRect(drawX, by, drawW, bh, 2);
            ctx.fill();
            ctx.stroke();

            // Blob pitch label
            if (drawW > 34) {
              const label = `${midiToName(blob.targetMidi)} ${formatCentsOffset(blob.rawMidi)}`;
              ctx.fillStyle = "#e2e8f0";
              ctx.font = "600 10px system-ui, sans-serif";
              ctx.fillText(label, drawX + 5, by - 4);
            }
          }

          // 4.5 Right-drag range selection overlay
          if (rangeSel) {
            const rx1 = timeToX(clip.startTime + Math.min(rangeSel.start, rangeSel.end));
            const rx2 = timeToX(clip.startTime + Math.max(rangeSel.start, rangeSel.end));
            ctx.fillStyle = "rgba(56, 189, 248, 0.13)";
            ctx.fillRect(rx1, 0, Math.max(1, rx2 - rx1), h);
            ctx.strokeStyle = "#38bdf8";
            ctx.lineWidth = 1;
            ctx.strokeRect(rx1 + 0.5, 0.5, Math.max(1, rx2 - rx1) - 1, h - 1);
          }

          // 5. Raw Pitch Curve (dashed white/slate)
          if (clip.analysis) {
            const frames = clip.analysis.frames;
            ctx.strokeStyle = "rgba(226, 232, 240, 0.42)";
            ctx.lineWidth = 1.4;
            ctx.setLineDash([4, 3]);
            ctx.beginPath();
            let penDown = false;
            for (let fi = 0; fi < frames.length; fi++) {
              const f = frames[fi];
              if (!f.voiced || f.midi <= 0) {
                penDown = false;
                continue;
              }
              const fx = timeToX(clip.startTime + f.time);
              if (fx < PIANO_W - 10 || fx > w + 10) {
                penDown = false;
                continue;
              }
              const fy = midiToY(drawMidis[fi]);
              if (!penDown) {
                ctx.moveTo(fx, fy);
                penDown = true;
              } else {
                ctx.lineTo(fx, fy);
              }
            }
            ctx.stroke();
            ctx.setLineDash([]);
          }

          // 6. Corrected Pitch Curve (bright glowing neon curve!)
          if (clip.analysis && compiledCurve) {
            const frames = clip.analysis.frames;
            ctx.strokeStyle =
              pitchSettings.enabled && !pitchSettings.bypass
                ? "#38bdf8"
                : "#94a3b8";
            ctx.lineWidth = 2.4;
            ctx.shadowColor =
              pitchSettings.enabled && !pitchSettings.bypass
                ? "#38bdf8"
                : "transparent";
            ctx.shadowBlur = 6;
            ctx.beginPath();
            let penDown = false;
            for (let i = 0; i < frames.length; i++) {
              const f = frames[i];
              const tm = compiledCurve.targetMidis[i];
              if (!f.voiced || tm <= 0) {
                penDown = false;
                continue;
              }
              const fx = timeToX(clip.startTime + f.time);
              if (fx < PIANO_W - 10 || fx > w + 10) {
                penDown = false;
                continue;
              }
              const fy = midiToY(tm);
              if (!penDown) {
                ctx.moveTo(fx, fy);
                penDown = true;
              } else {
                ctx.lineTo(fx, fy);
              }
            }
            ctx.stroke();
            ctx.shadowBlur = 0;
          }

          // 7. Split Tool Hover Guide
          if (tool === "split" && hoverTime !== null && hoverMidi !== null) {
            const hit = findBlobAt(hoverTime, hoverMidi);
            if (hit) {
              const sx = timeToX(clip.startTime + hoverTime);
              ctx.strokeStyle = "#f43f5e";
              ctx.lineWidth = 1.6;
              ctx.setLineDash([4, 2]);
              ctx.beginPath();
              ctx.moveTo(sx, midiToY(hit.targetMidi) - rowH);
              ctx.lineTo(sx, midiToY(hit.targetMidi) + rowH);
              ctx.stroke();
              ctx.setLineDash([]);
            }
          }

          // 8. Live Playhead Line
          const playSec = audioEngine.getPlayheadTime();
          const px = timeToX(playSec);
          if (px >= PIANO_W && px <= w) {
            ctx.strokeStyle = "#facc15";
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(px, 0);
            ctx.lineTo(px, h);
            ctx.stroke();
          }

          // 9. Left Piano Roll Keyboard Overlay
          ctx.fillStyle = "#1a2130";
          ctx.fillRect(0, 0, PIANO_W, h);
          for (let m = bottomMidi; m <= topMidi; m++) {
            if (m < MIN_MIDI || m > MAX_MIDI) continue;
            const yTop = midiToY(m + 0.5);
            const pc = ((m % 12) + 12) % 12;
            const isBlack = [1, 3, 6, 8, 10].includes(pc);
            const inScale = isMidiInScale(
              m,
              pitchSettings.keyRoot,
              pitchSettings.scale,
              pitchSettings.customNotes,
            );
            const isHovered =
              hoverMidi !== null && Math.round(hoverMidi) === m;

            ctx.fillStyle = isHovered
              ? "#38bdf8"
              : isBlack
                ? "#0b0f17"
                : "#cbd5e1";
            ctx.fillRect(2, yTop + 0.5, isBlack ? PIANO_W * 0.65 : PIANO_W - 4, rowH - 1);

            if (inScale) {
              ctx.fillStyle =
                pc === pitchSettings.keyRoot ? "#38bdf8" : "#22c55e";
              ctx.beginPath();
              ctx.arc(PIANO_W - 8, yTop + rowH * 0.5, 2.5, 0, Math.PI * 2);
              ctx.fill();
            }

            if (pc === 0 || isHovered) {
              ctx.fillStyle = isBlack && !isHovered ? "#e2e8f0" : "#0f172a";
              ctx.font = "700 9px ui-monospace, monospace";
              ctx.fillText(
                `${NOTE_NAMES[pc]}${Math.floor(m / 12) - 1}`,
                5,
                yTop + rowH * 0.72,
              );
            }
          }

          ctx.strokeStyle = "#33405a";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(PIANO_W, 0);
          ctx.lineTo(PIANO_W, h);
          ctx.stroke();

          ctx.restore();
        }
      }

    };
    renderRef.current = render;
  }, [
    bpm,
    clip,
    compiledCurve,
    drawMidis,
    findBlobAt,
    hoverMidi,
    hoverTime,
    midiToY,
    pitchSettings,
    rangeSel,
    rowH,
    scrollMidiTop,
    scrollX,
    selectedBlobIds,
    timeSig,
    timeToX,
    tool,
    trackColor,
    zoomX,
  ]);

  return (
    <div className="pitch-canvas-shell">
      {/* Top-right Canvas Legend & Live Cursor Readout */}
      <div className="pitch-canvas-hud">
        <span className="hud-legend">
          <i className="legend-dash" /> 原音
        </span>
        <span className="hud-legend">
          <i className="legend-solid" /> 補正後
        </span>
        {hoverMidi !== null && (
          <span className="hud-note">
            {midiToName(hoverMidi)} {formatCentsOffset(hoverMidi)}
          </span>
        )}
      </div>

      <div className="pitch-canvas-overlay-zoom">
        {clip.totalDuration > 3 && (
          <input
            type="range"
            className="pitch-scroll-slider"
            min={0}
            max={Math.max(1, clip.startTime + clip.totalDuration - 2)}
            step={0.05}
            value={Math.min(scrollX, Math.max(1, clip.startTime + clip.totalDuration - 2))}
            onChange={(e) => setScrollX(Number(e.target.value))}
            title="横スクロール位置"
          />
        )}
        <button
          type="button"
          className="mini-btn"
          onClick={() => {
            const cw = containerRef.current?.clientWidth ?? 800;
            const fitZoom = Math.max(45, Math.min(260, (cw - PIANO_W - 24) / Math.max(2, clip.totalDuration)));
            setZoomX(fitZoom);
            setScrollX(Math.max(0, clip.startTime - 0.1));
          }}
          title="クリップ全体を表示"
        >
          Fit
        </button>
        <button
          type="button"
          className="mini-btn"
          onClick={() => {
            const cw = containerRef.current?.clientWidth ?? 800;
            const cx = PIANO_W + (cw - PIANO_W) / 2;
            const next = Math.min(400, zoomX * 1.25);
            const timeAt = scrollX + (cx - PIANO_W) / zoomX;
            setScrollX(clampScrollX(timeAt - (cx - PIANO_W) / next));
            setZoomX(next);
          }}
          title="横ズームイン"
        >
          H+
        </button>
        <button
          type="button"
          className="mini-btn"
          onClick={() => {
            const cw = containerRef.current?.clientWidth ?? 800;
            const cx = PIANO_W + (cw - PIANO_W) / 2;
            const next = Math.max(45, zoomX * 0.8);
            const timeAt = scrollX + (cx - PIANO_W) / zoomX;
            setScrollX(clampScrollX(timeAt - (cx - PIANO_W) / next));
            setZoomX(next);
          }}
          title="横ズームアウト"
        >
          H-
        </button>
        <button
          type="button"
          className="mini-btn"
          onClick={() => {
            const ch = containerRef.current?.clientHeight ?? 400;
            const next = Math.min(32, rowH + 3);
            const midiAt = scrollMidiTop - ch / 2 / rowH;
            setScrollMidiTop(Math.max(MIN_MIDI + 10, Math.min(MAX_MIDI, midiAt + ch / 2 / next)));
            setRowH(next);
          }}
          title="縦ズームイン"
        >
          V+
        </button>
        <button
          type="button"
          className="mini-btn"
          onClick={() => {
            const ch = containerRef.current?.clientHeight ?? 400;
            const next = Math.max(11, rowH - 3);
            const midiAt = scrollMidiTop - ch / 2 / rowH;
            setScrollMidiTop(Math.max(MIN_MIDI + 10, Math.min(MAX_MIDI, midiAt + ch / 2 / next)));
            setRowH(next);
          }}
          title="縦ズームアウト"
        >
          V-
        </button>
      </div>
      <div ref={containerRef} className="pitch-canvas-container">
        <canvas
          ref={canvasRef}
          className={`pitch-canvas tool-${tool}`}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={() => {
            pointersRef.current.clear();
            pinchRef.current = null;
            cancelDrag();
          }}
          tabIndex={0}
          aria-label="ピッチ編集キャンバス。ノートを上下ドラッグで音程変更、右ドラッグまたは長押しで範囲選択、二本指でズーム" 
          onDoubleClick={handleDoubleClick}
          onContextMenu={(e) => e.preventDefault()}
          onPointerLeave={() => {
            setHoverTime(null);
            setHoverMidi(null);
          }}
        />
      </div>

      {presetMenu && onApplyPresetToBlobs && (
        <>
          <div
            className="range-menu-backdrop"
            onPointerDown={() => setPresetMenu(null)}
          />
          <div
            className="range-preset-menu"
            style={{
              left: Math.max(4, Math.min(presetMenu.x, (containerRef.current?.clientWidth ?? 400) - 220)),
              top: Math.max(4, Math.min(presetMenu.y, (containerRef.current?.clientHeight ?? 300) - 320)),
            }}
            role="menu"
            aria-label="選択範囲にプリセットを適用"
          >
            <div className="range-preset-head">
              選択した{presetMenu.blobIds.length}ノートに適用
            </div>
            {PITCH_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                className="range-preset-item"
                title={p.desc}
                onClick={() => {
                  onApplyPresetToBlobs(presetMenu.blobIds, p.id);
                  setPresetMenu(null);
                }}
              >
                {p.label}
              </button>
            ))}
            <button
              type="button"
              className="range-preset-item danger"
              onClick={() => {
                onApplyPresetToBlobs(presetMenu.blobIds, "reset");
                setPresetMenu(null);
              }}
            >
              範囲の補正を解除
            </button>
          </div>
        </>
      )}
    </div>
  );
};
