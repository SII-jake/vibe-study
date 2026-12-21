// 会话多端同步：demo Session[] 与 /api/nodes 通用 JSON 数组的双向映射 + 乐观锁推送
import { describe, expect, it, vi } from 'vitest'
import { sessionsToNodes, nodesToSessions, pushSessions, pullSummaries, fetchSessionDetail, type SyncFetch } from '../web/src/services/chat/sync'
import type { Session } from '../web/src/services/chat/types'

const session = (id: string, updatedAt: number): Session => ({
  id, title: `话题${id}`, createdAt: 1, updatedAt,
  messages: [{ id: 'm1', role: 'user', content: 'q', files: [], createdAt: 1 }],
})

describe('会话同步映射', () => {
  it('Session[] → nodes：每个会话作为独立元素，id 在场', () => {
    const nodes = sessionsToNodes([session('a', 10), session('b', 20)])
    expect(nodes.length).toBe(2)
    expect(nodes.every((n) => typeof n === 'object' && n !== null && 'id' in n)).toBe(true)
  })

  it('nodes → Session[]：非会话元素被过滤，空数组安全', () => {
    const sessions = nodesToSessions([session('a', 10), { foo: 'bar' }, null] as unknown[])
    expect(sessions.length).toBe(1)
    expect(sessions[0]?.id).toBe('a')
    expect(nodesToSessions([])).toEqual([])
  })

  it('往返无损：Session[] ⇄ nodes 保持会话形状', () => {
    const original = [session('a', 10), session('b', 20)]
    expect(nodesToSessions(sessionsToNodes(original))).toEqual(original)
  })
})

describe('pushSessions（乐观锁推送）', () => {
  const okFetch: SyncFetch = vi.fn(async () => new Response(JSON.stringify({ version: 7 }), { status: 200 }))

  it('成功时带 baseVersion 与会话数组 PUT /api/nodes', async () => {
    const result = await pushSessions({ baseVersion: 6, sessions: [session('a', 10)] }, okFetch)
    expect(result).toEqual({ ok: true, version: 7 })
    expect(okFetch).toHaveBeenCalledWith('/api/nodes', expect.objectContaining({ method: 'PUT' }))
    const body = JSON.parse((okFetch as ReturnType<typeof vi.fn>).mock.calls[0]?.[1]?.body as string)
    expect(body.baseVersion).toBe(6)
    expect(Array.isArray(body.nodes)).toBe(true)
  })

  it('409 冲突时返回最新版本与远端会话', async () => {
    const conflictFetch: SyncFetch = vi.fn(async () =>
      new Response(JSON.stringify({ version: 9, nodes: sessionsToNodes([session('remote', 99)]) }), { status: 409 }),
    )
    const result = await pushSessions({ baseVersion: 6, sessions: [] }, conflictFetch)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.version).toBe(9)
      expect(result.sessions[0]?.id).toBe('remote')
    }
  })

  it('网络错误返回 null（不上抛，由调用方决定后续）', async () => {
    const deadFetch: SyncFetch = vi.fn(async () => { throw new TypeError('fetch failed') })
    expect(await pushSessions({ baseVersion: 0, sessions: [] }, deadFetch)).toBeNull()
  })
})

const summary = (id: string, updatedAt: number, extra: Record<string, unknown> = {}) => ({
  id,
  title: `话题${id}`,
  createdAt: 1,
  updatedAt,
  ...extra,
})

describe('pullSummaries（摘要列表拉取）', () => {
  it('拉摘要列表与版本号，过滤坏形状与被删会话', async () => {
    const fetchImpl: SyncFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          version: 5,
          summaries: [
            summary('a', 10, { tags: ['学习'], taggedMessageCount: 2 }),
            summary('gone', 20),
            { foo: 'bar' },
            null,
          ],
        }),
        { status: 200 },
      ),
    )
    const result = await pullSummaries({ deletedIds: new Set(['gone']) }, fetchImpl)
    expect(result?.version).toBe(5)
    expect(result?.summaries.map((s) => s.id)).toEqual(['a'])
    expect(result?.summaries[0]?.tags).toEqual(['学习'])
    expect(result?.summaries[0]?.taggedMessageCount).toBe(2)
    expect((result?.summaries[0] as unknown as { messages?: unknown }).messages).toBeUndefined()
  })

  it('请求失败或响应不合法返回 null', async () => {
    const failing: SyncFetch = vi.fn(async () => {
      throw new TypeError('fetch failed')
    })
    expect(await pullSummaries({}, failing)).toBeNull()
    const bad: SyncFetch = vi.fn(async () => new Response('not-json', { status: 200 }))
    expect(await pullSummaries({}, bad)).toBeNull()
  })
})

describe('fetchSessionDetail（按 id 拉会话详情）', () => {
  it('请求 /api/nodes/<id> 并返回完整会话', async () => {
    const full = session('s1', 10)
    const fetchImpl: SyncFetch = vi.fn(async (url) => {
      expect(url).toBe('/api/nodes/s1')
      return new Response(JSON.stringify({ version: 5, node: full }), { status: 200 })
    })
    expect(await fetchSessionDetail('s1', fetchImpl)).toEqual(full)
  })

  it('404 / 网络错误 / 坏形状都返回 null', async () => {
    const notFound: SyncFetch = vi.fn(async () => new Response('{}', { status: 404 }))
    expect(await fetchSessionDetail('x', notFound)).toBeNull()
    const failing: SyncFetch = vi.fn(async () => {
      throw new TypeError('fetch failed')
    })
    expect(await fetchSessionDetail('x', failing)).toBeNull()
    const badShape: SyncFetch = vi.fn(async () => new Response(JSON.stringify({ node: { id: 'x' } }), { status: 200 }))
    expect(await fetchSessionDetail('x', badShape)).toBeNull()
  })
})
