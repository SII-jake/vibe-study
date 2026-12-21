// @vitest-environment jsdom
/**
 * 手机端标签不显示修复（用户 2026-12-21）：
 * 摘要拉取先写回标签/标题等摘要级字段（立刻可见），再并发按需拉详情；
 * 详情未补齐前暂缓整棵推送（避免把服务端已有而本地未拉到的会话抹掉），补齐后补推；
 * 打开本地还没有详情的会话时按需向服务端拉一次。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session, SessionSummary } from '../web/src/services/chat/types.js'

const dbState = vi.hoisted(() => ({
  sessions: new Map<string, Session>(),
  summaries: new Map<string, SessionSummary>(),
}))

const dbMock = vi.hoisted(() => ({
  saveSession: vi.fn(async (session: Session) => {
    dbState.sessions.set(session.id, session)
    const summary: SessionSummary = {
      id: session.id,
      title: session.title,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      ...(session.tags && session.tags.length > 0 ? { tags: session.tags } : {}),
      ...(Number.isInteger(session.taggedMessageCount)
        ? { taggedMessageCount: session.taggedMessageCount }
        : {}),
    }
    dbState.summaries.set(session.id, summary)
  }),
  loadSession: vi.fn(async (id: string) => dbState.sessions.get(id)),
  loadAllSessions: vi.fn(async () => [...dbState.sessions.values()]),
  loadSessionSummaries: vi.fn(async () => [...dbState.summaries.values()]),
  deleteSession: vi.fn(async () => {}),
  renameSession: vi.fn(async () => {}),
  saveFiles: vi.fn(async () => {}),
  loadFile: vi.fn(async () => undefined),
  clearStaging: vi.fn(async () => {}),
  addStagingSession: vi.fn(async () => {}),
  saveStagingFiles: vi.fn(async () => {}),
  updateStagingFileTypes: vi.fn(async () => {}),
  commitStaging: vi.fn(async () => []),
  mergeStaging: vi.fn(async () => []),
  reportStorageError: vi.fn(() => () => {}),
}))
vi.mock('../web/src/services/chat/db.js', () => dbMock)

vi.mock('../web/src/services/api/client.js', () => ({
  streamMessage: vi.fn(async function* () {}),
  readTask: vi.fn(async () => null),
  streamTaskEvents: vi.fn(async function* () {}),
  cancelTask: vi.fn(async () => {}),
  ApiError: class ApiError extends Error {},
}))

const { pullFromServer, selectSession, useChatStore } = await import(
  '../web/src/services/chat/store.js'
)
const { pushSessionsNow } = await import('../web/src/services/chat/sync.js')

const localSession = (id: string, title: string, updatedAt: number): Session => ({
  id,
  title,
  createdAt: 1,
  updatedAt,
  rootMessageId: 'm1',
  messages: [{ id: 'm1', role: 'user', content: 'q', files: [], createdAt: 1 }],
})

const summaryOf = (session: Session): SessionSummary => ({
  id: session.id,
  title: session.title,
  createdAt: session.createdAt,
  updatedAt: session.updatedAt,
})

const json = (value: unknown) =>
  new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })

const wait = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms))

let releaseDetail: (() => void) | null = null

beforeEach(() => {
  vi.clearAllMocks()
  dbState.sessions.clear()
  dbState.summaries.clear()
  releaseDetail = null
  const s1 = localSession('s1', '会话一', 10)
  dbState.sessions.set('s1', s1)
  dbState.summaries.set('s1', summaryOf(s1))
  useChatStore.setState({
    ready: true,
    initError: false,
    importingHistory: false,
    sessions: [summaryOf(s1)],
    sessionCache: {},
    sessionLoadErrors: {},
    sessionSaveErrors: {},
    activeId: null,
    streaming: {},
    syncError: null,
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('摘要同步：标签先于详情拉取写回', () => {
  it('详情请求挂起时标签已写入列表；详情回来后新会话入列', async () => {
    const gate = new Promise<void>((resolve) => {
      releaseDetail = resolve
    })
    const s2 = localSession('s2', '会话二', 20)
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.url
      if (init?.method === 'PUT') return json({ version: 2 })
      if (url === '/api/nodes') {
        return json({
          version: 1,
          summaries: [
            { ...summaryOf(s1()), tags: ['学习/数学'], taggedMessageCount: 2 },
            summaryOf(s2),
          ],
        })
      }
      if (url === '/api/nodes/s2') {
        await gate
        return json({ version: 1, node: s2 })
      }
      return json({})
    })
    vi.stubGlobal('fetch', fetchMock)

    const pulling = pullFromServer()
    await wait()

    // 详情还没回来，摘要里的标签已经写回并显示
    const sessions = useChatStore.getState().sessions
    expect(sessions.find((s) => s.id === 's1')?.tags).toEqual(['学习/数学'])
    expect(sessions.some((s) => s.id === 's2')).toBe(false)

    releaseDetail?.()
    await pulling

    const after = useChatStore.getState().sessions
    expect(after.some((s) => s.id === 's2')).toBe(true)
    expect(dbState.sessions.has('s2')).toBe(true)
  })

  it('详情未补齐前整棵推送被暂缓；补齐后自动补推', async () => {
    const gate = new Promise<void>((resolve) => {
      releaseDetail = resolve
    })
    const s2 = localSession('s2', '会话二', 20)
    const putCalls: unknown[] = []
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.url
      if (init?.method === 'PUT') {
        putCalls.push(JSON.parse(String(init.body)))
        return json({ version: 2 })
      }
      if (url === '/api/nodes') {
        return json({
          version: 1,
          summaries: [
            { ...summaryOf(s1()), tags: ['学习/数学'], taggedMessageCount: 2 },
            summaryOf(s2),
          ],
        })
      }
      if (url === '/api/nodes/s2') {
        await gate
        return json({ version: 1, node: s2 })
      }
      return json({})
    })
    vi.stubGlobal('fetch', fetchMock)

    const pulling = pullFromServer()
    await wait()

    // 本地还缺 s2：直接推整棵快照会把服务端 s2 抹掉 → 被暂缓
    const pushed = await pushSessionsNow(await dbMock.loadAllSessions())
    expect(pushed).toBe(false)
    expect(putCalls).toHaveLength(0)

    releaseDetail?.()
    await pulling
    await wait()

    // 补齐后自动补推一次，且带上 s1 + s2
    expect(putCalls).toHaveLength(1)
    const body = putCalls[0] as { nodes: { id: string }[] }
    expect(body.nodes.map((n) => n.id).sort()).toEqual(['s1', 's2'])
  })

  it('打开本地还没详情的会话时按需向服务端拉详情', async () => {
    const s3 = localSession('s3', '会话三', 30)
    useChatStore.setState({
      sessions: [...useChatStore.getState().sessions, summaryOf(s3)],
    })
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.url
      if (url === '/api/nodes/s3') return json({ version: 1, node: s3 })
      return json({})
    })
    vi.stubGlobal('fetch', fetchMock)

    selectSession('s3')
    await wait()

    expect(fetchMock).toHaveBeenCalledWith('/api/nodes/s3')
    const cached = useChatStore.getState().sessionCache['s3']
    expect(cached?.messages).toHaveLength(1)
    expect(dbState.sessions.has('s3')).toBe(true)
  })
})

function s1(): Session {
  return localSession('s1', '会话一', 10)
}
