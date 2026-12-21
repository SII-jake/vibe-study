// @vitest-environment jsdom
/**
 * 侧栏标签快捷筛选（用户 2026-12-21）：标签树节点按子树过滤会话列表，和搜索可叠加。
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

const dbMock = vi.hoisted(() => ({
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
vi.mock('../web/src/services/chat/db.js', () => dbMock)

vi.mock('../web/src/services/api/client.js', () => ({
  streamMessage: vi.fn(async function* () {}),
  readTask: vi.fn(async () => null),
  streamTaskEvents: vi.fn(async function* () {}),
  cancelTask: vi.fn(async () => {}),
  ApiError: class ApiError extends Error {},
}))

const { Sider } = await import('../web/src/components/sider/Sider.js')
const { useChatStore } = await import('../web/src/services/chat/store.js')
const { setLocale } = await import('../web/src/services/settings.js')

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const makeSession = (id: string, title: string, content: string, tags?: string[]): Session => ({
  id,
  title,
  createdAt: 1,
  updatedAt: 1,
  rootMessageId: 'u1',
  messages: [{ id: 'u1', role: 'user', content, files: [], createdAt: 1 }],
  ...(tags ? { tags } : {}),
})

const sessions: Session[] = [
  makeSession('s-a', '复利入门', '什么是复利？', ['学习/数学']),
  makeSession('s-b', 'React 组件', 'React 是什么', ['编程/前端']),
  makeSession('s-c', '无关会话', '别的内容'),
]

let container: HTMLDivElement
let root: Root

const typeInto = (input: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  act(() => {
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const wait = async (ms = 220) => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms))
  })
}

const clickChip = (path: string) => {
  const chip = container.querySelector<HTMLButtonElement>(`[data-session-tag-chip="${path}"]`)
  expect(chip).toBeTruthy()
  act(() => {
    chip!.click()
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  setLocale('zh-CN')
  useChatStore.setState({
    ready: true,
    importingHistory: false,
    sessions: sessions.map((session) => ({
      id: session.id,
      title: session.title,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      ...(session.tags ? { tags: session.tags } : {}),
    })),
    sessionCache: Object.fromEntries(sessions.map((session) => [session.id, session])),
    activeId: null,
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

describe('侧栏标签快捷筛选', () => {
  it('显示根标签与计数；点标签只留下该子树会话，并出现子标签行；点全部恢复', () => {
    act(() => {
      root.render(<Sider />)
    })
    expect(container.querySelector('[data-session-tag-chip="学习"]')).toBeTruthy()
    expect(container.querySelector('[data-session-tag-chip="编程"]')).toBeTruthy()
    expect(container.textContent).toContain('复利入门')
    expect(container.textContent).toContain('React 组件')
    expect(container.textContent).toContain('无关会话')

    clickChip('编程')
    expect(container.textContent).toContain('React 组件')
    expect(container.textContent).not.toContain('复利入门')
    expect(container.textContent).not.toContain('无关会话')
    // 子标签行出现
    expect(container.querySelector('[data-session-tag-children]')).toBeTruthy()
    expect(container.querySelector('[data-session-tag-chip="编程/前端"]')).toBeTruthy()

    const all = container.querySelector<HTMLButtonElement>('[data-session-tag-all]')!
    expect(all).toBeTruthy()
    act(() => {
      all.click()
    })
    expect(container.textContent).toContain('复利入门')
    expect(container.textContent).toContain('React 组件')
    expect(container.textContent).toContain('无关会话')
  })

  it('选中标签后再搜索只在该标签范围内命中', async () => {
    act(() => {
      root.render(<Sider />)
    })
    clickChip('学习')
    const toggle = container.querySelector<HTMLButtonElement>('button[aria-label="搜索对话"]')!
    act(() => {
      toggle.click()
    })
    const input = container.querySelector<HTMLInputElement>('input[aria-label="搜索对话…"]')!
    typeInto(input, 'React')
    await wait()
    expect(container.querySelector('[data-session-search-empty]')).toBeTruthy()

    typeInto(input, '复利')
    await wait()
    const hits = container.querySelectorAll('[data-session-search-hit]')
    expect(hits).toHaveLength(1)
    expect(hits[0]?.getAttribute('data-session-search-hit')).toBe('s-a')
  })

  it('点已选中的子标签回到父标签（仍保持筛选）', () => {
    act(() => {
      root.render(<Sider />)
    })
    clickChip('编程')
    clickChip('编程/前端')
    expect(container.textContent).not.toContain('复利入门')
    // 再点子标签：回到父标签 编程，仍然只显示 React 组件
    clickChip('编程/前端')
    expect(container.textContent).toContain('React 组件')
    expect(container.textContent).not.toContain('复利入门')
  })
})
