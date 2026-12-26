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

type AgentRoomState = "unknown" | "enabled" | "disabled" | "revoked";

const EXPECTED_STATE: Record<"enable" | "disable" | "revoke", AgentRoomState> = {
  enable: "enabled",
  disable: "disabled",
  revoke: "revoked",
};

/**
 * POST a state transition and verify the room actually reached the expected
 * state (a revoked token answers 409/state:"revoked" to enable attempts —
 * never report success from the HTTP status alone).
 */
async function postAgentState(
  token: string,
  action: "enable" | "disable" | "revoke",
): Promise<AgentRoomState> {
  const res = await fetch("/api/agent/state", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ action }),
  });
  const body = (await res.json().catch(() => null)) as {
    state?: AgentRoomState;
    error?: string;
  } | null;
  // disable/revoke of a never-enabled (or already cleaned-up) room answers
  // state:"unknown" and stores nothing; that token is already dead, which
  // is exactly what the caller wanted.
  if (res.ok && action !== "enable" && body?.state === "unknown") {
    return "unknown";
  }
  if (!res.ok || body?.state !== EXPECTED_STATE[action]) {
    if (body?.state === "revoked") {
      throw new Error(
        "このトークンは失効しています。接続パネルでトークンを再発行してください。",
      );
    }
    throw new Error(
      body?.error ??
        `agent state request failed (${res.status}, state=${body?.state ?? "?"})`,
    );
  }
  return body.state;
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
      executorRef.current = import("./executor")
        .then(
          ({ AgentExecutor }) =>
            new AgentExecutor(() => getApiRef.current(), (entry) => {
              setLog((prev) =>
                [{ ...entry, id: logIdRef.current++ }, ...prev].slice(0, MAX_LOG),
              );
            }),
        )
        .catch((err: unknown) => {
          // Do not cache a failed chunk load; the next call retries.
          executorRef.current = null;
          throw err;
        });
    }
    return executorRef.current;
  }, []);

  // Keep token/enabled in sync when another tab rotates or toggles.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== TOKEN_KEY && event.key !== ENABLED_KEY) return;
      try {
        setToken(localStorage.getItem(TOKEN_KEY));
        setEnabledState(localStorage.getItem(ENABLED_KEY) === "1");
      } catch {
        // storage unavailable
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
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
          deadline?: number;
          serverNow?: number;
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
          // Access was cut server-side: queued edits must not land.
          void getExecutor()
            .then((ex) => ex.cancelPending())
            .catch(() => undefined);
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
          // Convert the server deadline into local time using the clock
          // offset observed on receipt, so a skewed client clock cannot
          // extend or shorten the window.
          const deadlineMs =
            typeof msg.deadline === "number" && typeof msg.serverNow === "number"
              ? msg.deadline - (msg.serverNow - Date.now())
              : undefined;
          getExecutor()
            .then((ex) => ex.execute(id, tool, args, deadlineMs))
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
    const old = token;
    // Revoke the old token FIRST and only switch after it succeeds: if the
    // revoke fails, the panel keeps showing the old token and the error,
    // instead of silently leaving a live old token behind.
    if (old) {
      await postAgentState(old, "revoke");
    }
    const next = generatePairingToken();
    try {
      await postAgentState(next, "enable");
      persist(next, true);
      setLastError(null);
    } catch (err) {
      // Old token is already dead; still switch so the user is not left
      // holding a revoked token. The connect effect retries enable.
      persist(next, true);
      setLastError(
        `旧トークンは失効しましたが、新トークンの有効化に失敗しました: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }, [persist, token]);

  const setEnabled = useCallback(
    async (nextEnabled: boolean) => {
      if (!token) return;
      await postAgentState(token, nextEnabled ? "enable" : "disable");
      if (!nextEnabled) {
        void getExecutor()
          .then((ex) => ex.cancelPending())
          .catch(() => undefined);
      }
      persist(token, nextEnabled);
      setLastError(null);
    },
    [persist, token, getExecutor],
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
