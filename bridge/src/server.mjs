// Node.js VPS side of the bridge — same /synergy-tunnel WS protocol as src/server.ts.
// VGA: chatbot ──HTTP──▶ 127.0.0.1:4091 ──(ws /synergy-tunnel)──▶ worker in the LAN ──▶ synergy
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

let tunnel = null           // the single worker WebSocket
const pending = new Map()   // id -> { res, done, queue, paused }
let nextId = 1

function send(frame) {
  if (tunnel && tunnel.readyState === 1) tunnel.send(JSON.stringify(frame))
}

function cleanup(id) {
  const p = pending.get(id)
  if (!p) return
  pending.delete(id)
  if (!p.done) {
    p.done = true
    if (!p.res.headersSent) {
      p.res.writeHead(502, { "content-type": "application/json" })
      p.res.end(JSON.stringify({ error: "exchange aborted" }))
    } else {
      p.res.destroy()
    }
  }
}

function failAll(message) {
  for (const [id, p] of pending) {
    pending.delete(id)
    if (p.done) continue
    p.done = true
    if (!p.res.headersSent) {
      p.res.writeHead(502, { "content-type": "application/json" })
      p.res.end(JSON.stringify({ error: message }))
    } else {
      p.res.destroy()
    }
  }
}

function proxy(req, res) {
  if (!tunnel || tunnel.readyState !== 1) {
    res.writeHead(502, { "content-type": "application/json" })
    res.end(JSON.stringify({ error: "tunnel not connected" }))
    return
  }
  const url = new URL(req.url, "http://localhost")
  const id = nextId++
  const entry = { res, done: false, queue: [], paused: false }
  pending.set(id, entry)

  send({ t: "req", id, method: req.method, path: url.pathname + url.search, headers: toFrameHeaders(req.headers, "host") })

  req.on("data", (chunk) => {
    if (!entry.done) send({ t: "body", id, chunk: chunk.toString("base64") })
  })
  req.on("end", () => {
    if (!entry.done) send({ t: "body", id, end: true })
  })
  req.on("error", () => cleanup(id))

  res.on("close", () => {
    if (pending.has(id)) {
      pending.delete(id)
      if (!entry.done) {
        entry.done = true
        send({ t: "abort", id })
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

function onWorkerFrame(raw) {
  let frame
  try {
    frame = JSON.parse(raw.toString())
  } catch {
    return
  }
  if (frame.t === "ping") {
    send({ t: "pong", ts: frame.ts })
    return
  }
  if (frame.t === "pong") return
  const p = pending.get(frame.id)
  if (!p || p.done) return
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
        // drain remaining buffered chunks, then end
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
    cleanup(frame.id)
  }
}

const server = http.createServer((req, res) => {
  if (req.url === "/healthz") {
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify({ ok: true, tunnel: tunnel !== null && tunnel.readyState === 1 }))
    return
  }
  proxy(req, res)
})

const wss = new WebSocketServer({ noServer: true })

server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url, "http://localhost")
  if (url.pathname !== "/synergy-tunnel") {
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
    if (tunnel && tunnel.readyState === 1) {
      console.log("[server] replacing existing tunnel")
      failAll("tunnel replaced")
      tunnel.close()
    }
    tunnel = ws
    console.log("[server] tunnel connected")
    ws.on("message", onWorkerFrame)
    ws.on("close", () => {
      if (tunnel === ws) {
        console.log("[server] tunnel disconnected")
        tunnel = null
        failAll("tunnel disconnected")
      }
    })
    ws.on("error", () => ws.close())
  })
})

server.listen(PORT, BIND, () => {
  console.log(`[server] proxy listening on http://${BIND}:${PORT} (tunnel ws at /synergy-tunnel)`)
})
