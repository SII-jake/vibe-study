/**
 * 多连接：一个 vibe-study 后端对接多个 Synergy。
 *
 * 每条连接只登记「bridge 入口」（本机端口）与令牌，Synergy 机地址由对面
 * bridge worker 的 TARGET_URL 决定——vibe-study 不关心对面是哪台机器。
 *
 * 默认连接仍从 SYNERGY_BASE_URL 来，保证老部署不改配置就能跑；
 * 额外连接写在 connections.json（gitignored）。
 */
import { readFileSync } from 'node:fs'

import { stripSlash } from './config.mjs'

/** 连接 id 会出现在请求头里，只接受小写字母、数字、下划线与连字符。 */
const ID = /^[a-z0-9][a-z0-9_-]{0,31}$/

const normalize = (item) => {
  const id = String(item?.id ?? '').trim()
  const baseUrl = stripSlash(String(item?.baseUrl ?? '').trim())
  if (!ID.test(id) || baseUrl === '') return null
  return {
    id,
    name: String(item?.name ?? '').trim() || id,
    baseUrl,
    token: String(item?.token ?? '').trim(),
  }
}

/**
 * 读连接表。
 *
 * default 永远存在（可被文件里同 id 的条目覆盖）；文件缺失或损坏时只留 default，
 * 不让一个坏配置文件把整个实验区打挂。
 */
export function loadConnections(config, file) {
  const list = []
  const index = new Map()

  const push = (item) => {
    const conn = normalize(item)
    if (!conn) return
    if (index.has(conn.id)) {
      // 同 id 后者覆盖前者：文件里显式写 default 就能改默认连接的地址
      list[index.get(conn.id)] = conn
      return
    }
    index.set(conn.id, list.length)
    list.push(conn)
  }

  push({ id: 'default', name: '默认', baseUrl: config.synergyBaseUrl, token: config.synergyToken })

  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    if (Array.isArray(parsed)) for (const item of parsed) push(item)
    else console.warn(`[study-api] ${file} 不是数组，已忽略`)
  } catch (cause) {
    if (cause?.code !== 'ENOENT') console.warn(`[study-api] 读取连接表失败：${cause.message}`)
  }

  return list
}

/**
 * GET /api/connections：连接列表 + 在线状态。
 *
 * 探测结果缓存 10 秒：手机端切换面板会反复打开，不能每次都打一遍所有后端。
 */
export function createConnectionsHandler({ connections, bridgeBaseUrl }, fetchImpl = fetch) {
  const TTL = 10_000
  const cache = new Map()
  // 自动发现：bridge /healthz 的在线隧道（10s 缓存）。加一台 Synergy 只要把
  // client 连上，连接表不用改、后端不用重启。
  const health = { at: 0, tunnels: [] }

  return async function connectionsHandler(request, response) {
    const now = Date.now()
    if (now - health.at > TTL) {
      try {
        const res = await fetchImpl(`${stripSlash(bridgeBaseUrl)}/healthz`, {
          signal: AbortSignal.timeout(3000),
        })
        const body = res.ok ? await res.json() : null
        health.tunnels = body?.tunnels && typeof body.tunnels === 'object'
          ? Object.keys(body.tunnels).filter((name) => body.tunnels[name] && ID.test(name))
          : []
      } catch {
        health.tunnels = []
      }
      health.at = now
    }
    const known = new Set(connections.map((conn) => conn.id))
    // 表里的连接如果已经指向 /t/<name>，那个隧道名不再重复发现
    // （例如 gpu4090 → /t/gpu，避免再冒出一条「gpu」）
    for (const conn of connections) {
      const tunnel = /\/t\/([a-z0-9_-]+)\/?$/.exec(conn.baseUrl)
      if (tunnel) known.add(tunnel[1])
    }
    const discovered = health.tunnels
      .filter((name) => !known.has(name))
      .map((name) => ({
        id: name,
        name: name === 'default' ? '默认' : name.charAt(0).toUpperCase() + name.slice(1),
        baseUrl: `${stripSlash(bridgeBaseUrl)}/t/${name}`,
        token: '',
      }))
    const all = [...connections, ...discovered]
    const items = await Promise.all(
      all.map(async (conn) => {
        const hit = cache.get(conn.id)
        if (hit && now - hit.at < TTL) {
          return { id: conn.id, name: conn.name, online: hit.online, latencyMs: hit.latencyMs }
        }
        const started = Date.now()
        let online = false
        try {
          const res = await fetchImpl(`${conn.baseUrl}/global/health`, {
            signal: AbortSignal.timeout(3000),
          })
          online = res.ok
        } catch {
          online = false
        }
        const entry = { at: now, online, latencyMs: Date.now() - started }
        cache.set(conn.id, entry)
        return { id: conn.id, name: conn.name, online, latencyMs: entry.latencyMs }
      }),
    )

    const body = JSON.stringify(items)
    response.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
    })
    response.end(body)
    return true
  }
}