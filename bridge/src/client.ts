// LAN side: dials out to the VPS tunnel and forwards every framed request
// to the local Synergy runtime. Frames are pure HTTP-over-WS; no Synergy semantics here.
//
// Env:
//   BRIDGE_URL    e.g. wss://vps.example.com:4091/synergy-tunnel
//   BRIDGE_TOKEN  shared secret with the VPS server
//   TARGET_URL    e.g. http://127.0.0.1:4096 (default)

import {
  b64,
  decode,
  encode,
  filterHeaders,
  unb64,
  type Frame,
} from "./protocol";

const BRIDGE_URL = process.env.BRIDGE_URL;
const TOKEN = process.env.BRIDGE_TOKEN;
const TARGET_URL = (process.env.TARGET_URL ?? "http://127.0.0.1:4096").replace(
  /\/$/,
  "",
);
if (!BRIDGE_URL || !TOKEN) {
  console.error("BRIDGE_URL and BRIDGE_TOKEN are required");
  process.exit(1);
}

interface Exchange {
  abort: AbortController;
  /** 只有带请求体的交换才有 body 流；GET/HEAD 为 null */
  body: ReadableStreamDefaultController<Uint8Array> | null;
}

/**
 * 在途交换，键是隧道里的 id。
 *
 * 每一种交换都必须在这里留一条——包括没有请求体的 GET。这里存的不只是 body 流，
 * 更是 abort 收据：服务器端在客户端断开时发来的 {t:"abort"} 靠它才找得到要取消
 * 哪个 fetch。旧实现对 GET 直接删掉条目（见 handleReq 的历史注释），导致 SSE
 * 客户端一断，client 到上游的流永远不取消，连接持续泄漏直到占满连接池。
 */
const inflight = new Map<number, Exchange>();
let ws: WebSocket | null = null;
let pingTimer: ReturnType<typeof setInterval> | null = null;

function send(frame: Frame) {
  ws?.send(encode(frame));
}

function dropStream(id: number) {
  const ex = inflight.get(id);
  if (!ex) return;
  inflight.delete(id);
  try {
    ex.body?.close();
  } catch {}
}

async function handleReq(frame: Extract<Frame, { t: "req" }>) {
  const abort = new AbortController();
  const hasBody = frame.method !== "GET" && frame.method !== "HEAD";
  const bodyStream = hasBody
    ? new ReadableStream<Uint8Array>({
        start(controller) {
          inflight.set(frame.id, { abort, body: controller });
        },
      })
    : undefined;
  // 没有请求体也要登记：要留的是 abort 收据，不是 body。
  // 旧实现在这里把刚登记的条目整个删掉，于是服务器端的 abort 帧查不到收据、
  // abort() 永不执行——SSE 客户端断开后上游连接永远挂着。
  if (!hasBody) inflight.set(frame.id, { abort, body: null });

  const headers: Record<string, string> = { ...frame.headers };
  delete headers.host;

  try {
    const res = await fetch(`${TARGET_URL}${frame.path}`, {
      method: frame.method,
      headers,
      body: hasBody ? bodyStream : undefined,
      // @ts-expect-error undici/bun streaming request bodies
      duplex: hasBody ? "half" : undefined,
      signal: abort.signal,
    });
    send({
      t: "res",
      id: frame.id,
      status: res.status,
      headers: filterHeaders(res.headers),
    });
    if (!res.body) {
      send({ t: "body", id: frame.id, end: true });
      return;
    }
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        send({ t: "body", id: frame.id, end: true });
        return;
      }
      // Streams each chunk as it arrives — SSE stays live through the tunnel.
      send({ t: "body", id: frame.id, chunk: b64(value) });
    }
  } catch (err) {
    // 被 abort 掉的交换：客户端已经走了，没有收件人，别再往隧道里回 502
    if (abort.signal.aborted) return;
    send({
      t: "res",
      id: frame.id,
      status: 502,
      headers: { "content-type": "application/json" },
    });
    send({
      t: "body",
      id: frame.id,
      chunk: b64(
        new TextEncoder().encode(
          JSON.stringify({ error: "target unreachable", detail: String(err) }),
        ),
      ),
      end: true,
    });
  } finally {
    // 正常收尾（含 SSE 自然结束、出错、被 abort）都把收据摘掉，避免表无界增长
    inflight.delete(frame.id);
  }
}

async function onFrame(raw: string | ArrayBuffer | Uint8Array) {
  let frame: Frame;
  try {
    frame = decode(raw);
  } catch {
    return;
  }
  if (frame.t === "ping") {
    send({ t: "pong", ts: frame.ts });
    return;
  }
  if (frame.t === "pong") return;
  if (frame.t === "req") {
    void handleReq(frame);
    return;
  }
  if (frame.t === "body") {
    const ex = inflight.get(frame.id);
    if (!ex?.body) return;
    try {
      if (frame.chunk) ex.body.enqueue(unb64(frame.chunk));
      if (frame.end) dropStream(frame.id);
    } catch {}
    return;
  }
  if (frame.t === "abort") {
    const ex = inflight.get(frame.id);
    inflight.delete(frame.id);
    ex?.abort.abort();
  }
}

function connect() {
  // Token travels as a percent-encoded ?token= query, never as a header:
  // Bun's WebSocket enforces ByteString headers (non-ASCII throws), and Node
  // decodes inbound headers as latin1, so only the query path is charset-safe.
  const sep = BRIDGE_URL!.includes("?") ? "&" : "?";
  const queryUrl = `${BRIDGE_URL}${sep}token=${encodeURIComponent(TOKEN!)}`;
  ws = new WebSocket(queryUrl);
  bind();
}

function bind() {
  ws!.onopen = () => {
    console.log("[client] tunnel connected");
    if (pingTimer) clearInterval(pingTimer);
    pingTimer = setInterval(() => send({ t: "ping", ts: Date.now() }), 25_000);
  };
  ws!.onmessage = (ev) => void onFrame(ev.data as string);
  ws!.onclose = (ev) => {
    const hint =
      ev.code === 1015
        ? "（TLS 握手失败：bridge 若用自签证书，设 NODE_TLS_REJECT_UNAUTHORIZED=0）"
        : ev.code === 1002
          ? "（token 不匹配：核对 BRIDGE_TOKEN 与 server 端一致）"
          : "";
    console.log(`[client] tunnel closed (${ev.code})`, `retrying…${hint}`);
    teardown();
    setTimeout(connect, 1000);
  };
  ws!.onerror = () => ws?.close();
}

function teardown() {
  if (pingTimer) {
    clearInterval(pingTimer);
    pingTimer = null;
  }
  for (const [id, ex] of inflight) {
    inflight.delete(id);
    ex.abort.abort();
  }
  ws = null;
}

console.log(`[client] dialing ${BRIDGE_URL} -> ${TARGET_URL}`);
connect();
