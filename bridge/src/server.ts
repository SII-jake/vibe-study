// VPS side: reverse proxies a local HTTP port to whichever client holds the tunnel.
//
// 一个实例可同时接多条隧道：WS `/synergy-tunnel` 是默认，`/synergy-tunnel-<name>`
// 是命名隧道；HTTP 走 `/t/<name>/...`（不带前缀走默认）。加一台 Synergy 机
// 不用新开端口、不用改 nginx，只多一个 client。
//
// Env:
//   PORT          listen port for chatbot traffic (default 4091)
//   BIND          listen address (default 127.0.0.1 — keep loopback on the VPS)
//   BRIDGE_TOKEN  required; clients must present it as Bearer on the tunnel path

import { decode, encode, filterHeaders, unb64, type Frame } from "./protocol";

const PORT = Number(process.env.PORT ?? 4091);
const BIND = process.env.BIND ?? "127.0.0.1";
const TOKEN = process.env.BRIDGE_TOKEN;
if (!TOKEN) {
  console.error("BRIDGE_TOKEN is required");
  process.exit(1);
}

const DEFAULT_TUNNEL = "";
const NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;

interface Pending {
  tunnel: string;
  onHead(status: number, headers: Record<string, string>): void;
  body: ReadableStreamDefaultController<Uint8Array>;
  fail(err: Error): void;
  done: boolean;
}

interface Tunnel {
  send(data: string): void;
}

const tunnels = new Map<string, Tunnel>();
const pending = new Map<number, Pending>();
let nextId = 1;

/** 只清某条隧道的在途请求：别的隧道断开不能误伤这边。 */
function failTunnel(tunnel: string, err: Error) {
  for (const [id, p] of pending) {
    if (p.tunnel !== tunnel) continue;
    if (!p.done) {
      p.done = true;
      p.fail(err);
    }
    pending.delete(id);
  }
}

function sendAbort(tunnel: string, id: number) {
  tunnels.get(tunnel)?.send(encode({ t: "abort", id }));
}

/** `/t/<name>/...` → 隧道名 + 去掉前缀的上游路径。 */
function routeOf(pathname: string): { tunnel: string; path: string } {
  const match = pathname.match(/^\/t\/([a-z0-9][a-z0-9_-]{0,31})(\/.*)?$/);
  if (!match) return { tunnel: DEFAULT_TUNNEL, path: pathname };
  return { tunnel: match[1], path: match[2] ?? "/" };
}

/** WS 路径 → 隧道名；不是隧道路径返回 null。 */
function tunnelNameOf(pathname: string): string | null {
  if (pathname === "/synergy-tunnel") return DEFAULT_TUNNEL;
  const prefix = "/synergy-tunnel-";
  if (!pathname.startsWith(prefix)) return null;
  const name = pathname.slice(prefix.length);
  return NAME.test(name) ? name : null;
}

async function proxy(req: Request, tunnel: string, path: string): Promise<Response> {
  const sock = tunnels.get(tunnel);
  if (!sock) {
    return Response.json(
      { error: `tunnel not connected: ${tunnel || "default"}` },
      { status: 502 },
    );
  }

  const url = new URL(req.url);
  const id = nextId++;
  const headers = filterHeaders(req.headers, ["host"]);
  sock.send(
    encode({
      t: "req",
      id,
      method: req.method,
      path: path + url.search,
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
    })().catch(() => sendAbort(tunnel, id));
  }

  return new Promise<Response>((resolve, reject) => {
    let settled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        pending.set(id, {
          tunnel,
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
          sendAbort(tunnel, id);
        }
      },
    });
  });
}

function onWorkerFrame(tunnel: string, frame: Frame) {
  if (frame.t === "ping") {
    tunnels.get(tunnel)?.send(encode({ t: "pong", ts: frame.ts }));
    return;
  }
  if (frame.t === "pong") return;
  const p = pending.get(frame.id);
  if (!p || p.done || p.tunnel !== tunnel) return;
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
    p.fail(new Error("exchange aborted by client"));
  }
}

const server = Bun.serve({
  port: PORT,
  hostname: BIND,
  fetch(req, srv) {
    const url = new URL(req.url);
    if (url.pathname === "/healthz") {
      const connected: Record<string, boolean> = {};
      for (const name of tunnels.keys()) connected[name || "default"] = true;
      // tunnel 字段保留给既有探活（只看默认隧道）；tunnels 是新加的全量状态
      return Response.json({ ok: true, tunnel: connected.default === true, tunnels: connected });
    }
    const name = tunnelNameOf(url.pathname);
    if (name !== null) {
      const auth = req.headers.get("authorization");
      const token =
        auth === `Bearer ${TOKEN}` ? TOKEN : url.searchParams.get("token");
      if (token !== TOKEN) return new Response("unauthorized", { status: 401 });
      if (srv.upgrade(req, { data: { name } })) return;
      return new Response("upgrade failed", { status: 400 });
    }
    const route = routeOf(url.pathname);
    return proxy(req, route.tunnel, route.path);
  },
  websocket: {
    open(ws) {
      const name = (ws.data as { name: string }).name ?? DEFAULT_TUNNEL;
      const existing = tunnels.get(name);
      if (existing) {
        console.log(`[server] replacing existing tunnel (${name || "default"})`);
        failTunnel(name, new Error("tunnel replaced"));
        existing.close?.();
      }
      tunnels.set(name, ws);
      console.log(`[server] tunnel connected (${name || "default"})`);
    },
    message(ws, raw) {
      const name = (ws.data as { name: string }).name ?? DEFAULT_TUNNEL;
      let frame: Frame;
      try {
        frame = decode(raw as string);
      } catch {
        return;
      }
      onWorkerFrame(name, frame);
    },
    close(ws) {
      const name = (ws.data as { name: string }).name ?? DEFAULT_TUNNEL;
      if (tunnels.get(name) === ws) {
        console.log(`[server] tunnel disconnected (${name || "default"})`);
        tunnels.delete(name);
        failTunnel(name, new Error("tunnel disconnected"));
      }
    },
  },
});

console.log(
  `[server] proxy listening on http://${BIND}:${server.port} ` +
    `(default tunnel ws /synergy-tunnel; named ws /synergy-tunnel-<name>, http /t/<name>)`,
);