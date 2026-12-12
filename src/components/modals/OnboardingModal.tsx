import React, { useRef } from "react";
import { HelpCircle, Mic, Music, Upload, X } from "lucide-react";

interface OnboardingModalProps {
  onClose: () => void;
  onImportFiles: (files: File[]) => void;
  onStartRecord: () => void;
  onLoadDemo: () => void;
  onOpenHelp: () => void;
}

const AUDIO_RE = /\.(wav|mp3|ogg|oga|flac|m4a|aac|webm)$/i;

/**
 * 初回起動時のゼロステート。
 * 「何をすればいいか」を3択だけに絞り、デモ曲が入っていることも明示する。
 */
export const OnboardingModal: React.FC<OnboardingModalProps> = ({
  onClose,
  onImportFiles,
  onStartRecord,
  onLoadDemo,
  onOpenHelp,
}) => {
  const fileRef = useRef<HTMLInputElement>(null);

  const pick = (list: FileList | null) => {
    if (!list || list.length === 0) return;
    const files = Array.from(list).filter(
      (f) => f.type.startsWith("audio/") || AUDIO_RE.test(f.name),
    );
    if (files.length === 0) return;
    onImportFiles(files);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card onboard-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboard-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <h3 id="onboard-title">はじめての HanautAI Mix Studio</h3>
          <button type="button" className="t-btn" onClick={onClose} aria-label="閉じる">
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          <p className="onboard-eyebrow">音を入れる → 整える → 書き出す</p>
          <h4 className="onboard-title">声を、整った音に。</h4>
          <p className="onboard-lead">
            音源を入れるかマイクで歌うだけ。ピッチ補正・音量バランス・WAV書き出しまで、この画面で完結します。
            いまはデモ曲が読み込まれています。自分の音源を入れると置き換わります。
          </p>

          <div className="onboard-grid">
            <button
              type="button"
              className="onboard-action"
              onClick={() => fileRef.current?.click()}
            >
              <span className="onboard-ico">
                <Upload size={18} />
              </span>
              <span className="onboard-body">
                <strong>音源を読み込む</strong>
                <small>WAV / MP3 / OGG / FLAC。画面へのドラッグ＆ドロップでも入れられます。</small>
              </span>
            </button>

            <button type="button" className="onboard-action" onClick={onStartRecord}>
              <span className="onboard-ico onboard-ico--rec">
                <Mic size={18} />
              </span>
              <span className="onboard-body">
                <strong>マイクで録音する</strong>
                <small>ヘッドホン併用がおすすめ。録音した声にあとからピッチ補正をかけられます。</small>
              </span>
            </button>

            <button type="button" className="onboard-action" onClick={onLoadDemo}>
              <span className="onboard-ico">
                <Music size={18} />
              </span>
              <span className="onboard-body">
                <strong>デモ曲で試す</strong>
                <small>「第九」のデモを再生して、操作の流れを確認できます。</small>
              </span>
            </button>
          </div>

          <div className="onboard-foot">
            <button type="button" className="onboard-help" onClick={onOpenHelp}>
              <HelpCircle size={14} /> キーボード操作と使い方
            </button>
            <button type="button" className="t-btn" onClick={onClose}>
              あとで
            </button>
          </div>

          <p className="onboard-note">
            「かんたん」モードでは、プリセットを選ぶだけで整います。ノートを1つずつ直したいときは「詳細」に切り替えてください。
          </p>
        </div>

        <input
          ref={fileRef}
          type="file"
          accept="audio/*,.wav,.mp3,.ogg,.flac,.m4a,.aac"
          multiple
          hidden
          onChange={(e) => {
            pick(e.target.files);
            e.target.value = "";
          }}
        />
      </div>
    </div>
  );
};
