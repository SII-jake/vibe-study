/**
 * 大快照同步：超过阈值的 PUT /api/nodes 用 gzip 上传（Content-Encoding: gzip），
 * 小 payload 保持明文（既有测试与抓包口径不变）。
 */
import { gunzipSync } from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'
import { pushSessions, type SyncFetch } from '../web/src/services/chat/sync.js'
import type { Session } from '../web/src/services/chat/types.js'

const bigSession = (): Session => ({
  id: 's-big',
  title: '大快照',
  createdAt: 1,
  updatedAt: 1,
  messages: [
    {
      id: 'u1',
      role: 'user',
      content: '字'.repeat(600 * 1024),
      files: [],
      createdAt: 1,
    },
  ],
})

const okResponse = () => new Response(JSON.stringify({ version: 2 }), { status: 200 })

describe('pushSessions 大包 gzip 上传', () => {
  it('超过阈值：请求带 Content-Encoding: gzip，解压后是原 JSON', async () => {
    let captured: { headers: Record<string, string>; body: unknown } | undefined
    const fetchImpl: SyncFetch = vi.fn(async (_url, init) => {
      captured = {
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: init?.body,
      }
      return okResponse()
    })

    const result = await pushSessions(
      { baseVersion: 1, sessions: [bigSession()] },
      fetchImpl,
    )

    expect(result).toEqual({ ok: true, version: 2 })
    expect(captured?.headers['Content-Encoding']).toBe('gzip')
    expect(captured?.body instanceof ArrayBuffer).toBe(true)
    const decoded = JSON.parse(gunzipSync(Buffer.from(captured!.body as ArrayBuffer)).toString('utf8'))
    expect(decoded.baseVersion).toBe(1)
    expect(decoded.nodes[0].id).toBe('s-big')
  })

  it('小 payload 保持明文 JSON，不带 Content-Encoding', async () => {
    let captured: { headers: Record<string, string>; body: unknown } | undefined
    const fetchImpl: SyncFetch = vi.fn(async (_url, init) => {
      captured = {
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: init?.body,
      }
      return okResponse()
    })
    const small: Session = {
      id: 's1',
      title: 't',
      createdAt: 1,
      updatedAt: 1,
      messages: [],
    }

    await pushSessions({ baseVersion: 0, sessions: [small] }, fetchImpl)

    expect(captured?.headers['Content-Encoding']).toBeUndefined()
    expect(typeof captured?.body).toBe('string')
    expect(JSON.parse(captured?.body as string).nodes[0].id).toBe('s1')
  })
})
