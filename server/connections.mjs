/**
 * 多连接：一个 vibe-study 后端对接多个 Synergy。
 *
 * 每条连接只登记「bridge 入口」（本机端口）与令牌，Synergy 机地址由对面
 * bridge worker 的 TARGET_URL 决定——vibe-study 不关心对面是哪台机器。
 *
 * 默认连接仍从 SYNERGY_BASE_URL 来，保证老部署不改配置就能跑；
 * 额外连接写在 connections.json（gitignored）。
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

import { stripSlash } from './config.mjs'

/** 连接 id 会出现在请求头里，只接受小写字母、数字、下划线与连字符。 */
const ID = /^[a-z0-9][a-z0-9_-]{0,31}$/

/** 离线多久就从选择列表里清掉：7 天（用户 2026-12-17：长时间 offline 的就清掉）。 */
export const OFFLINE_HIDE_MS = 7 * 24 * 3600 * 1000

/** 上线记录落盘的最小间隔：在线时间只需精确到天，不必每次探测都写盘。 */
const SAVE_INTERVAL_MS = 60_000

/**
 * 每条连接的上线记录：{ [id]: { firstSeenAt, lastOnlineAt? } }。
 *
 * 为什么落盘：判断「离线多久」跨天，而服务端每次部署都会重启——只在内存里记，
 * 计时器永远从 0 开始，永远清不掉。文件损坏按空记录起步，不拖死整个服务。
 */
function readSeen(filePath) {
  if (!filePath) return {}
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
    const entries =
      parsed && typeof parsed === 'object' && parsed.connections && typeof parsed.connections === 'object'
        ? parsed.connections
        : {}
    const seen = {}
    for (const [id, value] of Object.entries(entries)) {
      if (!ID.test(id) || !value || typeof value !== 'object') continue
      const firstSeenAt = Number(value.firstSeenAt)
      const lastOnlineAt = Number(value.lastOnlineAt)
      seen[id] = {
        firstSeenAt: Number.isFinite(firstSeenAt) ? firstSeenAt : undefined,
        lastOnlineAt: Number.isFinite(lastOnlineAt) ? lastOnlineAt : undefined,
      }
    }
    return seen
  } catch {
    return {}
  }
}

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
 * 离线太久的连接不再返回（选择列表里清掉）；重新上线会自动回来。
 */
export function createConnectionsHandler(
  { connections, bridgeBaseUrl, stateFile = null, offlineHideMs = OFFLINE_HIDE_MS },
  fetchImpl = fetch,
) {
  const TTL = 10_000
  const cache = new Map()
  // 自动发现：bridge /healthz 的在线隧道（10s 缓存）。加一台 Synergy 只要把
  // client 连上，连接表不用改、后端不用重启。
  const health = { at: 0, tunnels: [] }
  /** 上线记录：stateFile 为空时只在内存里（测试用），有文件时跨重启保留 */
  const seen = readSeen(stateFile)
  let lastSavedAt = 0

  const saveSeen = (now) => {
    if (!stateFile || now - lastSavedAt < SAVE_INTERVAL_MS) return
    try {
      mkdirSync(dirname(stateFile), { recursive: true })
      const tempPath = `${stateFile}.tmp`
      writeFileSync(tempPath, JSON.stringify({ connections: seen }), 'utf8')
      renameSync(tempPath, stateFile)
      lastSavedAt = now
    } catch (cause) {
      console.warn(`[study-api] 写连接上线记录失败：${cause.message}`)
    }
  }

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

    // 记上线时间：离线的连接从最后一次在线算起，从没在线过的从第一次见到算起
    // （刚加进来的离线连接不能立刻消失）。
    for (const item of items) {
      const entry = seen[item.id] ?? {}
      if (entry.firstSeenAt === undefined) entry.firstSeenAt = now
      if (item.online) entry.lastOnlineAt = now
      seen[item.id] = entry
    }
    saveSeen(now)

    const visible = items.filter((item) => {
      if (item.online) return true
      const entry = seen[item.id]
      const offlineSince = entry.lastOnlineAt ?? entry.firstSeenAt ?? now
      return now - offlineSince <= offlineHideMs
    })

    const body = JSON.stringify(visible)
    response.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
    })
    response.end(body)
    return true
  }
}