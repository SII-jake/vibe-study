/**
 * /api/connections 自动发现（用户 2026-12-09：不想每次加 Synergy 都改表重启）。
 *
 * bridge /healthz 里在线的隧道自动补进连接列表；连接表只保留显示名/顺序的
 * 覆盖能力，不再是必填项。
 */
import { describe, expect, it } from 'vitest'

import { createConnectionsHandler } from '../server/connections.mjs'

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
