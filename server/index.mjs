import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { isConfigured, loadServerConfig, withEnvSource } from './config.mjs'
import { createHandler } from './handler.mjs'
import { createNodeStore } from './node-store.mjs'
import { createAutoTagRunner, createAutoTagScheduler } from './auto-tag.mjs'
import { createAppVersionHandler } from './app-version.mjs'
import { createStaticHandler } from './static.mjs'
import { createAuthHandler } from './auth.mjs'
import { createAgentProxyHandler } from './agent-proxy.mjs'
import { createConnectionsHandler, loadConnections } from './connections.mjs'
import { createViewTokens } from './view-token.mjs'

const here = dirname(fileURLToPath(import.meta.url))

const config = loadServerConfig(withEnvSource(process.env, () => readFileSync(join(here, '.env'), 'utf8')))
const port = Number(process.env.PORT ?? 8787)
const host = process.env.HOST ?? '127.0.0.1'
/** 产物目录默认取仓库内 dist，可用 DIST_DIR 覆盖；反向代理只认端口，不认路径。 */
const distDir = process.env.DIST_DIR ?? join(here, '..', 'dist')

if (!isConfigured(config)) {
  console.warn('[study-api] 未配置 AI_API_KEY 或 AI_MODEL，/api/chat 将返回 503。')
}

const nodeStore = createNodeStore()
const autoTag = createAutoTagRunner({
  nodeStore,
  config,
  stateFile: join(here, 'data', 'auto-tag-state.json'),
  log: (message) => console.log(message),
})
const apiHandler = createHandler(config, fetch, { distDir, nodeStore, autoTag })
const appVersionHandler = createAppVersionHandler(distDir)
const staticHandler = createStaticHandler(distDir, { auth: config.auth })
/** 连接表：默认连接来自 SYNERGY_BASE_URL，额外后端写在 server/connections.json。 */
const connections = loadConnections(config, join(here, 'connections.json'))
/** Synergy 实验视图转发：白名单映射到本机 bridge 入口，未列出的路径 404。 */
/**
 * 查看令牌：sandbox iframe 与 pdf.js 的请求在安卓 WebView 上不带会话 Cookie，
 * 查看前缀因此改按短期令牌鉴权（见 view-token.mjs）。
 */
const viewTokens = createViewTokens()
const agentHandler = createAgentProxyHandler({
  connections,
  baseUrl: config.synergyBaseUrl,
  viewTokens,
})
const connectionsHandler = createConnectionsHandler({
  connections,
  bridgeBaseUrl: config.synergyBaseUrl,
  // 上线记录落盘：离线多久要跨天、跨重启累计（server/data/ 已 gitignore）
  stateFile: join(here, 'data', 'connections-state.json'),
})
/** /api/agent/* 与其它 /api 共用同一道登录门卫：先过门，再交给各自处理器。 */
const apiOrAgent = async (request, response) => {
  const { pathname } = new URL(request.url, 'http://localhost')
  if (pathname === '/api/connections') {
    await connectionsHandler(request, response)
    return true
  }
  // 换查看令牌：这个端点本身要求登录，否则谁都能给自己换一枚
  if (pathname === '/api/agent/files/view-token') {
    if (request.method !== 'POST') {
      response.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify({ error: '方法不被允许' }))
      return true
    }
    const body = JSON.stringify({ token: viewTokens.mint() })
    response.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
    })
    response.end(body)
    return true
  }
  if ((await agentHandler(request, response)) === false) return apiHandler(request, response)
  return true
}
const authHandler = createAuthHandler(config.auth, apiOrAgent)

// 每晚自动打标签（Asia/Shanghai 22:00 起，每晚一次）；启动时也会检查一次
createAutoTagScheduler(autoTag)

createServer((request, response) => {
  const { pathname } = new URL(request.url, 'http://localhost')
  // 壳内检查更新专用端点：与 /api/chat 的 AI 配置无关，未配密钥也要可用
  if (pathname === '/api/app-version') {
    void appVersionHandler(request, response)
    return
  }
  if (pathname === '/api' || pathname.startsWith('/api/')) {
    void authHandler(request, response)
    return
  }
  // chat-demo 基座的官方 Messages 代理：与 /api 同一鉴权链（门卫关闭时直通）
  if (pathname.startsWith('/anthropic/')) {
    void authHandler(request, response)
    return
  }
  void staticHandler(request, response)
}).listen(port, host, () => {
  console.log(`[study-api] 监听 http://${host}:${port}`)
  console.log(`[study-api] 上游 ${config.baseUrl || '(未配置)'}，模型 ${config.model || '(未配置)'}`)
  console.log(`[study-api] 静态产物 ${distDir}`)
  console.log(`[study-api] 登录门卫 ${config.auth.enabled ? `开启（口令来自 ACCESS_PASSWORD，会话 ${config.auth.ttlDays} 天）` : '关闭（内网自用）'}`)
  console.log(`[study-api] Synergy 实验视图 ${config.synergyBaseUrl}${config.synergyToken ? '（带 token）' : ''}`)
})
