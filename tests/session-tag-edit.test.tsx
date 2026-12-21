// @vitest-environment jsdom
/**
 * 手动修正单个会话的标签（用户 2026-12-21）：
 * 会话「更多」菜单 → 编辑标签 → 删错标签、补对标签（可从已有标签挑）→ 保存写回本地并同步。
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
  loadSession: vi.fn(async () => undefined as Session | undefined),
  loadAllSessions: vi.fn(async () => [] as Session[]),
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
const { setSessionTags, useChatStore } = await import('../web/src/services/chat/store.js')
const { setLocale } = await import('../web/src/services/settings.js')

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const makeSession = (id: string, title: string, tags?: string[]): Session => ({
  id,
  title,
  createdAt: 1,
  updatedAt: 1,
  rootMessageId: 'u1',
  messages: [{ id: 'u1', role: 'user', content: 'q', files: [], createdAt: 1 }],
  ...(tags ? { tags } : {}),
})

const sessions: Session[] = [
  makeSession('s1', '会话一', ['旧标签']),
  makeSession('s2', '会话二', ['编程/前端']),
]

let container: HTMLDivElement
let root: Root

const wait = async (ms = 30) => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms))
  })
}

const typeInto = (input: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  act(() => {
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  setLocale('zh-CN')
  dbMock.loadSession.mockImplementation(async (id: string) => sessions.find((s) => s.id === id))
  dbMock.loadAllSessions.mockResolvedValue(sessions)
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ version: 2 }), { status: 200 })),
  )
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
    sessionCache: {},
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
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('编辑单个会话的标签', () => {
  it('菜单打开编辑标签弹窗：移除旧标签、添加新标签、点已有标签建议，保存写回并同步', async () => {
    act(() => {
      root.render(<Sider />)
    })
    const actionEl = [...container.querySelectorAll('[data-session-action]')].find((el) =>
      el.parentElement?.textContent?.includes('会话一'),
    )!
    const more = actionEl.querySelector<HTMLButtonElement>('button[aria-label="更多"]')!
    act(() => {
      more.click()
    })
    const editOption = [...document.querySelectorAll('[role="menuitem"]')].find((el) =>
      el.textContent?.includes('编辑标签'),
    ) as HTMLElement
    expect(editOption).toBeTruthy()
    act(() => {
      editOption.click()
    })

    expect(document.querySelector('[data-tag-editor]')).toBeTruthy()
    expect(document.querySelector('[data-tag-chip="旧标签"]')).toBeTruthy()

    // 移除旧标签
    const remove = document.querySelector<HTMLButtonElement>('[data-tag-chip="旧标签"] button')!
    act(() => {
      remove.click()
    })
    expect(document.querySelector('[data-tag-chip="旧标签"]')).toBeNull()

    // 输入新标签并回车
    const input = document.querySelector<HTMLInputElement>(
      'input[aria-label="输入标签后回车，例如 编程/前端"]',
    )!
    typeInto(input, '学习/数学')
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('[data-tag-chip="学习/数学"]')).toBeTruthy()

    // 点已有标签建议
    const suggestion = document.querySelector<HTMLButtonElement>('[data-tag-suggestion="编程/前端"]')!
    expect(suggestion).toBeTruthy()
    act(() => {
      suggestion.click()
    })
    expect(document.querySelector('[data-tag-chip="编程/前端"]')).toBeTruthy()

    // 保存
    const confirm = [...document.querySelectorAll('[role="dialog"] button')].find(
      (btn) => btn.textContent?.trim() === '确定',
    ) as HTMLButtonElement
    await act(async () => {
      confirm.click()
      await new Promise((resolve) => setTimeout(resolve, 20))
    })

    expect(document.querySelector('[data-tag-editor]')).toBeNull()
    const updated = useChatStore.getState().sessions.find((s) => s.id === 's1')!
    expect(updated.tags).toEqual(['学习/数学', '编程/前端'])
    const saved = dbMock.saveSession.mock.calls.find(
      (call) => (call[0] as Session).id === 's1',
    )?.[0] as Session
    expect(saved.tags).toEqual(['学习/数学', '编程/前端'])
    expect(saved.taggedMessageCount).toBe(1)
    await wait()
  })

  it('已加载到缓存的会话：直接改内存并落盘', async () => {
    useChatStore.setState({ sessionCache: { s1: sessions[0]! } })

    const ok = await setSessionTags('s1', [' # 新标签 ', '新标签'])

    expect(ok).toBe(true)
    const cached = useChatStore.getState().sessionCache['s1']!
    expect(cached.tags).toEqual(['新标签'])
    expect(cached.taggedMessageCount).toBe(1)
    expect(dbMock.saveSession).toHaveBeenCalledWith(cached, undefined)
    expect(useChatStore.getState().sessions.find((s) => s.id === 's1')?.tags).toEqual(['新标签'])
    await wait()
  })
})
