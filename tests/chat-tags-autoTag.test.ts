// @vitest-environment jsdom
/**
 * 自动打标签客户端流程（用户 2026-12-21）：
 * 手动触发前先推本地快照 → 触发服务端运行 → 轮询进度 → 拉回标签。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session } from '../web/src/services/chat/types.js'

const dbMock = vi.hoisted(() => ({
  loadAllSessions: vi.fn(async () => [] as Session[]),
}))
vi.mock('../web/src/services/chat/db.js', () => dbMock)

const syncMock = vi.hoisted(() => ({
  flushPush: vi.fn(async () => {}),
  pushSessionsNow: vi.fn(async () => true),
}))
vi.mock('../web/src/services/chat/sync.js', () => syncMock)

const storeMock = vi.hoisted(() => ({
  pullFromServer: vi.fn(async () => {}),
}))
vi.mock('../web/src/services/chat/store.js', () => storeMock)

const { runAutoTag } = await import('../web/src/services/chat/autoTag.js')

const status = (over: Record<string, unknown> = {}) => ({
  running: false,
  total: 0,
  done: 0,
  tagged: 0,
  skipped: 0,
  failed: 0,
  lastRunAt: null,
  lastResult: null,
  ...over,
})

const session: Session = {
  id: 's1',
  title: 't',
  createdAt: 1,
  updatedAt: 1,
  messages: [],
}

beforeEach(() => {
  vi.clearAllMocks()
  dbMock.loadAllSessions.mockResolvedValue([session])
  syncMock.pushSessionsNow.mockResolvedValue(true)
})

describe('runAutoTag 客户端流程', () => {
  it('先推本地快照，再 POST 触发并轮询到结束，最后拉回标签', async () => {
    let gets = 0
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return new Response(JSON.stringify(status({ running: true, total: 2 })), { status: 200 })
      }
      gets += 1
      if (gets === 1) {
        return new Response(JSON.stringify(status({ running: true, total: 2, done: 1 })), { status: 200 })
      }
      return new Response(
        JSON.stringify(
          status({
            running: false,
            total: 2,
            done: 2,
            tagged: 2,
            lastResult: { reason: 'manual', total: 2, tagged: 2, skipped: 0, failed: 0, error: null },
          }),
        ),
        { status: 200 },
      )
    })
    vi.stubGlobal('fetch', fetchMock)
    const seen: boolean[] = []

    const final = await runAutoTag({
      pollMs: 0,
      onStatus: (current) => seen.push(current.running),
    })

    expect(syncMock.flushPush).toHaveBeenCalled()
    expect(syncMock.pushSessionsNow).toHaveBeenCalledWith([session])
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(true)
    expect(final.running).toBe(false)
    expect(final.tagged).toBe(2)
    expect(final.lastResult?.tagged).toBe(2)
    expect(seen).toEqual([true, true, false])
    expect(storeMock.pullFromServer).toHaveBeenCalledTimes(1)
    vi.unstubAllGlobals()
  })

  it('本地快照推送失败时中止打标签：不 POST 触发、不拉取', async () => {
    syncMock.pushSessionsNow.mockResolvedValue(false)
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(status()), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(runAutoTag({ pollMs: 0 })).rejects.toThrow()

    expect(fetchMock).not.toHaveBeenCalled()
    expect(storeMock.pullFromServer).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it('服务端未在跑（立即完成）时不再轮询，但仍拉回结果', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify(status({ total: 0 })), { status: 200 }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const final = await runAutoTag({ pollMs: 0 })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(final.running).toBe(false)
    expect(storeMock.pullFromServer).toHaveBeenCalledTimes(1)
    vi.unstubAllGlobals()
  })
})
