// Node.js VPS side of the bridge — same frame protocol as src/server.ts.
//
// 一个 server 实例可以同时接多条隧道：WS 路径 `/synergy-tunnel` 是默认隧道，
// `/synergy-tunnel-<name>` 是命名隧道；HTTP 走 `/t/<name>/...` 前缀（不带前缀
// 走默认）。加一台 Synergy 机因此不需要新开端口、不用改 nginx，只多一个 client。
//
// Requires only the `ws` package:  npm install ws
// Run:
//   BRIDGE_TOKEN=<secret> PORT=4091 BIND=127.0.0.1 node src/server.mjs

import http from "node:http"
import { WebSocketServer } from "ws"

const PORT = Number(process.env.PORT ?? 4091)
const BIND = process.env.BIND ?? "127.0.0.1"
const TOKEN = process.env.BRIDGE_TOKEN
if (!TOKEN) {
  console.error("BRIDGE_TOKEN is required")
  process.exit(1)
}

/** 默认隧道的名字：空串。 */
const DEFAULT_TUNNEL = ""
const NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/

const HOP_BY_HOP = new Set([
  "connection", "keep-alive", "transfer-encoding", "upgrade",
  "proxy-authenticate", "proxy-authorization", "te", "trailer",
])

function toFrameHeaders(headers, drop) {
  const out = {}
  for (const [k, v] of Object.entries(headers)) {
    const key = k.toLowerCase()
    if (HOP_BY_HOP.has(key) || key === drop) continue
    if (typeof v === "string") out[key] = v
  }
  return out
}

function toNodeHeaders(obj) {
  const out = {}
  for (const k of Object.keys(obj ?? {})) {
    if (!HOP_BY_HOP.has(k)) out[k] = obj[k]
  }
  return out
}

/** 隧道名 → client WebSocket；默认隧道用空串。 */
const tunnels = new Map()
/** 在途交换：id -> { res, done, queue, paused, tunnel } */
const pending = new Map()
let nextId = 1

function send(tunnel, frame) {
  const ws = tunnels.get(tunnel)
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(frame))
}

function abortPending(id, message) {
  const p = pending.get(id)
  if (!p) return
  pending.delete(id)
  if (p.done) return
  p.done = true
  if (!p.res.headersSent) {
    p.res.writeHead(502, { "content-type": "application/json" })
    p.res.end(JSON.stringify({ error: message }))
  } else {
    p.res.destroy()
  }
}

/** 只清某条隧道的在途请求：别的隧道断开不能误伤这边。 */
function failTunnel(tunnel, message) {
  for (const [id, p] of pending) {
    if (p.tunnel !== tunnel) continue
    abortPending(id, message)
  }
}

/** WS 路径 → 隧道名；不是隧道路径返回 null。 */
function tunnelNameOf(pathname) {
  if (pathname === "/synergy-tunnel") return DEFAULT_TUNNEL
  const prefix = "/synergy-tunnel-"
  if (!pathname.startsWith(prefix)) return null
  const name = pathname.slice(prefix.length)
  return NAME.test(name) ? name : null
}

/** `/t/<name>/...` → 隧道名 + 去掉前缀的上游路径。 */
function routeOf(pathname) {
  const match = pathname.match(/^\/t\/([a-z0-9][a-z0-9_-]{0,31})(\/.*)?$/)
  if (!match) return { tunnel: DEFAULT_TUNNEL, path: pathname }
  return { tunnel: match[1], path: match[2] ?? "/" }
}

function proxy(req, res) {
  const url = new URL(req.url, "http://localhost")
  const { tunnel, path } = routeOf(url.pathname)
  const ws = tunnels.get(tunnel)
  if (!ws || ws.readyState !== 1) {
    res.writeHead(502, { "content-type": "application/json" })
    res.end(JSON.stringify({ error: `tunnel not connected: ${tunnel || "default"}` }))
    return
  }
  const id = nextId++
  const entry = { res, done: false, queue: [], paused: false, tunnel }
  pending.set(id, entry)

  send(tunnel, {
    t: "req",
    id,
    method: req.method,
    path: path + url.search,
    headers: toFrameHeaders(req.headers, "host"),
  })

  req.on("data", (chunk) => {
    if (!entry.done) send(tunnel, { t: "body", id, chunk: chunk.toString("base64") })
  })
  req.on("end", () => {
    if (!entry.done) send(tunnel, { t: "body", id, end: true })
  })
  req.on("error", () => abortPending(id, "request error"))

  res.on("close", () => {
    if (pending.has(id)) {
      pending.delete(id)
      if (!entry.done) {
        entry.done = true
        send(tunnel, { t: "abort", id })
      }
    }
  })
}

function flush(entry) {
  entry.paused = false
  while (entry.queue.length) {
    const chunk = entry.queue.shift()
    const keepGoing = entry.res.write(chunk)
    if (!keepGoing) {
      entry.paused = true
      entry.res.once("drain", () => flush(entry))
      return
    }
  }
}

function onWorkerFrame(tunnel, raw) {
  let frame
  try {
    frame = JSON.parse(raw.toString())
  } catch {
    return
  }
  if (frame.t === "ping") {
    send(tunnel, { t: "pong", ts: frame.ts })
    return
  }
  if (frame.t === "pong") return
  const p = pending.get(frame.id)
  if (!p || p.done || p.tunnel !== tunnel) return
  if (frame.t === "res") {
    p.res.writeHead(frame.status, toNodeHeaders(frame.headers))
    return
  }
  if (frame.t === "body") {
    if (frame.chunk) {
      const buf = Buffer.from(frame.chunk, "base64")
      if (p.paused) p.queue.push(buf)
      else {
        const keepGoing = p.res.write(buf)
        if (!keepGoing) {
          p.paused = true
          p.res.once("drain", () => flush(p))
        }
      }
    }
    if (frame.end) {
      p.done = true
      pending.delete(frame.id)
      if (p.queue.length) {
        const rest = Buffer.concat(p.queue)
        p.queue = []
        p.res.end(rest)
      } else {
        p.res.end()
      }
    }
    return
  }
  if (frame.t === "abort") {
    abortPending(frame.id, "exchange aborted")
  }
}

const server = http.createServer((req, res) => {
  if (req.url === "/healthz") {
    const connected = {}
    for (const [name, ws] of tunnels) connected[name || "default"] = ws.readyState === 1
    // tunnel 字段保留给既有探活（只看默认隧道）；tunnels 是新加的全量状态
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify({ ok: true, tunnel: connected.default === true, tunnels: connected }))
    return
  }
  proxy(req, res)
})

const wss = new WebSocketServer({ noServer: true })

server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url, "http://localhost")
  const name = tunnelNameOf(url.pathname)
  if (name === null) {
    socket.destroy()
    return
  }
  const auth = req.headers.authorization ?? ""
  const bearer = auth.startsWith("Bearer ") ? auth.slice(7) : null
  const token = bearer ?? url.searchParams.get("token")
  if (token !== TOKEN) {
    socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n")
    socket.destroy()
    return
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    const existing = tunnels.get(name)
    if (existing && existing.readyState === 1) {
      console.log(`[server] replacing existing tunnel (${name || "default"})`)
      failTunnel(name, "tunnel replaced")
      existing.close()
    }
    tunnels.set(name, ws)
    console.log(`[server] tunnel connected (${name || "default"})`)
    ws.on("message", (raw) => onWorkerFrame(name, raw))
    ws.on("close", () => {
      if (tunnels.get(name) === ws) {
        console.log(`[server] tunnel disconnected (${name || "default"})`)
        tunnels.delete(name)
        failTunnel(name, "tunnel disconnected")
      }
    })
    ws.on("error", () => ws.close())
  })
})

server.listen(PORT, BIND, () => {
  console.log(
    `[server] proxy listening on http://${BIND}:${PORT} ` +
      `(default tunnel ws /synergy-tunnel; named ws /synergy-tunnel-<name>, http /t/<name>)`,
  )
})