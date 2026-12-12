/**
 * feedback.ts
 * 画面のどこからでも呼べる通知・進捗の小さなバス。
 * ストア（Reactフック外）からも呼べるように、状態はモジュール内で持つ。
 */

export type ToastKind = "info" | "success" | "warn" | "error";

export interface FeedbackToast {
  id: number;
  kind: ToastKind;
  title?: string;
  message: string;
}

export interface FeedbackProgress {
  label: string;
  /** 0..1 / null は不定（スピナーのみ） */
  value: number | null;
  /** 実測の経過時間表示に使う開始時刻 */
  startedAt: number;
}

const MAX_TOASTS = 4;

let toasts: FeedbackToast[] = [];
let progress: FeedbackProgress | null = null;
let seq = 0;
let lastSignature = "";
let lastAt = 0;

const listeners = new Set<() => void>();
function emit() {
  listeners.forEach((fn) => fn());
}

export function subscribeFeedback(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export const getToasts = () => toasts;
export const getProgress = () => progress;

export function dismissToast(id: number) {
  toasts = toasts.filter((t) => t.id !== id);
  emit();
}

export function notify(kind: ToastKind, message: string, title?: string): number {
  const signature = `${kind}|${title ?? ""}|${message}`;
  const now = Date.now();
  // 連打や同じエラーの多重表示を抑制
  if (signature === lastSignature && now - lastAt < 1500) return -1;
  lastSignature = signature;
  lastAt = now;

  const id = ++seq;
  toasts = [...toasts, { id, kind, message, title }].slice(-MAX_TOASTS);
  emit();
  window.setTimeout(() => dismissToast(id), kind === "error" ? 9000 : 4800);
  return id;
}

export function clearToasts() {
  toasts = [];
  emit();
}

export function setProgress(label: string, value: number | null = null) {
  progress = {
    label,
    value,
    startedAt: progress?.startedAt ?? Date.now(),
  };
  emit();
}

export function updateProgress(value: number, label?: string) {
  if (!progress) return;
  progress = { ...progress, label: label ?? progress.label, value };
  emit();
}

export function clearProgress() {
  if (!progress) return;
  progress = null;
  emit();
}

/* ------------------------------------------------------------------
   エラーを「ユーザーの言葉」に翻訳する
   ------------------------------------------------------------------ */

export interface FriendlyError {
  title: string;
  message: string;
}

function errName(err: unknown): string {
  return typeof DOMException !== "undefined" && err instanceof DOMException
    ? err.name
    : "";
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err ?? "");
}

export function friendlyMicError(err: unknown): FriendlyError {
  const name = errName(err);

  if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") {
    return {
      title: "マイクが許可されていません",
      message:
        "アドレスバー左の鍵アイコン →「マイク」を「許可」にして、ページを再読み込みしてください。",
    };
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError" || name === "OverconstrainedError") {
    return {
      title: "マイクが見つかりません",
      message:
        "マイクが接続されているか確認してください。内蔵マイクが無い場合は外付けマイクを接続してから再試行してください。",
    };
  }
  if (name === "NotReadableError" || name === "TrackStartError" || name === "AbortError") {
    return {
      title: "マイクを使用できません",
      message:
        "他のアプリ（ビデオ会議・配信ソフトなど）がマイクを使用中の可能性があります。閉じてから再試行してください。",
    };
  }

  const raw = errText(err);
  return {
    title: "録音を開始できませんでした",
    message: raw || "原因不明のエラーです。ページを再読み込みしてお試しください。",
  };
}

export function friendlyAudioError(fileName: string, err: unknown): FriendlyError {
  const name = errName(err);
  const raw = errText(err);

  if (
    name === "EncodingError" ||
    name === "NotSupportedError" ||
    /decode|unable to decode|unsupported/i.test(raw)
  ) {
    return {
      title: `「${fileName}」を読み込めません`,
      message:
        "この形式は解析できませんでした。WAV か MP3 に変換すると確実です。ファイルが壊れていないかも確認してください。",
    };
  }

  return {
    title: `「${fileName}」の読み込みに失敗しました`,
    message: raw || "対応していない形式か、ファイルが壊れている可能性があります。",
  };
}

export function friendlyExportError(err: unknown): FriendlyError {
  const raw = errText(err);
  return {
    title: "WAV書き出しに失敗しました",
    message:
      raw ||
      "メモリ不足か、書き出し範囲が長すぎる可能性があります。ループ範囲を短くして再試行してください。",
  };
}
