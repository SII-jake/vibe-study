// @vitest-environment jsdom
/**
 * 侧栏聊天搜索（用户 2026-12-21）：标题 + 正文，侧栏内嵌结果，点结果切会话并请求定位到命中消息。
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
const { useMessageReveal } = await import('../web/src/components/session/messageRevealState.js')
const { useMobileSider } = await import('../web/src/components/sider/mobileSiderState.js')
const { setLocale } = await import('../web/src/services/settings.js')

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const sessionA: Session = {
  id: 's-a',
  title: '复利入门',
  createdAt: 1,
  updatedAt: 30,
  rootMessageId: 'u1',
  messages: [
    { id: 'u1', role: 'user', content: '什么是复利？', files: [], createdAt: 1 },
    {
      id: 'a1',
      role: 'assistant',
      createdAt: 2,
      model: null,
      prefix: true,
      status: 'done',
      blocks: [{ type: 'text', text: '复利是利滚利，时间越长差距越大。' }],
    } as never,
  ],
}
const sessionB: Session = {
  id: 's-b',
  title: '无关会话',
  createdAt: 1,
  updatedAt: 20,
  rootMessageId: 'u1',
  messages: [{ id: 'u1', role: 'user', content: '别的内容', files: [], createdAt: 1 }],
}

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

/** 默认只显示搜索图标；点一下才展开输入框 */
const openSearch = () => {
  const toggle = container.querySelector<HTMLButtonElement>('button[aria-label="搜索对话"]')!
  expect(toggle).toBeTruthy()
  act(() => {
    toggle.click()
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  setLocale('zh-CN')
  useMobileSider.setState({ open: false })
  useMessageReveal.getState().clear()
  useChatStore.setState({
    ready: true,
    importingHistory: false,
    sessions: [
      { id: sessionA.id, title: sessionA.title, createdAt: 1, updatedAt: 30 },
      { id: sessionB.id, title: sessionB.title, createdAt: 1, updatedAt: 20 },
    ],
    sessionCache: { [sessionA.id]: sessionA, [sessionB.id]: sessionB },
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

describe('侧栏聊天搜索', () => {
  it('输入关键词后列出标题/正文命中的会话，点击切会话并请求定位到命中消息', async () => {
    act(() => {
      root.render(<Sider />)
    })
    openSearch()
    const input = container.querySelector<HTMLInputElement>('input[aria-label="搜索对话…"]')!
    expect(input).toBeTruthy()

    typeInto(input, '利滚利')
    await wait()

    const hits = container.querySelectorAll('[data-session-search-hit]')
    expect(hits).toHaveLength(1)
    expect(hits[0]?.getAttribute('data-session-search-hit')).toBe('s-a')
    expect(hits[0]?.textContent).toContain('复利入门')
    expect(hits[0]?.textContent).toContain('回答')
    expect(hits[0]?.textContent).toContain('利滚利')

    act(() => {
      ;(hits[0] as HTMLButtonElement).click()
    })
    expect(useChatStore.getState().activeId).toBe('s-a')
    expect(useMessageReveal.getState().target).toMatchObject({
      sessionId: 's-a',
      messageId: 'a1',
    })
  })

  it('清空搜索后恢复按时间分组的会话列表', async () => {
    act(() => {
      root.render(<Sider />)
    })
    openSearch()
    const input = container.querySelector<HTMLInputElement>('input[aria-label="搜索对话…"]')!
    typeInto(input, '无关')
    await wait()
    expect(container.querySelector('[data-session-search-results]')).toBeTruthy()

    typeInto(input, '')
    expect(container.querySelector('[data-session-search-results]')).toBeNull()
    expect(container.textContent).toContain('复利入门')
    expect(container.textContent).toContain('无关会话')
  })

  it('没有命中时显示空结果提示', async () => {
    act(() => {
      root.render(<Sider />)
    })
    openSearch()
    const input = container.querySelector<HTMLInputElement>('input[aria-label="搜索对话…"]')!
    typeInto(input, '量子力学')
    await wait()
    expect(container.querySelector('[data-session-search-empty]')?.textContent).toContain(
      '没有找到相关对话',
    )
  })

  it('新建会话使用顶栏小图标，不再占用大按钮；点击回到新对话', () => {
    useChatStore.setState({ activeId: 's-a' })
    act(() => {
      root.render(<Sider />)
    })
    const button = container.querySelector<HTMLButtonElement>('button[aria-label="开启新对话"]')!
    expect(button).toBeTruthy()
    expect(button.textContent?.trim()).toBe('')
    expect(button.closest('[class*="topActions"]')).not.toBeNull()
    expect(container.querySelector('button[class*="newChat"]')).toBeNull()

    act(() => {
      button.click()
    })
    expect(useChatStore.getState().activeId).toBeNull()
  })

  it('默认只显示搜索图标不显示输入框；点击展开并聚焦，Esc 收起并清空搜索', async () => {
    act(() => {
      root.render(<Sider />)
    })
    expect(container.querySelector('input[aria-label="搜索对话…"]')).toBeNull()
    expect(container.querySelector('button[aria-label="搜索对话"]')).toBeTruthy()

    openSearch()
    const input = container.querySelector<HTMLInputElement>('input[aria-label="搜索对话…"]')!
    expect(input).toBeTruthy()
    expect(document.activeElement).toBe(input)

    typeInto(input, '复利')
    await wait()
    expect(container.querySelector('[data-session-search-results]')).toBeTruthy()

    // 第一次 Esc 清空搜索词（仍保留输入框）
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(input.value).toBe('')
    expect(container.querySelector('[data-session-search-results]')).toBeNull()

    // 再按一次 Esc 收起输入框
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(container.querySelector('input[aria-label="搜索对话…"]')).toBeNull()

    // 再点图标重新展开，之前搜索词已清空
    openSearch()
    const reopened = container.querySelector<HTMLInputElement>('input[aria-label="搜索对话…"]')!
    expect(reopened.value).toBe('')
  })
})
