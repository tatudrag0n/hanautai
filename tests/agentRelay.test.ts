import { describe, expect, it, vi } from "vitest";
import {
  PendingRequests,
  nextRoomState,
  pickTargetTab,
} from "../worker/relay";
import {
  bearerToken,
  isValidToken,
  tokenRoomName,
  wsToken,
} from "../worker/token";

describe("PendingRequests", () => {
  it("resolves by request id and ignores late replies", async () => {
    const pending = new PendingRequests<string>(4);
    const promise = pending.add("r1", "tab1", 1000, () => undefined);
    expect(pending.settle("r1", "done")).toBe(true);
    await expect(promise).resolves.toBe("done");
    expect(pending.settle("r1", "late")).toBe(false);
    expect(pending.size).toBe(0);
  });

  it("times out, runs the cancel hook, and rejects", async () => {
    vi.useFakeTimers();
    try {
      const pending = new PendingRequests<string>(4);
      const onTimeout = vi.fn();
      const promise = pending.add("r1", "tab1", 30_000, onTimeout);
      const assertion = expect(promise).rejects.toThrow(/timed out/);
      vi.advanceTimersByTime(30_000);
      await assertion;
      expect(onTimeout).toHaveBeenCalledOnce();
      expect(pending.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects pending calls when their tab disconnects, others survive", async () => {
    const pending = new PendingRequests<string>(4);
    const a = pending.add("a", "tab1", 1000, () => undefined);
    const b = pending.add("b", "tab2", 1000, () => undefined);
    const aAssertion = expect(a).rejects.toThrow(/disconnected/);
    expect(pending.failSocket("tab1", new Error("tab disconnected"))).toBe(1);
    await aAssertion;
    expect(pending.settle("b", "ok")).toBe(true);
    await expect(b).resolves.toBe("ok");
  });

  it("caps concurrency", async () => {
    const pending = new PendingRequests<string>(2);
    const a = pending.add("a", "tab1", 1000, () => undefined);
    const b = pending.add("b", "tab1", 1000, () => undefined);
    await expect(pending.add("c", "tab1", 1000, () => undefined)).rejects.toThrow(
      /concurrent/,
    );
    pending.failAll(new Error("cleanup"));
    await expect(a).rejects.toThrow("cleanup");
    await expect(b).rejects.toThrow("cleanup");
  });
});

describe("target tab selection", () => {
  it("picks the most recently connected tab", () => {
    expect(pickTargetTab([])).toBeNull();
    const target = pickTargetTab([
      { socketId: "old", connectedAt: 100 },
      { socketId: "new", connectedAt: 200 },
      { socketId: "mid", connectedAt: 150 },
    ]);
    expect(target?.socketId).toBe("new");
  });
});

describe("room state transitions", () => {
  it("revoked is terminal (rotated tokens stay dead)", () => {
    expect(nextRoomState("unknown", "enable")).toBe("enabled");
    expect(nextRoomState("enabled", "disable")).toBe("disabled");
    expect(nextRoomState("disabled", "enable")).toBe("enabled");
    expect(nextRoomState("enabled", "revoke")).toBe("revoked");
    expect(nextRoomState("revoked", "enable")).toBe("revoked");
    expect(nextRoomState("revoked", "disable")).toBe("revoked");
  });
});

describe("pairing tokens", () => {
  const token = `hna_${"A".repeat(43)}`;

  it("validates format", () => {
    expect(isValidToken(token)).toBe(true);
    expect(isValidToken("hna_short")).toBe(false);
    expect(isValidToken(null)).toBe(false);
    expect(isValidToken(`hna_${"A".repeat(42)}!`)).toBe(false);
  });

  it("reads Bearer header only", () => {
    const req = new Request("https://example.com/mcp", {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(bearerToken(req)).toBe(token);
    const noHeader = new Request(`https://example.com/mcp?token=${token}`);
    expect(bearerToken(noHeader)).toBeNull();
  });

  it("reads the WebSocket subprotocol token, requiring the marker protocol", () => {
    const req = new Request("https://example.com/api/agent/ws", {
      headers: { "sec-websocket-protocol": `hanautai-agent-v1, ${token}` },
    });
    expect(wsToken(req)).toBe(token);
    const noMarker = new Request("https://example.com/api/agent/ws", {
      headers: { "sec-websocket-protocol": token },
    });
    expect(wsToken(noMarker)).toBeNull();
  });

  it("room name is a stable hash that does not contain the token", async () => {
    const room = await tokenRoomName(token);
    expect(room).toMatch(/^agent:[0-9a-f]{64}$/);
    expect(room).not.toContain(token);
    expect(await tokenRoomName(token)).toBe(room);
    expect(await tokenRoomName(`hna_${"B".repeat(43)}`)).not.toBe(room);
  });
});
