import React from "react";
import { X } from "lucide-react";

interface CreditsModalProps {
  onClose: () => void;
}

const RUNTIME_OSS: Array<{ name: string; license: string; role: string }> = [
  { name: "React / React DOM", license: "MIT", role: "UIフレームワーク" },
  { name: "Lucide (lucide-react)", license: "ISC", role: "アイコン" },
];

const BUILD_OSS: Array<{ name: string; license: string; role: string }> = [
  { name: "Vite", license: "MIT", role: "ビルドツール" },
  { name: "@vitejs/plugin-react", license: "MIT", role: "ビルドプラグイン" },
  { name: "TypeScript", license: "Apache-2.0", role: "言語・型検査" },
  { name: "Vitest", license: "MIT", role: "テスト" },
];

export const CreditsModal: React.FC<CreditsModalProps> = ({ onClose }) => {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>クレジット — 使用オープンソースと方針</h3>
          <button type="button" className="t-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          <div className="guide-section">
            <h4>実行時に使うOSS</h4>
            <ul className="credits-list">
              {RUNTIME_OSS.map((o) => (
                <li key={o.name}>
                  <strong>{o.name}</strong>
                  <span className="credits-license">{o.license} License</span>
                  <span>{o.role}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="guide-section">
            <h4>開発・ビルドに使うOSS</h4>
            <ul className="credits-list">
              {BUILD_OSS.map((o) => (
                <li key={o.name}>
                  <strong>{o.name}</strong>
                  <span className="credits-license">{o.license} License</span>
                  <span>{o.role}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="guide-section">
            <h4>自前実装について</h4>
            <ul>
              <li>
                ピッチ検出・ピッチ補正・タイムストレッチ（WSOLA）・テンポ解析・ミキサー/エフェクトのDSPは、
                Web Audio API の上に自前で実装しています（OSSコードのコピーは含みません）。
              </li>
            </ul>
          </div>

          <div className="guide-section">
            <h4>ライセンスと特許の方針</h4>
            <ul>
              <li>
                取り込むOSSは <strong>MIT / Apache-2.0 / BSD / ISC</strong> など
                許容的（パーミッシブ）ライセンスのものに限ります。GPL / AGPL 系は組み込みません。
              </li>
              <li>
                特許リスクを避けるため、音声の書き出しは非圧縮の <strong>WAVのみ</strong> とし、
                特許が関係するコーデックのエンコーダは採用しません。
              </li>
              <li>各OSSの著作権表示とライセンス条件は、それぞれの配布物に従います。</li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
};
