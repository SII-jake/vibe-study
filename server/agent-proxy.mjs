import { stripSlash } from './config.mjs'

/**
 * Synergy 转发层：把手机的 /api/agent/* 映射到本机回环的 Synergy Runtime。
 *
 * 为什么是白名单而不是整段透传：Synergy 有三百多个端点，含 /global/dispose、
 * /global/storage/*、/config 写入、DELETE /session/{id} 这类管理动作。整段透传
 * 等于把「持有共享口令即可销毁 runtime」开放到公网入口。这里逐条显式映射，
 * 未列出的路径一律 404，新增能力必须显式扩表。
 *
 * 安全边界：上游地址与 token 只存在于本服务，客户端不能指定目标，也不能用
 * 自带的 authorization 冒充（会被服务端 token 覆盖或清除）。
 */

/** 请求体上限：与主 handler 同量级即可；Synergy 的 prompt 也带不了这么大。 */
const DEFAULT_MAX_BODY_BYTES = 32 * 1024 * 1024

/** 路径段只接受安全字符：挡住斜杠、点段与编码后的分隔符。 */
const SEGMENT = /^[A-Za-z0-9_-]+$/

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload)
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  })
  response.end(body)
}

function readBody(request, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    request.on('data', (chunk) => {
      size += chunk.length
      if (size > maxBytes) {
        chunks.length = 0
        reject(Object.assign(new Error('请求体过大'), { tooLarge: true }))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    request.on('error', reject)
  })
}

/** 把手机侧的查询串按白名单重写：只透传上游认得的键，其余丢弃。 */
function queryOf(searchParams, keys) {
  const out = new URLSearchParams()
  for (const key of keys) {
    const value = searchParams.get(key)
    if (value !== null && value !== '') out.set(key, value)
  }
  return out.toString()
}

const SCOPE_KEYS = ['scopeID', 'directory']

/** 路由表：每项负责匹配形状、重写目标路径与查询串，可改写请求体。 */
const ROUTES = [
  {
    method: 'GET',
    match: (parts) => (parts.length === 1 && parts[0] === 'projects' ? {} : null),
    rewrite: (_m, { query }) => ({ path: '/scope', query }),
  },
  {
    method: 'GET',
    match: (parts) => (parts.length === 1 && parts[0] === 'recent' ? {} : null),
    rewrite: (_m, { query }) => {
      const limit = Math.min(Math.max(Number(query.get('limit') ?? 10) || 10, 1), 50)
      const params = new URLSearchParams({
        sortBy: 'updated',
        sortDir: 'desc',
        archived: 'exclude',
        limit: String(limit),
      })
      return { path: '/global/session', query: params.toString() }
    },
  },
  {
    method: 'GET',
    match: (parts) => (parts.length === 1 && parts[0] === 'sessions' ? {} : null),
    rewrite: (_m, { query }) => ({ path: '/session', query: queryOf(query, SCOPE_KEYS) }),
  },
  {
    method: 'POST',
    match: (parts) => (parts.length === 1 && parts[0] === 'sessions' ? {} : null),
    rewrite: (_m, { query }) => ({ path: '/session', query: queryOf(query, SCOPE_KEYS) }),
    // 档位由服务端钉死：客户端传什么都不算数，避免被改回 guarded 后卡住等人批准
    transformBody: (body) => ({ ...body, controlProfile: 'full_access' }),
  },
  {
    method: 'GET',
    match: (parts) =>
      parts.length === 3 && parts[0] === 'sessions' && parts[2] === 'messages'
        ? { sessionID: parts[1] }
        : null,
    // limit 必须透传：单个会话动辄上百条消息、实测一次可达 2.4 MB，
    // 不限制条数手机会直接卡住；上游按 limit 只取最近的若干条。
    rewrite: ({ sessionID }, { query }) => ({
      path: `/session/${sessionID}/message`,
      query: queryOf(query, [...SCOPE_KEYS, 'limit']),
    }),
  },
  {
    method: 'POST',
    match: (parts) =>
      parts.length === 3 && parts[0] === 'sessions' && parts[2] === 'messages'
        ? { sessionID: parts[1] }
        : null,
    // 必须走 /input（立即返回 started/queued）；/message 会阻塞到回复完成
    rewrite: ({ sessionID }, { query }) => ({
      path: `/session/${sessionID}/input`,
      query: queryOf(query, SCOPE_KEYS),
    }),
  },
  {
    method: 'POST',
    match: (parts) =>
      parts.length === 3 && parts[0] === 'sessions' && parts[2] === 'abort'
        ? { sessionID: parts[1] }
        : null,
    rewrite: ({ sessionID }, { query }) => ({
      path: `/session/${sessionID}/abort`,
      query: queryOf(query, SCOPE_KEYS),
    }),
  },
  {
    method: 'GET',
    match: (parts) => (parts.length === 1 && parts[0] === 'questions' ? {} : null),
    rewrite: (_m, { query }) => ({ path: '/question', query: queryOf(query, SCOPE_KEYS) }),
  },
  {
    method: 'POST',
    match: (parts) =>
      parts.length === 3 && parts[0] === 'questions' && (parts[2] === 'reply' || parts[2] === 'reject')
        ? { requestID: parts[1], action: parts[2] }
        : null,
    rewrite: ({ requestID, action }, { query }) => ({
      path: `/question/${requestID}/${action}`,
      query: queryOf(query, SCOPE_KEYS),
    }),
  },
  {
    method: 'GET',
    match: (parts) => (parts.length === 1 && parts[0] === 'permissions' ? {} : null),
    rewrite: (_m, { query }) => ({
      path: '/permission',
      query: queryOf(query, [...SCOPE_KEYS, 'sessionID']),
    }),
  },
  {
    method: 'POST',
    match: (parts) =>
      parts.length === 3 && parts[0] === 'permissions' && parts[2] === 'reply'
        ? { requestID: parts[1] }
        : null,
    rewrite: ({ requestID }, { query }) => ({
      path: `/permission/${requestID}/reply`,
      query: queryOf(query, SCOPE_KEYS),
    }),
  },
  {
    method: 'GET',
    match: (parts) => (parts.length === 1 && parts[0] === 'events' ? {} : null),
    rewrite: (_m, { query }) => ({ path: '/event', query: queryOf(query, SCOPE_KEYS) }),
    stream: true,
  },
]

/**
 * 创建转发处理器。opts.baseUrl 为本机回环的 Synergy 地址（默认 4091）；
 * opts.token 存在时每请求带 Bearer，客户端自带的 authorization 一律被覆盖。
 * 返回 false 表示不属于本处理器（交给下游），与 authHandler 的约定一致。
 */
export function createAgentProxyHandler(opts = {}, fetchImpl = fetch) {
  const baseUrl = stripSlash(opts.baseUrl ?? 'http://127.0.0.1:4091')
  const token = (opts.token ?? '').trim()
  const maxBodyBytes = opts.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
  const prefix = '/api/agent'

  return async function agentProxyHandler(request, response) {
    const url = new URL(request.url, 'http://localhost')
    if (url.pathname !== prefix && !url.pathname.startsWith(`${prefix}/`)) return false

    const rest = url.pathname.slice(prefix.length).replace(/^\//, '')
    const parts = rest === '' ? [] : rest.split('/')
    const safe = parts.every((part) => SEGMENT.test(part))

    const route = safe
      ? ROUTES.find((candidate) => candidate.method === request.method && candidate.match(parts) !== null)
      : undefined
    if (!route) {
      sendJson(response, 404, { error: '未知路径' })
      return true
    }

    const target = route.rewrite(route.match(parts), { query: url.searchParams })
    const upstreamUrl = `${baseUrl}${target.path}${target.query ? `?${target.query}` : ''}`

    const headers = { Accept: request.headers.accept ?? '*/*' }
    // 固定 identity：隧道的压缩字节与其 content-encoding 声明不一致，协商 gzip
    // 会让 undici 按声明解压并报 incorrect header check。不压缩也能跑，且能避开。
    headers['Accept-Encoding'] = 'identity'
    if (token !== '') headers.Authorization = `Bearer ${token}`

    let body
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      let raw
      try {
        raw = await readBody(request, maxBodyBytes)
      } catch (cause) {
        if (cause.tooLarge) sendJson(response, 413, { error: '请求体过大', limit: maxBodyBytes })
        else sendJson(response, 400, { error: '读取请求体失败' })
        return true
      }
      if (raw !== '') {
        let parsed
        try {
          parsed = JSON.parse(raw)
        } catch {
          sendJson(response, 400, { error: '请求体不是合法 JSON' })
          return true
        }
        body = JSON.stringify(route.transformBody ? route.transformBody(parsed) : parsed)
        headers['Content-Type'] = 'application/json'
      }
    }

    // 客户端断开时中止上游，别让 SSE 悬挂在隧道上
    const controller = new AbortController()
    const abort = () => controller.abort()
    response.on('close', abort)

    let upstream
    try {
      upstream = await fetchImpl(upstreamUrl, {
        method: request.method,
        headers,
        body,
        signal: controller.signal,
      })
    } catch (cause) {
      response.off('close', abort)
      if (cause && cause.name === 'AbortError') return true
      sendJson(response, 502, { error: `无法连接 Synergy：${cause.message}` })
      return true
    }

    const contentType = upstream.headers.get('content-type') ?? 'application/octet-stream'

    if (route.stream && upstream.body) {
      // 原样逐块转发：SSE 的帧边界由上游决定，不做二次切分
      response.writeHead(upstream.status, {
        'Content-Type': contentType,
        'Cache-Control': 'no-cache, no-transform',
        'X-Accel-Buffering': 'no',
      })
      const reader = upstream.body.getReader()
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          response.write(value)
        }
      } catch {
        // 客户端先断或上游中断
      } finally {
        try {
          await reader.cancel()
        } catch {
          // 已结束
        }
        response.off('close', abort)
        response.end()
      }
      return true
    }

    let payload
    try {
      payload = Buffer.from(await upstream.arrayBuffer())
    } catch (cause) {
      response.off('close', abort)
      if (cause && cause.name === 'AbortError') return true
      sendJson(response, 502, { error: `读取 Synergy 响应失败：${cause.message}` })
      return true
    }
    response.off('close', abort)

    // 状态码与响应体原样透传：502 的 tunnel not connected / target unreachable
    // 是既有语义，客户端据此提示「主机离线」，不要改写。
    const headersOut = {
      'Content-Type': contentType,
      'Content-Length': payload.length,
      'Cache-Control': 'no-store',
    }
    for (const name of ['x-synergy-seq', 'x-synergy-epoch']) {
      const value = upstream.headers.get(name)
      if (value !== null) headersOut[name] = value
    }
    response.writeHead(upstream.status, headersOut)
    response.end(payload)
    return true
  }
}
