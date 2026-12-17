/**
 * /api/connections 自动发现（用户 2026-12-09：不想每次加 Synergy 都改表重启）。
 *
 * bridge /healthz 里在线的隧道自动补进连接列表；连接表只保留显示名/顺序的
 * 覆盖能力，不再是必填项。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createConnectionsHandler, OFFLINE_HIDE_MS } from '../server/connections.mjs'

function runHandler(handler) {
  const chunks = []
  let status = 0
  const response = {
    writeHead(code) {
      status = code
    },
    end(body) {
      chunks.push(body)
    },
  }
  return handler({ url: '/api/connections', method: 'GET' }, response).then(() => ({
    status,
    body: JSON.parse(chunks.join('')),
  }))
}

const healthzReply = (tunnels) => async (input) => {
  const url = String(input)
  if (url.endsWith('/healthz')) {
    return { ok: true, json: async () => ({ ok: true, tunnel: true, tunnels }) }
  }
  return { ok: true, json: async () => ({ ok: true }) }
}

describe('/api/connections 自动发现隧道', () => {
  it('healthz 里在线但表里没有的隧道会自动出现', async () => {
    const handler = createConnectionsHandler(
      {
        connections: [{ id: 'default', name: '默认', baseUrl: 'http://127.0.0.1:4091', token: '' }],
        bridgeBaseUrl: 'http://127.0.0.1:4091',
      },
      healthzReply({ default: true, mac: true }),
    )

    const { status, body } = await runHandler(handler)

    expect(status).toBe(200)
    expect(body.map((item) => item.id)).toEqual(['default', 'mac'])
    const mac = body.find((item) => item.id === 'mac')
    expect(mac).toMatchObject({ name: 'Mac', online: true })
  })

  it('bridge 探活失败时退回连接表，不抛错', async () => {
    const handler = createConnectionsHandler(
      {
        connections: [{ id: 'default', name: '默认', baseUrl: 'http://127.0.0.1:4091', token: '' }],
        bridgeBaseUrl: 'http://127.0.0.1:4091',
      },
      async () => {
        throw new Error('bridge down')
      },
    )

    const { status, body } = await runHandler(handler)

    expect(status).toBe(200)
    expect(body.map((item) => item.id)).toEqual(['default'])
    expect(body[0].online).toBe(false)
  })
})


/**
 * 长时间离线的连接从选择列表里清掉（用户 2026-12-17：比如 7 天）。
 *
 * 判断「离线多久」要跨天，而服务端每次部署都会重启——上线记录必须落盘，
 * 只在内存里记的话计时器永远从 0 开始，永远清不掉。
 */
describe('长时间离线的连接从选择列表里清掉', () => {
  const DAY = 24 * 3600 * 1000
  const start = new Date('2026-12-01T00:00:00Z')

  afterEach(() => {
    vi.useRealTimers()
  })

  const table = () => [
    { id: 'default', name: '默认', baseUrl: 'http://127.0.0.1:4091', token: '' },
    { id: 'gpu', name: 'GPU', baseUrl: 'http://127.0.0.1:4092', token: '' },
  ]

  /** 两个连接里 default 恒在线；gpu 的在线状态由 gpuOnline 决定 */
  const reply = (state) => async (input) => {
    const url = String(input)
    if (url.endsWith('/healthz')) {
      return { ok: true, json: async () => ({ ok: true, tunnel: true, tunnels: { default: true } }) }
    }
    if (url.startsWith('http://127.0.0.1:4092')) {
      return { ok: state.gpuOnline, json: async () => ({ ok: state.gpuOnline }) }
    }
    return { ok: true, json: async () => ({ ok: true }) }
  }

  it('离线超过 7 天的连接不再出现在列表里', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(start)
    const state = { gpuOnline: true }
    const handler = createConnectionsHandler(
      { connections: table(), bridgeBaseUrl: 'http://127.0.0.1:4091' },
      reply(state),
    )

    expect((await runHandler(handler)).body.map((item) => item.id)).toEqual(['default', 'gpu'])

    state.gpuOnline = false
    vi.setSystemTime(new Date(start.getTime() + OFFLINE_HIDE_MS + DAY))
    const later = await runHandler(handler)

    expect(later.body.map((item) => item.id)).toEqual(['default'])
  })

  it('离线不到 7 天的还在，带离线标记', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(start)
    const state = { gpuOnline: true }
    const handler = createConnectionsHandler(
      { connections: table(), bridgeBaseUrl: 'http://127.0.0.1:4091' },
      reply(state),
    )
    await runHandler(handler)

    state.gpuOnline = false
    vi.setSystemTime(new Date(start.getTime() + 3 * DAY))
    const later = await runHandler(handler)

    expect(later.body.map((item) => item.id)).toEqual(['default', 'gpu'])
    expect(later.body.find((item) => item.id === 'gpu').online).toBe(false)
  })

  it('重新上线后回到列表', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(start)
    const state = { gpuOnline: true }
    const handler = createConnectionsHandler(
      { connections: table(), bridgeBaseUrl: 'http://127.0.0.1:4091' },
      reply(state),
    )
    await runHandler(handler)

    state.gpuOnline = false
    vi.setSystemTime(new Date(start.getTime() + OFFLINE_HIDE_MS + DAY))
    expect((await runHandler(handler)).body.map((item) => item.id)).toEqual(['default'])

    state.gpuOnline = true
    vi.setSystemTime(new Date(start.getTime() + OFFLINE_HIDE_MS + 2 * DAY))
    const back = await runHandler(handler)

    expect(back.body.map((item) => item.id)).toEqual(['default', 'gpu'])
    expect(back.body.find((item) => item.id === 'gpu').online).toBe(true)
  })

  it('从没在线过的连接从第一次见到起算 7 天', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(start)
    const state = { gpuOnline: false }
    const handler = createConnectionsHandler(
      { connections: table(), bridgeBaseUrl: 'http://127.0.0.1:4091' },
      reply(state),
    )

    // 刚加进来的离线连接不能立刻消失
    expect((await runHandler(handler)).body.map((item) => item.id)).toEqual(['default', 'gpu'])

    vi.setSystemTime(new Date(start.getTime() + OFFLINE_HIDE_MS + DAY))
    expect((await runHandler(handler)).body.map((item) => item.id)).toEqual(['default'])
  })

  it('重启后仍记得上次在线时间（上线记录落盘）', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(start)
    const dir = mkdtempSync(join(tmpdir(), 'connections-'))
    const stateFile = join(dir, 'connections-state.json')
    try {
      const state = { gpuOnline: true }
      const first = createConnectionsHandler(
        { connections: table(), bridgeBaseUrl: 'http://127.0.0.1:4091', stateFile },
        reply(state),
      )
      await runHandler(first)

      // 模拟服务端重启：新实例从同一份状态文件读回
      state.gpuOnline = false
      vi.setSystemTime(new Date(start.getTime() + OFFLINE_HIDE_MS + DAY))
      const second = createConnectionsHandler(
        { connections: table(), bridgeBaseUrl: 'http://127.0.0.1:4091', stateFile },
        reply(state),
      )
      const later = await runHandler(second)

      expect(later.body.map((item) => item.id)).toEqual(['default'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
