// @vitest-environment jsdom
/**
 * 同步状态展示（用户 2026-12-22）：页面上能看到正在拉取/上传、详情补齐进度与是否已同步。
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session, SessionSummary } from '../web/src/services/chat/types.js'

const dbState = vi.hoisted(() => ({
  sessions: new Map<string, Session>(),
  summaries: new Map<string, SessionSummary>(),
}))
const dbMock = vi.hoisted(() => ({
  saveSession: vi.fn(async (session: Session) => {
    dbState.sessions.set(session.id, session)
    dbState.summaries.set(session.id, {
      id: session.id,
      title: session.title,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
    })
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

const { SyncStatusBar } = await import('../web/src/components/sider/SyncStatusBar.js')
const { useSyncStatus } = await import('../web/src/services/chat/syncStatus.js')
const { schedulePush, flushPush } = await import('../web/src/services/chat/sync.js')
const { pullFromServer, useChatStore } = await import('../web/src/services/chat/store.js')
const { setLocale } = await import('../web/src/services/settings.js')

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const initialStatus = {
  pulling: false,
  pullProgress: null,
  pullFailed: false,
  pushing: false,
  pendingPush: false,
  pendingDetails: 0,
  lastSyncedAt: null,
  pushFailure: null,
}

let container: HTMLDivElement
let root: Root

const renderBar = () => {
  act(() => {
    root.render(<SyncStatusBar />)
  })
}

const statusText = () => container.querySelector('[data-sync-status]')?.textContent ?? ''
const statusState = () => container.querySelector('[data-sync-status]')?.getAttribute('data-sync-status')

beforeEach(() => {
  vi.clearAllMocks()
  setLocale('zh-CN')
  useSyncStatus.setState(initialStatus)
  dbState.sessions.clear()
  dbState.summaries.clear()
  useChatStore.setState({
    ready: true,
    initError: false,
    importingHistory: false,
    sessions: [],
    sessionCache: {},
    sessionLoadErrors: {},
    sessionSaveErrors: {},
    activeId: null,
    streaming: {},
    syncError: null,
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

describe('SyncStatusBar 状态文案', () => {
  it('未同步 / 拉取进度 / 上传中 / 待上传 / 已同步 / 失败 各有对应文案与状态', () => {
    renderBar()
    expect(statusState()).toBe('idle')
    expect(statusText()).toBe('尚未同步')

    act(() => {
      useSyncStatus.setState({ pulling: true, pullProgress: { done: 1, total: 3 } })
    })
    expect(statusState()).toBe('syncing')
    expect(statusText()).toBe('正在拉取对话详情 1/3')

    act(() => {
      useSyncStatus.setState({ pulling: false, pullProgress: null, pushing: true })
    })
    expect(statusText()).toBe('正在上传对话…')

    act(() => {
      useSyncStatus.setState({ pushing: false, pendingPush: true })
    })
    expect(statusText()).toBe('有改动待上传…')

    act(() => {
      useSyncStatus.setState({ pendingPush: false, pendingDetails: 2 })
    })
    expect(statusText()).toBe('待补齐对话详情 2 条')

    act(() => {
      useSyncStatus.setState({ pendingDetails: 0, lastSyncedAt: 1700000000000 })
    })
    expect(statusState()).toBe('synced')
    expect(statusText()).toBe('已同步')

    act(() => {
      useSyncStatus.setState({ pushFailure: 'network' })
    })
    expect(statusState()).toBe('error')
    expect(statusText()).toBe('同步失败')
  })
})

describe('推送/拉取流程写入状态', () => {
  const session: Session = {
    id: 's1',
    title: '会话一',
    createdAt: 1,
    updatedAt: 1,
    rootMessageId: 'm1',
    messages: [{ id: 'm1', role: 'user', content: 'q', files: [], createdAt: 1 }],
  }

  it('schedulePush 先置待上传，推送中置 pushing，成功后置已同步', async () => {
    let release: (() => void) | null = null
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        await gate
        return new Response(JSON.stringify({ version: 2 }), { status: 200 })
      }
      return new Response(JSON.stringify({}), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)

    schedulePush([session], fetchMock as never, 0)
    expect(useSyncStatus.getState().pendingPush).toBe(true)
    const flushing = flushPush()
    await Promise.resolve()
    await Promise.resolve()
    expect(useSyncStatus.getState().pushing).toBe(true)
    expect(useSyncStatus.getState().pendingPush).toBe(false)

    release?.()
    await flushing
    expect(useSyncStatus.getState().pushing).toBe(false)
    expect(useSyncStatus.getState().lastSyncedAt).not.toBeNull()
    expect(useSyncStatus.getState().pushFailure).toBeNull()
  })

  it('推送失败记录 pushFailure（同步失败）', async () => {
    const fetchMock = vi.fn(async () => {
      throw new TypeError('fetch failed')
    })
    vi.stubGlobal('fetch', fetchMock)
    schedulePush([session], fetchMock as never, 0)
    await flushPush()
    expect(useSyncStatus.getState().pushFailure).toBe('network')
    expect(useSyncStatus.getState().pushing).toBe(false)
  })

  it('拉取期间 pulling 为真并带详情进度，结束后置已同步', async () => {
    const s1: Session = { ...session, id: 's1' }
    dbState.sessions.set('s1', s1)
    dbState.summaries.set('s1', { id: 's1', title: '会话一', createdAt: 1, updatedAt: 1 })
    useChatStore.setState({
      sessions: [{ id: 's1', title: '会话一', createdAt: 1, updatedAt: 1 }],
    })
    const s2: Session = { ...session, id: 's2', title: '会话二', updatedAt: 2 }
    let releaseDetail: (() => void) | null = null
    const gate = new Promise<void>((resolve) => {
      releaseDetail = resolve
    })
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.url
      const json = (value: unknown) =>
        new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json' } })
      if (url === '/api/nodes') {
        return json({
          version: 1,
          summaries: [
            { id: 's1', title: '会话一', createdAt: 1, updatedAt: 1 },
            { id: 's2', title: '会话二', createdAt: 1, updatedAt: 2 },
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
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(useSyncStatus.getState().pulling).toBe(true)
    expect(useSyncStatus.getState().pullProgress).toEqual({ done: 0, total: 1 })

    releaseDetail?.()
    await pulling
    expect(useSyncStatus.getState().pulling).toBe(false)
    expect(useSyncStatus.getState().pullProgress).toBeNull()
    expect(useSyncStatus.getState().pullFailed).toBe(false)
    expect(useSyncStatus.getState().lastSyncedAt).not.toBeNull()
  })
})
