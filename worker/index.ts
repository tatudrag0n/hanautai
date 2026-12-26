import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import {
  TOOL_DEFS,
  TOOL_SCHEMAS,
  applyBatchSchema,
} from "../src/agent/toolSchemas";
import { RateLimiter, clientIp } from "./ratelimit";
import { AgentRoom } from "./room";
import {
  WS_SUBPROTOCOL,
  bearerToken,
  isValidToken,
  tokenRoomName,
  wsToken,
} from "./token";

export { AgentRoom };

/**
 * HanautAI Worker: static assets + MCP agent access.
 *
 * - POST /mcp              Streamable HTTP MCP endpoint (official SDK,
 *                          stateless; modern 2026-07-28 and legacy
 *                          initialize-era clients both served by the SDK).
 *                          Auth: Authorization: Bearer <pairing token>.
 * - POST /api/agent/state  Browser toggles/rotates the pairing token.
 * - GET  /api/agent/ws     Browser tab WebSocket (token in subprotocol
 *                          header, never in the URL).
 *
 * Tool calls are relayed through a per-token Durable Object room to the
 * open HanautAI tab, where they execute against the live project. Audio
 * PCM never leaves the browser; the room stores no project data.
 */

interface Env {
  ASSETS: Fetcher;
  AGENT_ROOM: DurableObjectNamespace<AgentRoom>;
}

const MCP_INSTRUCTIONS = [
  "You are connected to a live HanautAI Mix Studio project open in the user's browser.",
  "Start with get_project_overview to learn track/clip ids, then analyze_audio / list_notes before editing.",
  "Edits apply immediately in the UI and are one undo step each; prefer apply_batch for multi-step changes.",
  "Use select_and_view so the human can follow along, and transport to audition (play may be blocked until the user interacts with the page).",
  "Reference-note tools accept note lists transcribed from separated lead/harmony stems of the original song; dryRun first to check alignment statistics.",
  "Audio PCM is never exposed; work from statistics and note data.",
].join(" ");

function jsonError(status: number, message: string): Response {
  return Response.json(
    { error: message },
    {
      status,
      headers: {
        "cache-control": "no-store",
        ...(status === 401
          ? { "www-authenticate": 'Bearer realm="hanautai-mcp"' }
          : {}),
      },
    },
  );
}

// Per-IP abuse damping, checked before any Durable Object is touched so
// token floods cannot create rooms or burn free-tier DO quota. Generous
// for a real agent (tool calls are serialized in the tab anyway).
const mcpLimiter = new RateLimiter(240, 60_000);
const stateLimiter = new RateLimiter(60, 60_000);
const wsLimiter = new RateLimiter(60, 60_000);

function rateLimited(
  limiter: RateLimiter,
  request: Request,
): Response | null {
  const { allowed, retryAfterSec } = limiter.check(clientIp(request));
  if (allowed) return null;
  return Response.json(
    { error: "rate limit exceeded; slow down" },
    {
      status: 429,
      headers: {
        "cache-control": "no-store",
        "retry-after": String(retryAfterSec),
      },
    },
  );
}

function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).host === new URL(request.url).host;
  } catch {
    return false;
  }
}

async function roomStub(env: Env, token: string) {
  const name = await tokenRoomName(token);
  return env.AGENT_ROOM.get(env.AGENT_ROOM.idFromName(name));
}

async function handleMcp(request: Request, env: Env): Promise<Response> {
  const limited = rateLimited(mcpLimiter, request);
  if (limited) return limited;
  // DNS-rebinding guard: browsers must be same-origin; non-browser MCP
  // clients send no Origin and are authenticated by the bearer token.
  if (!sameOrigin(request)) {
    return jsonError(403, "cross-origin request rejected");
  }
  const token = bearerToken(request);
  if (!isValidToken(token)) {
    return jsonError(
      401,
      "Missing or invalid pairing token. Send Authorization: Bearer <token> with the token shown in HanautAI's AI agent connection panel.",
    );
  }
  const stub = await roomStub(env, token);
  const stateRes = await stub.fetch("https://room/state");
  const { state } = (await stateRes.json()) as { state: string };
  if (state === "unknown" || state === "revoked") {
    return jsonError(
      401,
      "This pairing token is not active (never enabled, or rotated away). Generate/copy the current token in HanautAI's AI agent connection panel.",
    );
  }
  if (state === "disabled") {
    return jsonError(
      403,
      "エージェント接続が無効になっています。HanautAIのAIエージェント接続パネルで有効化してください。",
    );
  }

  const relay = async (
    tool: string,
    args: unknown,
  ): Promise<{ ok: boolean; result?: unknown; error?: string }> => {
    const res = await stub.fetch("https://room/relay", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tool, args: args ?? {} }),
    });
    return (await res.json()) as { ok: boolean; result?: unknown; error?: string };
  };

  const handler = createMcpHandler(
    () => {
      const server = new McpServer(
        { name: "hanautai", version: "2.0.0" },
        { instructions: MCP_INSTRUCTIONS },
      );
      for (const def of TOOL_DEFS) {
        const schema =
          def.name === "apply_batch"
            ? applyBatchSchema
            : TOOL_SCHEMAS[def.name];
        server.registerTool(
          def.name,
          {
            title: def.title,
            description: def.description,
            inputSchema: schema,
            annotations: def.annotations,
          } as never,
          (async (args: Record<string, unknown>) => {
            const relayed = await relay(def.name, args);
            if (!relayed.ok) {
              return {
                content: [
                  {
                    type: "text" as const,
                    text: relayed.error ?? "Tool call failed in the HanautAI tab.",
                  },
                ],
                isError: true,
              };
            }
            const result =
              relayed.result && typeof relayed.result === "object"
                ? (relayed.result as Record<string, unknown>)
                : { value: relayed.result };
            return {
              content: [
                { type: "text" as const, text: JSON.stringify(result, null, 2) },
              ],
              structuredContent: result,
            };
          }) as never,
        );
      }
      return server;
    },
    {
      legacy: "stateless",
      maxRequestBodySize: 1024 * 1024,
      onerror: (err) => console.error("[mcp]", err.message),
    },
  );
  return handler.fetch(request);
}

async function handleAgentState(request: Request, env: Env): Promise<Response> {
  const limited = rateLimited(stateLimiter, request);
  if (limited) return limited;
  if (!sameOrigin(request)) return jsonError(403, "cross-origin request rejected");
  const token = bearerToken(request);
  if (!isValidToken(token)) return jsonError(401, "invalid pairing token");
  const body = (await request.json().catch(() => null)) as {
    action?: string;
  } | null;
  if (
    body?.action !== "enable" &&
    body?.action !== "disable" &&
    body?.action !== "revoke"
  ) {
    return jsonError(400, "action must be enable, disable or revoke");
  }
  const stub = await roomStub(env, token);
  const res = await stub.fetch("https://room/state", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: body.action }),
  });
  return new Response(res.body, {
    status: res.status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

async function handleAgentWs(request: Request, env: Env): Promise<Response> {
  const limited = rateLimited(wsLimiter, request);
  if (limited) return limited;
  if (!sameOrigin(request)) return jsonError(403, "cross-origin request rejected");
  const token = wsToken(request);
  if (!isValidToken(token)) return jsonError(401, "invalid pairing token");
  const stub = await roomStub(env, token);
  const res = await stub.fetch(
    new Request("https://room/ws", {
      method: request.method,
      headers: request.headers,
    }),
  );
  if (res.status === 101 && res.webSocket) {
    // Browsers require the server to select one offered subprotocol.
    return new Response(null, {
      status: 101,
      webSocket: res.webSocket,
      headers: { "sec-websocket-protocol": WS_SUBPROTOCOL },
    });
  }
  return res;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/mcp") {
      return handleMcp(request, env);
    }
    if (url.pathname === "/api/agent/state" && request.method === "POST") {
      return handleAgentState(request, env);
    }
    if (url.pathname === "/api/agent/ws") {
      return handleAgentWs(request, env);
    }
    if (url.pathname.startsWith("/api/agent/")) {
      return jsonError(404, "not found");
    }
    // No OAuth authorization server here (bearer pairing token only);
    // answer 404 instead of the SPA fallback so MCP clients do not try
    // to start an OAuth flow against HTML.
    if (url.pathname.startsWith("/.well-known/oauth-")) {
      return jsonError(404, "not found");
    }
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
