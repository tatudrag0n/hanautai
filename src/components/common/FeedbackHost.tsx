import React, { useEffect, useState, useSyncExternalStore } from "react";
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from "lucide-react";
import {
  dismissToast,
  getProgress,
  getToasts,
  subscribeFeedback,
} from "../../ui/feedback";

const ICONS = {
  info: Info,
  success: CheckCircle2,
  warn: AlertTriangle,
  error: XCircle,
} as const;

/**
 * 画面右下に出す通知と進捗。
 * 書き出しのような待ち時間の長い処理でも操作を止めない。
 */
export const FeedbackHost: React.FC = () => {
  const toasts = useSyncExternalStore(subscribeFeedback, getToasts, getToasts);
  const progress = useSyncExternalStore(subscribeFeedback, getProgress, getProgress);
  const [, setTick] = useState(0);

  // 経過時間を実測して表示する（OfflineAudioContext は一括レンダリングのため分割不可）
  useEffect(() => {
    if (!progress) return;
    const id = window.setInterval(() => setTick((n) => n + 1), 200);
    return () => window.clearInterval(id);
  }, [progress]);

  const elapsedSec = progress
    ? Math.max(0, Date.now() - progress.startedAt) / 1000
    : 0;

  return (
    <div className="fb-stack">
      {progress && (
        <div className="fb-progress" role="status" aria-live="polite">
          <div className="fb-progress-head">
            <span className="fb-spinner" aria-hidden="true" />
            <span className="fb-progress-label">{progress.label}</span>
            <span className="fb-progress-time">{elapsedSec.toFixed(1)}s</span>
            {typeof progress.value === "number" && (
              <span className="fb-progress-pct">
                {Math.round(Math.min(1, Math.max(0, progress.value)) * 100)}%
              </span>
            )}
          </div>
          <div
            className={`fb-bar${progress.value === null ? " is-indeterminate" : ""}`}
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={
              typeof progress.value === "number"
                ? Math.round(progress.value * 100)
                : undefined
            }
          >
            <i
              style={
                typeof progress.value === "number"
                  ? { width: `${Math.round(progress.value * 100)}%` }
                  : undefined
              }
            />
          </div>
        </div>
      )}

      {toasts.map((t) => {
        const Icon = ICONS[t.kind];
        return (
          <div
            key={t.id}
            className={`fb-toast fb-toast--${t.kind}`}
            role={t.kind === "error" ? "alert" : "status"}
          >
            <span className="fb-toast-ico" aria-hidden="true">
              <Icon size={16} />
            </span>
            <div className="fb-toast-body">
              {t.title && <strong>{t.title}</strong>}
              <p>{t.message}</p>
            </div>
            <button
              type="button"
              className="fb-toast-x"
              onClick={() => dismissToast(t.id)}
              aria-label="閉じる"
            >
              <X size={13} />
            </button>
          </div>
        );
      })}
    </div>
  );
};
