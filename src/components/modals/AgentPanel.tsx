import React, { useState } from "react";
import { Bot, Check, Copy, Eye, EyeOff, RefreshCw, X } from "lucide-react";
import {
  mcpConfigSnippets,
  type AgentConnection,
} from "../../agent/useAgentConnection";

interface AgentPanelProps {
  connection: AgentConnection;
  onClose: () => void;
}

const STATUS_LABEL: Record<AgentConnection["status"], string> = {
  "no-token": "トークン未発行",
  disabled: "無効",
  connecting: "接続中",
  connected: "接続済み",
  reconnecting: "再接続中",
  error: "エラー",
};

export const AgentPanel: React.FC<AgentPanelProps> = ({ connection, onClose }) => {
  const [copied, setCopied] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  // Token and snippets stay masked until explicitly revealed (screen-share safe).
  const [revealed, setRevealed] = useState(false);
  const { token, enabled, status, isTargetTab, tabCount, log, lastError } =
    connection;
  const snippets = token
    ? mcpConfigSnippets(window.location.origin, token)
    : null;

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setActionError(null);
    try {
      await fn();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const copy = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      window.setTimeout(() => setCopied(null), 1600);
    } catch {
      setActionError("クリップボードへコピーできませんでした。手動で選択してコピーしてください。");
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card agent-panel"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="AIエージェント接続"
      >
        <div className="modal-head">
          <h3>
            <Bot size={15} /> AIエージェント接続（MCP）
          </h3>
          <button type="button" className="t-btn" onClick={onClose} aria-label="閉じる">
            <X size={16} />
          </button>
        </div>
        <div className="modal-body agent-panel-body">
          <p className="agent-panel-lead">
            Claude CodeやCodexなどのAIエージェントが、このタブで開いているプロジェクトを解析・編集できます。
            編集は画面に即反映され、元に戻すで取り消せます。音声そのものはブラウザの外へ出ません。
          </p>

          <div className="agent-status-row">
            <span className={`agent-status-dot status-${status}`} />
            <strong>{STATUS_LABEL[status]}</strong>
            {status === "connected" && (
              <span className="agent-status-note">
                {tabCount > 1
                  ? `接続タブ ${tabCount}件 — ${isTargetTab ? "このタブが操作対象です" : "最後に接続した別タブが操作対象です"}`
                  : "このタブが操作対象です"}
              </span>
            )}
          </div>
          {(actionError || lastError) && (
            <p className="agent-panel-error">{actionError ?? lastError}</p>
          )}

          {!token ? (
            <button
              type="button"
              className="agent-primary-btn"
              disabled={busy}
              onClick={() => void run(connection.generateToken)}
            >
              接続トークンを発行して有効化
            </button>
          ) : (
            <>
              <label className="agent-toggle-row">
                <input
                  type="checkbox"
                  checked={enabled}
                  disabled={busy}
                  onChange={(e) =>
                    void run(() => connection.setEnabled(e.target.checked))
                  }
                />
                <span>エージェント接続を有効にする</span>
              </label>

              <div className="agent-field">
                <span className="agent-field-label">
                  接続トークン（秘密情報。共有しないでください）
                </span>
                <div className="agent-copy-row">
                  <code className="agent-token">
                    {revealed ? token : `hna_${"•".repeat(24)}${token.slice(-4)}`}
                  </code>
                  <button
                    type="button"
                    className="t-btn"
                    onClick={() => setRevealed((v) => !v)}
                    aria-label={revealed ? "トークンを隠す" : "トークンを表示"}
                  >
                    {revealed ? <EyeOff size={13} /> : <Eye size={13} />}
                    {revealed ? "隠す" : "表示"}
                  </button>
                  <button
                    type="button"
                    className="t-btn"
                    onClick={() => void copy("token", token)}
                  >
                    {copied === "token" ? <Check size={13} /> : <Copy size={13} />}
                    コピー
                  </button>
                  <button
                    type="button"
                    className="t-btn"
                    disabled={busy}
                    title="新しいトークンを発行し、旧トークンを即時失効させます"
                    onClick={() => void run(connection.rotateToken)}
                  >
                    <RefreshCw size={13} /> 再発行
                  </button>
                </div>
              </div>

              {snippets && (
                <>
                  <SnippetBlock
                    label="汎用MCP設定（JSON）"
                    text={snippets.generic}
                    displayText={revealed ? snippets.generic : snippets.generic.replaceAll(token, "hna_••••••••")}
                    copied={copied === "generic"}
                    onCopy={() => void copy("generic", snippets.generic)}
                  />
                  <SnippetBlock
                    label="Claude Code"
                    text={snippets.claudeCode}
                    displayText={revealed ? snippets.claudeCode : snippets.claudeCode.replaceAll(token, "hna_••••••••")}
                    copied={copied === "claude"}
                    onCopy={() => void copy("claude", snippets.claudeCode)}
                  />
                  <SnippetBlock
                    label="Codex（config.toml）"
                    text={snippets.codex}
                    displayText={revealed ? snippets.codex : snippets.codex.replaceAll(token, "hna_••••••••")}
                    copied={copied === "codex"}
                    onCopy={() => void copy("codex", snippets.codex)}
                  />
                </>
              )}
            </>
          )}

          <div className="agent-field">
            <span className="agent-field-label">エージェント操作ログ（直近）</span>
            {log.length === 0 ? (
              <p className="agent-log-empty">まだエージェントの操作はありません。</p>
            ) : (
              <ul className="agent-log">
                {log.map((entry) => (
                  <li key={entry.id} className={entry.ok ? "ok" : "fail"}>
                    <time>
                      {new Date(entry.at).toLocaleTimeString("ja-JP", {
                        hour12: false,
                      })}
                    </time>
                    <span className="agent-log-tool">{entry.tool}</span>
                    <span className="agent-log-detail">
                      {entry.ok ? entry.detail : `失敗: ${entry.detail}`}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <p className="agent-panel-note">
            トークンを知っているエージェントはプロジェクトを編集・削除できます（削除も元に戻すで復元可能）。
            漏れたら再発行してください。複数タブを開いている場合は、最後に接続したタブが操作対象になります。
          </p>
        </div>
      </div>
    </div>
  );
};

const SnippetBlock: React.FC<{
  label: string;
  text: string;
  displayText?: string;
  copied: boolean;
  onCopy: () => void;
}> = ({ label, text, displayText, copied, onCopy }) => (
  <div className="agent-field">
    <div className="agent-snippet-head">
      <span className="agent-field-label">{label}</span>
      <button type="button" className="t-btn" onClick={onCopy}>
        {copied ? <Check size={13} /> : <Copy size={13} />} コピー
      </button>
    </div>
    <pre className="agent-snippet">{displayText ?? text}</pre>
  </div>
);
