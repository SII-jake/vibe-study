// HTTP-over-WebSocket tunnel framing, shared by server (VPS) and worker (LAN).
// One logical HTTP exchange per numeric `id`, multiplexed over a single tunnel WS.

export type Frame =
  // server -> worker: start a request. `path` includes query string.
  | {
      t: "req";
      id: number;
      method: string;
      path: string;
      headers: Record<string, string>;
    }
  // both directions: streamed body bytes (base64). `end: true` terminates that direction.
  | { t: "body"; id: number; chunk?: string; end?: boolean }
  // worker -> server: response head
  | { t: "res"; id: number; status: number; headers: Record<string, string> }
  // both directions: tear down an in-flight exchange
  | { t: "abort"; id: number }
  // app-level heartbeat
  | { t: "ping"; ts: number }
  | { t: "pong"; ts: number };

export function encode(frame: Frame): string {
  return JSON.stringify(frame);
}

export function decode(raw: string | ArrayBuffer | Uint8Array): Frame {
  const text = typeof raw === "string" ? raw : new TextDecoder().decode(raw);
  return JSON.parse(text) as Frame;
}

export function b64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

export function unb64(chunk: string): Uint8Array {
  return new Uint8Array(Buffer.from(chunk, "base64"));
}

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "transfer-encoding",
  "upgrade",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
]);

export function filterHeaders(
  headers: Headers,
  drop?: string[],
): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    if (HOP_BY_HOP.has(key.toLowerCase())) return;
    if (drop?.includes(key.toLowerCase())) return;
    out[key] = value;
  });
  return out;
}
