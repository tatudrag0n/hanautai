/**
 * End-to-end MCP verification against a locally running Worker.
 *
 * Usage:
 *   npm run build
 *   npx wrangler dev --port 8787   (in another terminal)
 *   npm run verify:mcp
 *
 * Covers: auth rejection, legacy initialize, SDK client connect,
 * tools/list, tab-not-connected tool error, simulated browser tab over
 * WebSocket answering tool calls, token revocation and disable.
 */
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { randomBytes } from "node:crypto";

const BASE = process.env.HANAUTAI_BASE ?? "http://127.0.0.1:8787";
let failures = 0;

function check(label, condition, detail = "") {
  if (condition) {
    console.log(`PASS ${label}`);
  } else {
    failures++;
    console.log(`FAIL ${label} ${detail}`);
  }
}

function makeToken() {
  return `hna_${randomBytes(32).toString("base64url")}`;
}

async function postState(token, action) {
  const res = await fetch(`${BASE}/api/agent/state`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ action }),
  });
  return res;
}

async function rawMcp(token, body) {
  const res = await fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    // SSE framing: take the last data: line
    const lines = text.split("\n").filter((l) => l.startsWith("data:"));
    if (lines.length) {
      try {
        parsed = JSON.parse(lines[lines.length - 1].slice(5));
      } catch {
        parsed = null;
      }
    }
  }
  return { status: res.status, body: parsed, text };
}

const initializeBody = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "verify-mcp", version: "1.0.0" },
  },
};

async function main() {
  // 1. No auth -> 401 with WWW-Authenticate
  const noAuth = await rawMcp(null, initializeBody);
  check("unauthenticated /mcp rejected with 401", noAuth.status === 401, `got ${noAuth.status}`);
  const noAuthRes = await fetch(`${BASE}/mcp`, { method: "POST" });
  check(
    "401 carries WWW-Authenticate Bearer",
    (noAuthRes.headers.get("www-authenticate") ?? "").includes("Bearer"),
    noAuthRes.headers.get("www-authenticate") ?? "(none)",
  );

  // Cross-origin browser request -> 403 (DNS-rebinding guard)
  const crossOrigin = await fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "https://evil.example.com",
    },
    body: JSON.stringify(initializeBody),
  });
  check("cross-origin /mcp rejected with 403", crossOrigin.status === 403, `got ${crossOrigin.status}`);

  // No OAuth server: well-known discovery must 404, not serve the SPA
  const wellKnown = await fetch(`${BASE}/.well-known/oauth-authorization-server`);
  check("oauth well-known returns 404", wellKnown.status === 404, `got ${wellKnown.status}`);

  // disable/revoke of a never-enabled token stores nothing
  const ghost = makeToken();
  const ghostDisable = await postState(ghost, "disable");
  const ghostBody = await ghostDisable.json().catch(() => null);
  check(
    "disable of unknown token returns state unknown (nothing stored)",
    ghostDisable.ok && ghostBody?.state === "unknown",
    `status=${ghostDisable.status} body=${JSON.stringify(ghostBody)}`,
  );

  // 2. Unknown token -> 401
  const unknown = await rawMcp(makeToken(), initializeBody);
  check("unknown token rejected with 401", unknown.status === 401, `got ${unknown.status}`);

  // 3. Enable a token, legacy initialize works
  const token = makeToken();
  const enableRes = await postState(token, "enable");
  check("state enable succeeds", enableRes.ok, `got ${enableRes.status}`);
  const init = await rawMcp(token, initializeBody);
  check(
    "legacy initialize returns serverInfo hanautai",
    init.status === 200 && init.body?.result?.serverInfo?.name === "hanautai",
    `status=${init.status} body=${init.text.slice(0, 200)}`,
  );

  // 4. Official SDK client: connect + tools/list
  const client = new Client({ name: "verify-mcp", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  const tools = await client.listTools();
  const names = tools.tools.map((t) => t.name);
  check("tools/list returns 27 tools", names.length === 27, `got ${names.length}: ${names.join(",")}`);
  check(
    "tools/list includes reference-note tools",
    names.includes("apply_reference_notes") &&
      names.includes("create_harmony_from_reference"),
  );
  const deleteTool = tools.tools.find((t) => t.name === "delete_track");
  check(
    "delete_track carries destructiveHint",
    deleteTool?.annotations?.destructiveHint === true,
  );

  // 5. Tool call with no tab connected -> tool error with guidance
  const noTab = await client.callTool({ name: "get_project_overview", arguments: {} });
  const noTabText = noTab.content?.[0]?.text ?? "";
  check(
    "tool call without tab returns guidance error",
    noTab.isError === true && noTabText.includes("HanautAIを開いて"),
    noTabText.slice(0, 200),
  );

  // 6. Simulate the browser tab over WebSocket and answer tool calls
  const wsUrl = `${BASE.replace(/^http/, "ws")}/api/agent/ws`;
  const ws = new WebSocket(wsUrl, ["hanautai-agent-v1", token]);
  const received = [];
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = (e) => reject(new Error(`ws error ${e.message ?? ""}`));
    setTimeout(() => reject(new Error("ws open timeout")), 5000);
  });
  ws.send(JSON.stringify({ type: "hello" }));
  let tabDelayMs = 0;
  ws.onmessage = (event) => {
    if (typeof event.data !== "string") return;
    const msg = JSON.parse(event.data);
    if (msg.type === "tool_call") {
      received.push(msg);
      const result =
        msg.tool === "get_project_overview"
          ? { name: "Simulated Project", tracks: [] }
          : { echoTool: msg.tool, echoArgs: msg.args };
      const reply = () =>
        ws.send(
          JSON.stringify({ type: "tool_result", id: msg.id, ok: true, result }),
        );
      if (tabDelayMs > 0) setTimeout(reply, tabDelayMs);
      else reply();
    }
  };
  // Give the room a moment to register the tab.
  await new Promise((r) => setTimeout(r, 300));

  const overview = await client.callTool({
    name: "get_project_overview",
    arguments: {},
  });
  check(
    "tool call round-trips through simulated tab",
    overview.isError !== true &&
      overview.structuredContent?.name === "Simulated Project",
    JSON.stringify(overview).slice(0, 200),
  );

  const refNotes = await client.callTool({
    name: "apply_reference_notes",
    arguments: {
      trackId: "t1",
      notes: [{ startTime: 0, endTime: 1, midi: 64, confidence: 0.9 }],
      dryRun: true,
    },
  });
  check(
    "apply_reference_notes reaches the tab with args intact",
    refNotes.structuredContent?.echoTool === "apply_reference_notes" &&
      refNotes.structuredContent?.echoArgs?.notes?.[0]?.midi === 64,
    JSON.stringify(refNotes).slice(0, 200),
  );

  // Invalid args are rejected by SDK/zod before reaching the tab.
  const before = received.length;
  let invalidRejected = false;
  try {
    const bad = await client.callTool({
      name: "set_track_mixer",
      arguments: { trackId: "t1", patch: { pan: 99 } },
    });
    invalidRejected = bad.isError === true;
  } catch {
    invalidRejected = true;
  }
  check(
    "invalid tool args rejected before relay",
    invalidRejected && received.length === before,
  );

  // Unknown argument keys are rejected (strict schemas) before relay
  const beforeStrict = received.length;
  let strictRejected = false;
  try {
    const bad = await client.callTool({
      name: "set_track_mixer",
      arguments: { trackId: "t1", patch: { pan: 0 }, bogus: true },
    });
    strictRejected = bad.isError === true;
  } catch {
    strictRejected = true;
  }
  check(
    "unknown argument keys rejected before relay",
    strictRejected && received.length === beforeStrict,
  );

  // Tool calls carry a server deadline for the tab to enforce
  const lastCall = received[received.length - 1];
  check(
    "tool_call carries deadline + serverNow",
    typeof lastCall?.deadline === "number" &&
      typeof lastCall?.serverNow === "number" &&
      lastCall.deadline > lastCall.serverNow,
    JSON.stringify(lastCall).slice(0, 200),
  );

  // 5 concurrent calls: the 5th is rejected and never reaches the tab
  tabDelayMs = 600;
  const beforeConcurrent = received.length;
  const concurrent = await Promise.all(
    Array.from({ length: 5 }, () =>
      client.callTool({ name: "get_project_overview", arguments: {} }),
    ),
  );
  tabDelayMs = 0;
  const errors = concurrent.filter((r) => r.isError === true);
  check(
    "5th concurrent call rejected, only 4 reached the tab",
    errors.length === 1 && received.length - beforeConcurrent === 4,
    `errors=${errors.length} received=${received.length - beforeConcurrent}`,
  );

  await client.close();

  // 7. Revoke: old token dies immediately, tab socket is closed by room
  const wsClosed = new Promise((resolve) => {
    ws.onclose = (event) => resolve(event.code);
    setTimeout(() => resolve(null), 3000);
  });
  const revokeRes = await postState(token, "revoke");
  check("revoke succeeds", revokeRes.ok);
  const afterRevoke = await rawMcp(token, initializeBody);
  check(
    "revoked token rejected with 401",
    afterRevoke.status === 401,
    `got ${afterRevoke.status}`,
  );
  const closeCode = await wsClosed;
  check("room closes tab socket on revoke", closeCode === 4001, `code=${closeCode}`);

  // A revoked token can never be re-enabled
  const reEnable = await postState(token, "enable");
  const reEnableBody = await reEnable.json().catch(() => null);
  check(
    "enable of revoked token rejected with 409",
    reEnable.status === 409 && reEnableBody?.state === "revoked",
    `status=${reEnable.status} body=${JSON.stringify(reEnableBody)}`,
  );

  // 8. Disable: enabled then disabled token gets 403
  const token2 = makeToken();
  await postState(token2, "enable");
  await postState(token2, "disable");
  const disabled = await rawMcp(token2, initializeBody);
  check("disabled token rejected with 403", disabled.status === 403, `got ${disabled.status}`);

  console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error("verify-mcp crashed:", err);
  process.exit(1);
});
