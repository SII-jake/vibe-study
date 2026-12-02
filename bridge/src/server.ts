// VPS side: reverse proxies a local HTTP port to whichever worker holds the tunnel.
//
//   chatbot ──HTTP──▶ 127.0.0.1:4091 ──(ws /synergy-tunnel)──▶ worker in the LAN ──▶ synergy 4096
//
// Env:
//   PORT          listen port for chatbot traffic (default 4091)
//   BIND          listen address (default 127.0.0.1 — keep loopback on the VPS)
//   BRIDGE_TOKEN  required; workers must present it as Bearer on /synergy-tunnel

import { decode, encode, filterHeaders, unb64, type Frame } from "./protocol";

const PORT = Number(process.env.PORT ?? 4091);
const BIND = process.env.BIND ?? "127.0.0.1";
const TOKEN = process.env.BRIDGE_TOKEN;
if (!TOKEN) {
  console.error("BRIDGE_TOKEN is required");
  process.exit(1);
}

interface Pending {
  onHead(status: number, headers: Record<string, string>): void;
  body: ReadableStreamDefaultController<Uint8Array>;
  fail(err: Error): void;
  done: boolean;
}

let tunnel: { send(data: string): void } | null = null;
const pending = new Map<number, Pending>();
let nextId = 1;

function failAll(err: Error) {
  for (const p of pending.values()) {
    if (!p.done) {
      p.done = true;
      p.fail(err);
    }
  }
  pending.clear();
}

function sendAbort(id: number) {
  tunnel?.send(encode({ t: "abort", id }));
}

async function proxy(req: Request): Promise<Response> {
  const sock = tunnel;
  if (!sock)
    return Response.json({ error: "tunnel not connected" }, { status: 502 });

  const url = new URL(req.url);
  const id = nextId++;
  const headers = filterHeaders(req.headers, ["host"]);
  sock.send(
    encode({
      t: "req",
      id,
      method: req.method,
      path: url.pathname + url.search,
      headers,
    }),
  );

  if (req.body) {
    (async () => {
      const reader = req.body!.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          sock.send(encode({ t: "body", id, end: true }));
          return;
        }
        sock.send(
          encode({
            t: "body",
            id,
            chunk: Buffer.from(value).toString("base64"),
          }),
        );
      }
    })().catch(() => sendAbort(id));
  }

  return new Promise<Response>((resolve, reject) => {
    let settled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        pending.set(id, {
          body: controller,
          done: false,
          onHead(status, headers) {
            settled = true;
            resolve(new Response(stream, { status, headers }));
          },
          fail(err) {
            try {
              controller.error(err);
            } catch {}
            if (!settled) reject(err);
          },
        });
      },
      cancel() {
        const p = pending.get(id);
        if (p && !p.done) {
          p.done = true;
          pending.delete(id);
          sendAbort(id);
        }
      },
    });
  });
}

function onWorkerFrame(frame: Frame) {
  if (frame.t === "ping") {
    tunnel?.send(encode({ t: "pong", ts: frame.ts }));
    return;
  }
  if (frame.t === "pong") return;
  const p = pending.get(frame.id);
  if (!p || p.done) return;
  if (frame.t === "res") {
    p.onHead(frame.status, filterHeaders(new Headers(frame.headers)));
    return;
  }
  if (frame.t === "body") {
    if (frame.chunk) p.body.enqueue(unb64(frame.chunk));
    if (frame.end) {
      p.done = true;
      pending.delete(frame.id);
      try {
        p.body.close();
      } catch {}
    }
    return;
  }
  if (frame.t === "abort") {
    p.done = true;
    pending.delete(frame.id);
    p.fail(new Error("exchange aborted by worker"));
  }
}

const server = Bun.serve({
  port: PORT,
  hostname: BIND,
  fetch(req, srv) {
    const url = new URL(req.url);
    if (url.pathname === "/healthz") {
      return Response.json({ ok: true, tunnel: tunnel !== null });
    }
    if (url.pathname === "/synergy-tunnel") {
      const auth = req.headers.get("authorization");
      const token =
        auth === `Bearer ${TOKEN}` ? TOKEN : url.searchParams.get("token");
      if (token !== TOKEN) return new Response("unauthorized", { status: 401 });
      if (srv.upgrade(req, { data: {} })) return;
      return new Response("upgrade failed", { status: 400 });
    }
    return proxy(req);
  },
  websocket: {
    open(ws) {
      if (tunnel) {
        console.log("[server] replacing existing tunnel");
        failAll(new Error("tunnel replaced"));
        pending.clear();
      }
      tunnel = ws;
      console.log("[server] tunnel connected");
    },
    message(ws, raw) {
      let frame: Frame;
      try {
        frame = decode(raw as string);
      } catch {
        return;
      }
      onWorkerFrame(frame);
    },
    close() {
      console.log("[server] tunnel disconnected");
      tunnel = null;
      failAll(new Error("tunnel disconnected"));
    },
  },
});

console.log(
  `[server] proxy listening on http://${BIND}:${server.port} (tunnel ws at /synergy-tunnel)`,
);
