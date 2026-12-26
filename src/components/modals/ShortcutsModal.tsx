import React from "react";
import { X } from "lucide-react";

interface ShortcutsModalProps {
  onClose: () => void;
}

export const ShortcutsModal: React.FC<ShortcutsModalProps> = ({ onClose }) => {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>HanautAI Mix Studio — クイック操作ガイド</h3>
          <button type="button" className="t-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          <div className="guide-grid">
            <div className="guide-section">
              <h4>1. 直感ピッチ補正 (Pitch Studio)</h4>
              <ul>
                <li><strong>ノート移動:</strong> ノートブロックを上下ドラッグで音程を修正</li>
                <li><strong>セント微調整:</strong> <code>Shift</code> を押しながらドラッグで滑らかに調整</li>
                <li><strong>スケール吸着:</strong> ノートをダブルクリックでキー音階に即スナップ</li>
                <li><strong>しゃくり分割:</strong> 「分割」ツールでノートの途中をクリックして切り分け</li>
                <li><strong>範囲プリセット:</strong> 右ドラッグで範囲選択 → メニューから選ぶとその範囲のノートだけにプリセット適用。右クリック単体は1ノートだけ。ノート選択中に上部のプリセットを押しても範囲だけに適用されます。タッチでは長押ししてからドラッグ</li>
                <li><strong>タッチ操作:</strong> 二本指ピンチで拡大縮小と移動、空きスペースのドラッグでスクロール。ドラッグ中に <code>Esc</code> で取り消し</li>
                <li><strong>複数選択:</strong> <code>Shift</code>+クリックで追加選択、<code>Ctrl/Cmd + A</code> で全ノート選択</li>
                <li><strong>Before/After聴き比べ:</strong> 左上の「ON/OFF」ボタンで原音と瞬時比較</li>
                <li><strong>自動ハモリ:</strong> 「+ ハモリ生成」で3度/5度上のハモリトラックを即作成</li>
                <li><strong>拡大縮小:</strong> <code>Ctrl/⌘ + ホイール</code> でカーソル位置を基準に横ズーム、<code>Alt + ホイール</code> で縦ズーム、<code>Shift + ホイール</code> で横スクロール</li>
              </ul>
            </div>

            <div className="guide-section">
              <h4>2. Visual FX Rack & ミキサー</h4>
              <ul>
                <li><strong>Visual EQ:</strong> リアルタイムFFTスペクトラムを見ながらポイントを直接ドラッグ</li>
                <li><strong>信号順入替:</strong> エフェクト上部の <code>← / →</code> で接続順を自由に変更</li>
                <li><strong>空間XYパッド:</strong> 1つのパッドでリバーブ深さ(縦) × ディレイ量(横)を調整</li>
                <li><strong>チャンネルノブ:</strong> 上下ドラッグで調整 / <code>Shift</code>で微調整 / ダブルクリックで初期値</li>
                <li><strong>音声取り込み:</strong> タイムラインへ WAV / MP3 / OGG ファイルをドラッグ＆ドロップ</li>
                <li><strong>ミキサー非表示:</strong> <code>V</code>キーまたは右上のボタンで音量フェーダーを隠してピッチ編集を広く使えます。上部の「ミキサー」タブで全画面表示</li>
              </ul>
            </div>
          </div>

          <div className="shortcuts-list">
            <h4>キーボードショートカット</h4>
            <div className="shortcut-pills">
              <span><code>Space</code> 再生 / 一時停止</span>
              <span><code>R</code> マイク録音開始 / 停止</span>
              <span><code>M</code> 選択トラック ミュート</span>
              <span><code>S</code> 選択トラック ソロ</span>
              <span><code>L</code> ループ再生 ON / OFF</span>
              <span><code>A</code> 原音 / 補正後の即時比較</span>
              <span><code>[</code> / <code>]</code> 前 / 次のトラックへ</span>
              <span><code>1</code> / <code>2</code> / <code>3</code> ピッチ / エフェクト / タイムライン</span>
              <span><code>Home</code> 先頭に戻る</span>
              <span><code>Delete</code> 選択中のクリップを削除</span>
              <span><code>Cmd/Ctrl + Z</code> 元に戻す (Undo)</span>
              <span><code>Cmd/Ctrl + Shift + Z</code> やり直す (Redo)</span>
              <span><code>Cmd/Ctrl + S</code> プロジェクトを保存</span>
              <span><code>?</code> このガイドを開く</span>
              <span><code>Esc</code> ダイアログを閉じる / ノート選択を解除</span>
              <span><code>V</code> ミキサー表示 / 非表示</span>
              <span><code>←</code> / <code>→</code> 再生位置を5秒移動（Shiftで1秒）</span>
              <span><code>Q</code> / <code>W</code> / <code>E</code> / <code>T</code> ピッチツール切替（移動 / 分割 / 手描き / リセット）</span>
              <span><code>Ctrl/Cmd + A</code> 全ノート選択</span>
              <span><code>↑</code> / <code>↓</code> 選択ノートを±1半音（Shiftで±10セント）</span>
              <span><code>0</code> 選択ノートの範囲プリセットを解除</span>
            </div>
            <p className="hs-kbd-note">
              入力欄にカーソルがあるときは、ショートカットは反応しません（誤操作防止）。
            </p>
          </div>

          <div className="hs-tips">
            <h4>うまくいかないとき</h4>
            <ul>
              <li>
                <strong>マイクが使えない</strong> — アドレスバー左の鍵アイコンから「マイク」を許可し、
                ページを再読み込みしてください。録音ボタンはヘッドホン併用がおすすめです。
              </li>
              <li>
                <strong>音源が読み込めない</strong> — WAV / MP3 / OGG / FLAC / M4A に対応しています。
                読み込めない場合は WAV に変換すると確実です。
              </li>
              <li>
                <strong>音が鳴らない</strong> — ブラウザの仕様で、最初のクリックまでは音声が開始されません。
                「再生」を一度押すと有効になります。
              </li>
              <li>
                <strong>操作を戻したい</strong> — 失敗しても <code>Cmd/Ctrl + Z</code> で戻せます。
                大きな操作の前後は自動で履歴に残ります。
              </li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
};
