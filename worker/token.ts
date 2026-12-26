/**
 * Pairing-token handling for agent access.
 *
 * The browser generates a high-entropy token and keeps it in localStorage.
 * The Worker never stores the token: the Durable Object room name is the
 * SHA-256 hash of the token, so presenting a token that hashes to a room
 * is the proof of possession. Tokens travel only in the Authorization
 * header (MCP / state calls) or the WebSocket subprotocol header (browser
 * tab) — never in a URL.
 */

export const TOKEN_PATTERN = /^hna_[A-Za-z0-9_-]{43}$/;
export const WS_SUBPROTOCOL = "hanautai-agent-v1";

export function isValidToken(token: string | null | undefined): token is string {
  return typeof token === "string" && TOKEN_PATTERN.test(token);
}

export function bearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match ? match[1] : null;
}

/** Extract the pairing token from the WebSocket subprotocol header. */
export function wsToken(request: Request): string | null {
  const header = request.headers.get("sec-websocket-protocol");
  if (!header) return null;
  const protocols = header.split(",").map((p) => p.trim());
  if (!protocols.includes(WS_SUBPROTOCOL)) return null;
  return protocols.find((p) => TOKEN_PATTERN.test(p)) ?? null;
}

export async function tokenRoomName(token: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(token),
  );
  const hex = [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `agent:${hex}`;
}

/** Constant-time-ish comparison for equal-length hex strings. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
