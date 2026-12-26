import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AgentExecutor,
  AgentLogEntry,
  AgentStoreApi,
} from "./executor";

/**
 * Browser side of agent (MCP) access.
 *
 * - Pairing token: 32 random bytes, kept in localStorage, shown only in the
 *   connection panel. It is sent to the Worker in the Authorization header
 *   (state calls) and the WebSocket subprotocol header (tab relay) — never
 *   in a URL.
 * - The tab connects to the Durable Object room only while enabled.
 * - Tool calls arriving over the socket run through AgentExecutor against
 *   the live store; every call is logged for the panel.
 */

const TOKEN_KEY = "hanautai-agent-token";
const ENABLED_KEY = "hanautai-agent-enabled";
const WS_SUBPROTOCOL = "hanautai-agent-v1";
const MAX_LOG = 30;

export type AgentConnectionStatus =
  | "no-token"
  | "disabled"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "error";

export interface AgentConnection {
  token: string | null;
  enabled: boolean;
  status: AgentConnectionStatus;
  isTargetTab: boolean;
  tabCount: number;
  log: AgentLogEntry[];
  lastError: string | null;
  generateToken: () => Promise<void>;
  rotateToken: () => Promise<void>;
  setEnabled: (enabled: boolean) => Promise<void>;
}

export function generatePairingToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = "";
  bytes.forEach((b) => {
    binary += String.fromCharCode(b);
  });
  const base64url = btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `hna_${base64url}`;
}

async function postAgentState(
  token: string,
  action: "enable" | "disable" | "revoke",
): Promise<void> {
  const res = await fetch("/api/agent/state", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ action }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as {
      error?: string;
    } | null;
    throw new Error(body?.error ?? `agent state request failed (${res.status})`);
  }
}

export function useAgentConnection(
  getApi: () => AgentStoreApi,
): AgentConnection {
  const [token, setToken] = useState<string | null>(() => {
    try {
      return localStorage.getItem(TOKEN_KEY);
    } catch {
      return null;
    }
  });
  const [enabled, setEnabledState] = useState<boolean>(() => {
    try {
      return localStorage.getItem(ENABLED_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [status, setStatus] = useState<AgentConnectionStatus>("disabled");
  const [isTargetTab, setIsTargetTab] = useState(false);
  const [tabCount, setTabCount] = useState(0);
  const [log, setLog] = useState<AgentLogEntry[]>([]);
  const [lastError, setLastError] = useState<string | null>(null);

  const logIdRef = useRef(1);
  // Executor (zod schemas + project ops) is lazy-loaded on first tool call
  // so visitors who never enable agent access do not pay for it.
  const getApiRef = useRef(getApi);
  getApiRef.current = getApi;
  const executorRef = useRef<Promise<AgentExecutor> | null>(null);
  const getExecutor = useCallback((): Promise<AgentExecutor> => {
    if (!executorRef.current) {
      executorRef.current = import("./executor").then(
        ({ AgentExecutor }) =>
          new AgentExecutor(() => getApiRef.current(), (entry) => {
            setLog((prev) =>
              [{ ...entry, id: logIdRef.current++ }, ...prev].slice(0, MAX_LOG),
            );
          }),
      );
    }
    return executorRef.current;
  }, []);

  // WebSocket lifecycle: connect only while enabled with a token.
  useEffect(() => {
    if (!token) {
      setStatus("no-token");
      return;
    }
    if (!enabled) {
      setStatus("disabled");
      setIsTargetTab(false);
      setTabCount(0);
      return;
    }
    let disposed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer = 0;
    let pingTimer = 0;
    let attempt = 0;

    const connect = () => {
      if (disposed) return;
      setStatus(attempt === 0 ? "connecting" : "reconnecting");
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      ws = new WebSocket(`${proto}//${window.location.host}/api/agent/ws`, [
        WS_SUBPROTOCOL,
        token,
      ]);
      ws.onopen = () => {
        attempt = 0;
        setStatus("connected");
        setLastError(null);
        ws?.send(JSON.stringify({ type: "hello" }));
        pingTimer = window.setInterval(() => {
          if (ws?.readyState === WebSocket.OPEN) ws.send("ping");
        }, 25_000);
      };
      ws.onmessage = (event) => {
        if (typeof event.data !== "string" || event.data === "pong") return;
        let msg: {
          type?: string;
          id?: string;
          tool?: string;
          args?: unknown;
          isTarget?: boolean;
          tabCount?: number;
          reason?: string;
        };
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }
        if (msg.type === "role") {
          setIsTargetTab(msg.isTarget === true);
          setTabCount(msg.tabCount ?? 1);
          return;
        }
        if (msg.type === "room_closed") {
          setLastError(
            msg.reason === "revoked"
              ? "トークンが再発行されたため、この接続は失効しました"
              : "エージェント接続が無効化されました",
          );
          return;
        }
        if (msg.type === "tool_cancel" && msg.id) {
          const cancelId = msg.id;
          void getExecutor().then((ex) => ex.cancel(cancelId));
          return;
        }
        if (msg.type === "tool_call" && msg.id && msg.tool) {
          const { id, tool, args } = msg;
          getExecutor()
            .then((ex) => ex.execute(id, tool, args))
            .then((result) => {
              if (ws?.readyState === WebSocket.OPEN) {
                ws.send(
                  JSON.stringify({ type: "tool_result", id, ok: true, result }),
                );
              }
            })
            .catch((err: unknown) => {
              if (ws?.readyState === WebSocket.OPEN) {
                ws.send(
                  JSON.stringify({
                    type: "tool_result",
                    id,
                    ok: false,
                    error: err instanceof Error ? err.message : String(err),
                  }),
                );
              }
            });
        }
      };
      ws.onclose = (event) => {
        window.clearInterval(pingTimer);
        if (disposed) return;
        setIsTargetTab(false);
        if (event.code === 4001) {
          // Room disabled/revoked server-side; do not reconnect.
          setStatus("disabled");
          return;
        }
        attempt++;
        setStatus("reconnecting");
        const delay = Math.min(15_000, 1000 * 2 ** Math.min(attempt, 4));
        reconnectTimer = window.setTimeout(connect, delay);
      };
      ws.onerror = () => {
        setLastError(
          "エージェント接続に失敗しました（この環境ではWorkerが動いていない可能性があります）",
        );
      };
    };

    // Make sure the room is enabled server-side before connecting (covers
    // page reloads where localStorage says enabled).
    postAgentState(token, "enable")
      .then(connect)
      .catch((err: unknown) => {
        if (disposed) return;
        setStatus("error");
        setLastError(err instanceof Error ? err.message : String(err));
      });

    return () => {
      disposed = true;
      window.clearTimeout(reconnectTimer);
      window.clearInterval(pingTimer);
      ws?.close(1000, "tab closing or disabling");
    };
  }, [token, enabled, getExecutor]);

  const persist = useCallback((nextToken: string | null, nextEnabled: boolean) => {
    try {
      if (nextToken) localStorage.setItem(TOKEN_KEY, nextToken);
      else localStorage.removeItem(TOKEN_KEY);
      localStorage.setItem(ENABLED_KEY, nextEnabled ? "1" : "0");
    } catch {
      // storage unavailable; connection still works for this session
    }
    setToken(nextToken);
    setEnabledState(nextEnabled);
  }, []);

  const generateToken = useCallback(async () => {
    const next = generatePairingToken();
    await postAgentState(next, "enable");
    persist(next, true);
    setLastError(null);
  }, [persist]);

  const rotateToken = useCallback(async () => {
    const next = generatePairingToken();
    await postAgentState(next, "enable");
    const old = token;
    persist(next, true);
    setLastError(null);
    if (old && old !== next) {
      // Revoke after switching so the old token dies immediately, including
      // any sockets still attached to the old room.
      await postAgentState(old, "revoke").catch(() => undefined);
    }
  }, [persist, token]);

  const setEnabled = useCallback(
    async (nextEnabled: boolean) => {
      if (!token) return;
      await postAgentState(token, nextEnabled ? "enable" : "disable");
      persist(token, nextEnabled);
      setLastError(null);
    },
    [persist, token],
  );

  return {
    token,
    enabled,
    status,
    isTargetTab,
    tabCount,
    log,
    lastError,
    generateToken,
    rotateToken,
    setEnabled,
  };
}

/** MCP client configuration snippets for the connection panel. */
export function mcpConfigSnippets(origin: string, token: string) {
  const url = `${origin}/mcp`;
  const generic = JSON.stringify(
    {
      mcpServers: {
        hanautai: {
          type: "http",
          url,
          headers: { Authorization: `Bearer ${token}` },
        },
      },
    },
    null,
    2,
  );
  const claudeCode = `claude mcp add --transport http hanautai ${url} --header "Authorization: Bearer ${token}"`;
  const codex = [
    "[mcp_servers.hanautai]",
    `url = "${url}"`,
    `http_headers = { Authorization = "Bearer ${token}" }`,
  ].join("\n");
  return { url, generic, claudeCode, codex };
}
