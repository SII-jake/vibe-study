// @vitest-environment jsdom
/**
 * 搜索命中跳转（用户 2026-12-21）：点搜索结果后，SessionView 把命中消息切到可见链、
 * 视口移到它所在 lane，并滚动高亮。
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session } from '../web/src/services/chat/types.js'

vi.hoisted(() => {
  ;(globalThis as Record<string, unknown>).ResizeObserver =
    (globalThis as Record<string, unknown>).ResizeObserver ??
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  if (typeof requestAnimationFrame === 'undefined') {
    ;(globalThis as Record<string, unknown>).requestAnimationFrame = (cb: FrameRequestCallback) =>
      setTimeout(() => cb(performance.now()), 0) as unknown as number
  }
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      onchange: null,
      dispatchEvent: () => false,
    }),
  })
})

vi.mock('../web/src/services/api/client.js', () => ({
  API_ORIGIN: 'http://test.local',
  streamMessage: vi.fn(async function* () {}),
  readTask: vi.fn(async () => null),
  streamTaskEvents: vi.fn(async function* () {}),
  cancelTask: vi.fn(async () => {}),
  request: vi.fn(async () => new Response()),
  verifyApiKey: vi.fn(async () => {}),
  uploadFile: vi.fn(async () => ({ id: 'f1' })),
  deleteFile: vi.fn(async () => {}),
  ApiError: class ApiError extends Error {},
}))

vi.mock('../web/src/services/chat/db.js', () => ({
  saveSession: vi.fn(async () => {}),
  loadSession: vi.fn(async () => undefined),
  loadAllSessions: vi.fn(async () => []),
  loadSessionSummaries: vi.fn(async () => []),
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

const { SessionView } = await import('../web/src/components/session/SessionView.js')
const { useChatStore } = await import('../web/src/services/chat/store.js')
const { requestMessageReveal } = await import(
  '../web/src/components/session/messageRevealState.js'
)

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const user = (
  id: string,
  parentId: string | null,
  selectedChildId?: string,
  ask?: { anchorText: string; anchorMessageId: string },
) =>
  ({
    id,
    role: 'user' as const,
    content: ask ? `你在回答中写过这段内容：\n\n> ${ask.anchorText}\n\n我的追问：${id}` : id,
    files: [],
    createdAt: 1,
    parentId,
    selectedChildId,
    ...(ask ? { ask } : {}),
  }) as never

const assistant = (id: string, parentId: string, text: string, selectedChildId?: string) =>
  ({
    id,
    role: 'assistant' as const,
    createdAt: 2,
    model: null,
    prefix: true,
    status: 'done' as const,
    parentId,
    selectedChildId,
    blocks: [{ type: 'text' as const, text }],
  }) as never

const buildSession = (): Session => ({
  id: 's1',
  title: '主线',
  createdAt: 1,
  updatedAt: 1,
  rootMessageId: 'u1',
  messages: [
    user('u1', null, 'a1'),
    assistant('a1', 'u1', '主线回答一', 'u2'),
    assistant('a1b', 'u1', '隐藏版本的回答'),
    user('u2', 'a1', 'a2'),
    assistant('a2', 'u2', '主线回答二'),
    user('q1', 'a1', 'r1', { anchorText: '主线回答一', anchorMessageId: 'a1' }),
    assistant('r1', 'q1', '追问回答'),
  ],
})

let container: HTMLDivElement
let root: Root

/** 与生产同构：App 从 sessionCache 取活会话传给 SessionView，store 更新会重新渲染 */
const Harness = () => {
  const session = useChatStore((state) => state.sessionCache['s1'])
  return session ? <SessionView session={session} siderCollapsed={false} /> : null
}

const wait = async (ms = 80) => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms))
  })
}

beforeEach(() => {
  const session = buildSession()
  useChatStore.setState({
    ready: true,
    importingHistory: false,
    sessions: [
      { id: session.id, title: session.title, createdAt: session.createdAt, updatedAt: session.updatedAt },
    ],
    sessionCache: { [session.id]: session },
    activeId: session.id,
    streaming: {},
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('搜索命中跳转：SessionView', () => {
  it('命中未选中的兄弟版本：切到可见链并滚动高亮该消息', async () => {
    act(() => {
      root.render(<Harness />)
    })
    expect(container.textContent).not.toContain('隐藏版本的回答')

    act(() => {
      requestMessageReveal('s1', 'a1b')
    })
    await wait()

    expect(container.textContent).toContain('隐藏版本的回答')
    const hit = container.querySelector('[data-message-id="a1b"]')
    expect(hit).toBeTruthy()
    expect(hit?.getAttribute('data-reveal-hit')).toBe('true')
    const session = useChatStore.getState().sessionCache['s1']!
    expect(session.messages.find((message) => message.id === 'u1')?.selectedChildId).toBe('a1b')
  })

  it('命中追问分支里的消息：视口切到该 lane 并高亮', async () => {
    act(() => {
      root.render(<Harness />)
    })
    expect(container.textContent).not.toContain('追问回答')

    act(() => {
      requestMessageReveal('s1', 'r1')
    })
    await wait()

    expect(container.textContent).toContain('追问回答')
    const hit = container.querySelector('[data-message-id="r1"]')
    expect(hit).toBeTruthy()
    expect(hit?.getAttribute('data-reveal-hit')).toBe('true')
  })
})
