# HanautAI Mix Studio

ピッチ補正（Melodyne / Auto-Tune風）からビジュアルエフェクト（FFT EQ、コンプ、サチュレーション、ダブラー、空間XYパッド、マスターバス）までを直感的に操作できる、ブラウザ完結型のマルチトラックオーディオミキサーです。

## 主な機能

- **直感的ピッチ補正 (Pitch Studio)**
  - FFT高速YINピッチ検出 + 音符ブロブ自動セグメンテーション + キー・スケール自動判定
  - リアルタイム・ドラッグ音程補正、しゃくり分割（Split）、手描きカーブ（Draw）、スケール吸着
  - TD-PSOLA + 独立フォルマントシフト（-12〜+12半音）による高音質かつ自然な声質・音程補正
  - `Before / After` ワンクリック聴き比べ、ハモリ自動生成（+3度/+5度）
- **ビジュアル・エフェクトラック (Visual FX Rack)**
  - **4-Band EQ**: リアルタイムFFTスペクトラムを見ながらポイントを直接ドラッグ
  - **Comp & De-Esser**: 入出力カーブ＆リアルタイムGRメーター、ワンノブ簡単コンプ搭載
  - **Saturation**: 真空管 / テープ / エキサイター / Lo-Fi モードの波形可視化
  - **Doubler / Modulation**: ステレオ広がりを視覚的に調整
  - **Space XYパッド**: 1つの2Dパッドでリバーブ深さ × テンポ同期ディレイ量を操作
  - **信号順入替**: モジュールの接続順（例: EQ→COMP ↔ COMP→EQ）をボタンひとつで変更可能
- **プロ仕様ミキサーコンソール**
  - 各チャンネルのトリム、位相反転(`Ø`)、Send A/B、パン、M/S/R、dBフェーダー、ステレオPeak/RMSメーター
  - Master Bus（3-Band EQ、グルーコンプ、ステレオ幅、モノラルチェック、リミッター）
- **マルチトラック録音＆高品質WAV書き出し**
  - AudioWorkletによる低遅延マイクPCM録音（ライブチューナー & 任意ライブ補正モニター対応）
  - オーディオファイル（WAV / MP3 / OGG / FLAC等）のドラッグ＆ドロップ取り込み
  - `OfflineAudioContext` による全トラック・エフェクト込みWAVミックスダウン書き出し

## ローカル起動 & テスト

```sh
npm install
npm start       # http://localhost:5173 で開発サーバー起動
npm test        # DSP / 理論 / オーディオ変換のユニットテストを実行
npm run build   # TypeScript型チェック + 本番ビルド
```

## AIエージェント接続（MCP）

HanautAIはMCP（Model Context Protocol）サーバーとしても動きます。Claude CodeやCodexなどのAIエージェントが、ブラウザで開いているプロジェクトを解析・編集でき、変更は画面に即反映されて「元に戻す」1回で取り消せます。人間は従来UIでそのまま微調整を続けられます。

### 接続手順

1. HanautAIを開き、上部の「AI接続」ボタンから接続パネルを開く
2. 「接続トークンを発行して有効化」を押す（タブを開いている間だけ接続が有効）
3. パネルに表示される設定スニペット（汎用JSON / Claude Code / Codex）をエージェント側へ登録する
4. エージェントからツールが呼べるようになる。操作ログはパネルに表示される

エンドポイントは `https://hanautai.mct-official.com/mcp`（Streamable HTTP）。認証は `Authorization: Bearer <接続トークン>` ヘッダのみで、トークンをURLに入れる方式は使っていません。

### ツール一覧（37件）

- 読む: `get_project_overview` / `get_track` / `analyze_audio`（ピッチ偏差・キー・テンポ・RMS/peak/crest・帯域エネルギー・無音/クリップ率）/ `list_notes` / `list_presets` / `analyze_tempo`
- ノート編集: `edit_notes`（一括移調・セント調整・スケール吸着・補正率/ビブラート/フォルマント/ゲイン上書き・分割・リセット）
- 設定: `set_pitch_settings` / `set_track_mixer` / `set_track_fx`（EQ/comp/sat/mod/順序の部分更新）/ `set_space_and_master` / `set_project` / `apply_preset`
- 生成・自動化: `create_harmony_track` / `add_track` / `auto_mix` / `detect_key` / `stretch_clip_to_tempo`
- 参照ノート: `apply_reference_notes` / `create_harmony_from_reference`（下記）
- 操作: `select_and_view` / `transport`（再生・停止・シーク）/ `undo` / `redo` / `apply_batch`（複数操作を原子的に適用しundo1回分）/ `delete_track` / `delete_clip`（`confirm:true` 必須）
- 仕上げ・編集（2026-12-30追加）: `align_to_guide`（ガイド整列）/ `set_cleanup`（ゲート・ブレス・ノイズ）/ `set_automation`（音量/パン/センド）/ `create_harmony_voices`（複数声・コード指定・コーラス増殖）/ `split_clip` / `set_clip_fades` / `select_take`（コンピング）/ `measure_loudness`（LUFS/TP）/ `apply_mastering` / `export_midi_notes`。`edit_notes` はタイミング移動・伸縮・歯擦音ゲインにも対応

### 追加機能（2026-12-30、DAW/プラグイン調査の上位機能）

- ノート単位タイミング編集（移動/伸縮）＋ガイドトラック自動整列
- テイク/コンピング、パンチイン/ループ録音、カウントイン
- オートメーション（音量/パン/センド、再生・書き出し反映）
- クリーンアップ（ゲート/ブレス低減/ノイズ低減/無音ゲート）
- ハモリ強化（上下一括・4声・コード指定・コーラス増殖）
- LUFS/TP測定、正規化書き出し、MP3書き出し（WebCodecs対応ブラウザ）、ステム一括書き出し
- AIマスタリング（プロファイル/リファレンス音源マッチング）
- クリップ分割/クロスフェード、プロジェクト自動保存（IndexedDB）
- Audio-to-MIDI書き出し、歯擦音分離編集、Flex-Tune
- ステム分離（Phase 2）はモデル容量・ライセンス検証が別途必要なため未実装

### セキュリティ

- 接続トークンは秘密情報です。知っている人はプロジェクトを編集・削除できます（削除もundoで復元可能）。漏れたらパネルで再発行してください。旧トークンは即時失効し、接続中のタブも切断されます。
- 音声PCMはブラウザの外へ出ません。エージェントへ返るのは統計とノート情報だけです。
- 中継用Durable Objectはルーム中継のみで、音声・プロジェクトを保存しません（保存するのは有効/無効/失効の状態だけ）。
- 複数タブを開いている場合は最後に接続したタブが操作対象になります。パネルに表示されます。
- 接続を無効化するとエージェントは即座に使えなくなります（待ち行列の未実行編集も破棄されます）。録音中は読み取りと画面選択以外のエージェント操作を拒否します。
- エンドポイントにはIP単位のレート制限があり、無料枠を超える前に429で止まります。使われていないルームは自動削除されます（失効済みトークンの記録だけは復活防止のため保持）。

### 最終目標への道筋（原曲分離 → 自動ピッチ補正）

最終的には、原曲からボーカル・ハモリを分離し、それに合わせて自動ピッチ補正できるようにするのが目標です。

- **Phase 1（今回実装済み）**: エージェントが外部（ローカルのDemucs/UVR等）で原曲を分離・採譜し、参照ノート列 `[{startTime, endTime, midi, confidence?}]` を `apply_reference_notes` で投入する。時間対応付け（既定はクリップと同一タイムラインの等倍＋最大重なり。伸縮が要る場合のみ `timeScale` に倍率か `"proportional"` を明示し、`timeOffsetSec` でずらす。採用する音高は各ノートに最も近いオクターブへ折り返し、ハモリはリードとの差から全体で1つのオクターブオフセットを決める）でtargetMidiが設定され、`dryRun` で一致数と補正前後の平均/最大セント偏差を確認してから適用できる。ハモリは `create_harmony_from_reference` で参照ノート列に合わせたハモリトラックを新規作成できる（単なる平行移動ではない。参照のない区間のノートは無音化される）。
- **Phase 2（未実装）**: ブラウザ内分離（ONNX Runtime Web / WebGPU）。モデル容量・ライセンス・実行速度の検証が必要。
- **Phase 3（未実装）**: 原曲をドロップ → 分離 → 採譜 → 自動補正・ハモリ生成までをワンクリック化。

分離そのものはまだ内蔵していません。Phase 1の経路で、エージェント側の分離結果をそのまま補正へつなげられます。

### ローカル検証

```sh
npm run build
npx wrangler dev --port 8787   # 別ターミナル
npm run verify:mcp             # 認証・initialize・tools/list・タブ中継・失効の実往復チェック
```
