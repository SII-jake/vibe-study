// @vitest-environment jsdom
/**
 * 实验区的浮层按钮（用户 2026-12-14）。
 *
 * 原来「跳到某条消息」后会给一个「回到刚才」，用过一次就知道没用：想回去看的
 * 地方往往就是最新几条，而它把人钉在跳转前的位置。改成「到底部」更有用——
 * 往上翻历史时自动出现，2 秒不点自己消失，不挡阅读。
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }),
  })
})

const apiMock = vi.hoisted(() => ({
  createSession: vi.fn(),
  sendMessage: vi.fn(),
  listSessions: vi.fn(),
  getSession: vi.fn(),
  listQuestions: vi.fn(),
  listPermissions: vi.fn(),
  listInbox: vi.fn(),
  listAgents: vi.fn(),
  listProfiles: vi.fn(),
  listModels: vi.fn(),
  setSessionModel: vi.fn(),
  setSessionProfile: vi.fn(),
  listProjects: vi.fn(),
  listRecent: vi.fn(),
  listSessionStatus: vi.fn(),
  clearCompletionNotice: vi.fn(),
  abortSession: vi.fn(),
  readWorkspaceFile: vi.fn(),
  guideInboxItem: vi.fn(),
  removeInboxItem: vi.fn(),
  setActiveConn: vi.fn(),
  listConnections: vi.fn(async () => []),
  listMessages: vi.fn(),
}))
vi.mock('../web/src/agent/api.js', () => apiMock)
vi.mock('../web/src/agent/events.js', () => ({
  subscribeAgentEvents: vi.fn(() => ({ close: () => {} })),
}))

const { AgentView } = await import('../web/src/agent/components/AgentView')
const { useAgentStore } = await import('../web/src/agent/store.js')
const { createAgentSessionState } = await import('../web/src/agent/parts.js')
const { zh } = await import('../web/src/i18n/zh')

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  const { setLocale } = await import('../web/src/services/settings')
  setLocale('zh-CN')
  useAgentStore.getState().reset()
  apiMock.listRecent.mockResolvedValue({ items: [], unreadCompletionCount: 0 })
  apiMock.listSessionStatus.mockResolvedValue({})
  apiMock.listSessions.mockResolvedValue([])
  apiMock.listQuestions.mockResolvedValue([])
  apiMock.listPermissions.mockResolvedValue([])
  apiMock.listInbox.mockResolvedValue([])
  apiMock.listAgents.mockResolvedValue([])
  apiMock.listProfiles.mockResolvedValue([])
  apiMock.listModels.mockResolvedValue([])
  apiMock.listProjects.mockResolvedValue([])
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
})

const withMessages = () => {
  const session = createAgentSessionState('ses_1')
  session.parts = {
    p1: { id: 'p1', messageID: 'm1', type: 'text', text: '第一句' },
    p2: { id: 'p2', messageID: 'm2', type: 'text', text: '回答' },
  } as never
  session.order = ['p1', 'p2']
  session.roles = { m1: 'user', m2: 'assistant' }
  useAgentStore.setState({
    sessionID: 'ses_1',
    scopeID: 'p1',
    draft: false,
    session,
  })
  act(() => root.render(<AgentView />))
  return container.querySelector('[data-agent-scroll]') as HTMLElement
}

/** jsdom 不做布局：把滚动尺寸与位置直接钉在元素上 */
const setMetrics = (element: HTMLElement, metrics: { top: number; height: number; viewport: number }) => {
  Object.defineProperty(element, 'scrollTop', { value: metrics.top, writable: true, configurable: true })
  Object.defineProperty(element, 'scrollHeight', { value: metrics.height, configurable: true })
  Object.defineProperty(element, 'clientHeight', { value: metrics.viewport, configurable: true })
}

const scrollTo = (element: HTMLElement) =>
  act(() => {
    element.dispatchEvent(new Event('scroll', { bubbles: false }))
  })

const toBottomButton = () =>
  container.querySelector('[data-to-bottom]') as HTMLButtonElement | null

describe('往上翻历史时浮出「到底部」', () => {
  it('离开底部就出现', () => {
    const scroller = withMessages()
    setMetrics(scroller, { top: 200, height: 2000, viewport: 800 })
    scrollTo(scroller)

    expect(toBottomButton(), '不在底部时要给回到最新的入口').not.toBeNull()
  })

  it('2 秒不点自己消失', () => {
    vi.useFakeTimers()
    const scroller = withMessages()
    setMetrics(scroller, { top: 200, height: 2000, viewport: 800 })
    act(() => {
      scroller.dispatchEvent(new Event('scroll'))
    })
    expect(toBottomButton()).not.toBeNull()

    act(() => {
      vi.advanceTimersByTime(2000)
    })
    expect(toBottomButton(), '不打断阅读：2 秒后自动收起').toBeNull()
  })

  it('点它滚到底并收起', () => {
    const scroller = withMessages()
    setMetrics(scroller, { top: 200, height: 2000, viewport: 800 })
    const spy = vi.fn()
    ;(scroller as unknown as { scrollTo: () => void }).scrollTo = spy
    scrollTo(scroller)

    act(() => {
      toBottomButton()!.click()
    })

    expect(spy).toHaveBeenCalled()
    expect(toBottomButton()).toBeNull()
  })

  it('已经贴底时不出现', () => {
    const scroller = withMessages()
    setMetrics(scroller, { top: 1200, height: 2000, viewport: 800 })
    scrollTo(scroller)

    expect(toBottomButton()).toBeNull()
  })
})


describe('浮层按钮成一列，且列在输入框上方', () => {
  it('「到底部」与消息跳转入口同属一个浮层列', async () => {
    const scroller = withMessages()
    // 先建立一次采样，再快速上滑，同时触发"快速上滑"与"离开底部"两个浮层
    setMetrics(scroller, { top: 1200, height: 2000, viewport: 800 })
    scrollTo(scroller)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15))
    })
    setMetrics(scroller, { top: 200, height: 2000, viewport: 800 })
    scrollTo(scroller)

    const hint = container.querySelector('[class*="outlineHint"]') as HTMLElement | null
    const bottom = toBottomButton()
    expect(hint, '快速上滑要浮出消息跳转入口').not.toBeNull()
    expect(bottom, '离开底部要浮出到底部按钮').not.toBeNull()

    const column = hint!.parentElement
    expect(column?.hasAttribute('data-floaters'), '两个按钮要放在同一列里').toBe(true)
    expect(bottom!.parentElement, '同一个列容器').toBe(column)
  })

  it('这一列挂在滚动区上，位置由输入框上沿决定（不是写死的像素）', () => {
    const scroller = withMessages()
    setMetrics(scroller, { top: 200, height: 2000, viewport: 800 })
    scrollTo(scroller)

    const column = toBottomButton()!.parentElement as HTMLElement
    const wrapper = column.parentElement as HTMLElement
    expect(wrapper.contains(scroller), '滚动区与浮层列同一个容器').toBe(true)

    const textarea = container.querySelector('textarea')
    expect(textarea, '输入框要在这一列之后（列贴在输入框上沿）').not.toBeNull()
    expect(
      wrapper.compareDocumentPosition(textarea as Node) & Node.DOCUMENT_POSITION_FOLLOWING,
      '列在输入框之前，CSS 才能以它的下沿为锚点',
    ).toBeTruthy()
  })
})

describe('「回到刚才」已经去掉', () => {
  it('不再有那个按钮，文案也不再保留', () => {
    withMessages()
    expect(container.textContent ?? '').not.toContain('回到刚才')
    expect(Object.hasOwn(zh, 'agentOutlineReturn')).toBe(false)
  })
})
