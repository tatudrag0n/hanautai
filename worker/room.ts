import { DurableObject } from "cloudflare:workers";
import {
  PendingRequests,
  dispatchToolCall,
  nextRoomState,
  pickTargetTab,
  type RoomState,
  type TabInfo,
} from "./relay";

/**
 * Agent room: one Durable Object per pairing token (room name = token hash).
 * It is a relay only — it never stores audio or project data. The only
 * persisted value is the room state (enabled/disabled/revoked) so token
 * rotation and the on/off toggle survive hibernation.
 *
 * Browser tabs connect over WebSocket (Hibernation API). MCP tool calls
 * arrive as internal /relay fetches from the Worker, are forwarded to the
 * most recently connected tab, and the tab's reply resolves the call.
 */

interface TabAttachment {
  socketId: string;
  connectedAt: number;
}

interface RelayResult {
  ok: boolean;
  result?: unknown;
  error?: string;
}

const RELAY_TIMEOUT_MS = 30_000;
const MAX_MESSAGE_CHARS = 1_000_000;
/** Unused-room cleanup: disabled rooms die after a week, enabled-but-tabless
 * after a month (the tab re-enables on next visit). Revoked rooms are kept
 * forever so a rotated-away token can never come back. */
const DISABLED_ROOM_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const ENABLED_ROOM_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export const TAB_NOT_CONNECTED_MESSAGE =
  "HanautAIを開いてエージェント接続を有効化してください (no HanautAI tab is connected; open the site and enable the agent connection)";

export class AgentRoom extends DurableObject {
  private pending = new PendingRequests<RelayResult>(4);

  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env as never);
    // Keepalive without waking the object.
    ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair("ping", "pong"),
    );
  }

  private async roomState(): Promise<RoomState> {
    return (await this.ctx.storage.get<RoomState>("state")) ?? "unknown";
  }

  private async scheduleCleanup(state: RoomState): Promise<void> {
    if (state === "disabled") {
      await this.ctx.storage.setAlarm(Date.now() + DISABLED_ROOM_TTL_MS);
    } else if (state === "enabled") {
      await this.ctx.storage.setAlarm(Date.now() + ENABLED_ROOM_TTL_MS);
    } else {
      // revoked / unknown: revoked is terminal and kept; unknown has
      // nothing stored to clean.
      await this.ctx.storage.deleteAlarm();
    }
  }

  override async alarm(): Promise<void> {
    const state = await this.roomState();
    if (state === "revoked") return;
    if (this.tabs().length > 0) {
      await this.ctx.storage.setAlarm(Date.now() + DISABLED_ROOM_TTL_MS);
      return;
    }
    // Unused room: drop the stored state entirely. An enabled token simply
    // re-enables when the user next opens HanautAI.
    await this.ctx.storage.deleteAll();
    await this.ctx.storage.deleteAlarm();
  }

  private tabs(): Array<{ ws: WebSocket; info: TabInfo }> {
    return this.ctx.getWebSockets().flatMap((ws) => {
      // Only fully open sockets count as connected tabs (closing sockets
      // must not be picked as relay targets or inflate the tab count).
      if (ws.readyState !== WebSocket.OPEN) return [];
      const att = ws.deserializeAttachment() as TabAttachment | null;
      if (!att?.socketId) return [];
      return [{ ws, info: { socketId: att.socketId, connectedAt: att.connectedAt } }];
    });
  }

  private broadcastRole(): void {
    const tabs = this.tabs();
    const target = pickTargetTab(tabs.map((t) => t.info));
    for (const { ws, info } of tabs) {
      try {
        ws.send(
          JSON.stringify({
            type: "role",
            isTarget: target?.socketId === info.socketId,
            tabCount: tabs.length,
          }),
        );
      } catch {
        // Socket already closing; close handler will clean up.
      }
    }
  }

  private closeAllSockets(code: number, reason: string): void {
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(JSON.stringify({ type: "room_closed", reason }));
      } catch {
        // ignore
      }
      try {
        ws.close(code, reason);
      } catch {
        // ignore
      }
    }
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/state" && request.method === "GET") {
      const state = await this.roomState();
      const tabs = this.tabs();
      return Response.json({
        state,
        tabCount: tabs.length,
        targetConnected: tabs.length > 0,
      });
    }

    if (url.pathname === "/state" && request.method === "POST") {
      const body = (await request.json().catch(() => null)) as {
        action?: string;
      } | null;
      const action = body?.action;
      if (action !== "enable" && action !== "disable" && action !== "revoke") {
        return Response.json({ error: "unknown action" }, { status: 400 });
      }
      const current = await this.roomState();
      // A revoked token can never be re-enabled.
      if (current === "revoked" && action === "enable") {
        return Response.json(
          { state: "revoked", error: "token revoked; generate a new one" },
          { status: 409 },
        );
      }
      // disable/revoke of a never-enabled token stores nothing, so random
      // tokens cannot create rooms (and revoked-marker storage) for free.
      if (current === "unknown" && action !== "enable") {
        return Response.json({ state: "unknown" });
      }
      const next = nextRoomState(current, action);
      if (next !== current) {
        await this.ctx.storage.put("state", next);
      }
      await this.scheduleCleanup(next);
      if (next !== "enabled" && current === "enabled") {
        this.pending.failAll(
          new Error(
            next === "revoked"
              ? "Agent token was rotated; this connection is revoked."
              : "Agent connection was disabled in HanautAI.",
          ),
        );
        this.closeAllSockets(4001, next);
      }
      return Response.json({ state: next });
    }

    if (url.pathname === "/ws") {
      if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
        return new Response("Expected WebSocket upgrade", { status: 426 });
      }
      const state = await this.roomState();
      if (state !== "enabled") {
        return Response.json(
          { error: `agent connection is ${state}` },
          { status: 403 },
        );
      }
      const pair = new WebSocketPair();
      const attachment: TabAttachment = {
        socketId: crypto.randomUUID(),
        connectedAt: Date.now(),
      };
      this.ctx.acceptWebSocket(pair[1]);
      pair[1].serializeAttachment(attachment);
      // Tell every tab who the target is (newest tab wins).
      this.broadcastRole();
      return new Response(null, { status: 101, webSocket: pair[0] });
    }

    if (url.pathname === "/relay" && request.method === "POST") {
      const state = await this.roomState();
      if (state === "revoked" || state === "unknown") {
        return Response.json(
          { ok: false, error: "Invalid or revoked agent token." },
          { status: 401 },
        );
      }
      if (state === "disabled") {
        return Response.json(
          {
            ok: false,
            error:
              "エージェント接続が無効になっています。HanautAIのAIエージェント接続パネルで有効化してください。",
          },
          { status: 403 },
        );
      }
      const body = (await request.json().catch(() => null)) as {
        tool?: string;
        args?: unknown;
      } | null;
      if (!body?.tool) {
        return Response.json({ ok: false, error: "tool is required" }, { status: 400 });
      }
      const tabs = this.tabs();
      const target = pickTargetTab(tabs.map((t) => t.info));
      const targetWs = tabs.find((t) => t.info.socketId === target?.socketId)?.ws;
      if (!target || !targetWs) {
        return Response.json({ ok: false, error: TAB_NOT_CONNECTED_MESSAGE });
      }
      const id = crypto.randomUUID();
      // Capacity is checked before sending: an over-cap call never
      // reaches the tab, so it cannot execute behind an error response.
      const dispatched = dispatchToolCall(this.pending, {
        id,
        socketId: target.socketId,
        tool: body.tool,
        args: body.args ?? {},
        timeoutMs: RELAY_TIMEOUT_MS,
        send: (message) => targetWs.send(JSON.stringify(message)),
        sendCancel: (cancelId) => {
          try {
            targetWs.send(JSON.stringify({ type: "tool_cancel", id: cancelId }));
          } catch {
            // tab gone; nothing to cancel
          }
        },
      });
      if (!dispatched.ok) {
        return Response.json({ ok: false, error: dispatched.error });
      }
      try {
        const result = await dispatched.promise;
        return Response.json(result);
      } catch (err) {
        return Response.json({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return Response.json({ error: "not found" }, { status: 404 });
  }

  override async webSocketMessage(
    ws: WebSocket,
    message: string | ArrayBuffer,
  ): Promise<void> {
    if (typeof message !== "string") return;
    if (message.length > MAX_MESSAGE_CHARS) {
      ws.close(4009, "message too large");
      return;
    }
    let parsed: {
      type?: string;
      id?: string;
      ok?: boolean;
      result?: unknown;
      error?: string;
    };
    try {
      parsed = JSON.parse(message);
    } catch {
      return;
    }
    if (parsed.type === "hello") {
      this.broadcastRole();
      return;
    }
    if (parsed.type === "tool_result" && parsed.id) {
      this.pending.settle(parsed.id, {
        ok: parsed.ok === true,
        result: parsed.result,
        error: parsed.error,
      });
    }
  }

  override async webSocketClose(ws: WebSocket): Promise<void> {
    const att = ws.deserializeAttachment() as TabAttachment | null;
    if (att?.socketId) {
      this.pending.failSocket(
        att.socketId,
        new Error(
          "HanautAI tab disconnected while the tool call was running. Check the UI before retrying; the edit may or may not have applied.",
        ),
      );
    }
    try {
      ws.close(1000, "closed");
    } catch {
      // already closed
    }
    this.broadcastRole();
    if (this.tabs().length === 0) {
      await this.scheduleCleanup(await this.roomState());
    }
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws);
  }
}
