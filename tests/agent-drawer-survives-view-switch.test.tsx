// @vitest-environment jsdom
/**
 * 手机端切换视图不该把侧栏抽屉收起来（用户 2026-12-01）。
 *
 * 场景：在边栏里点「Agent」，本以为能接着挑已有会话，结果边栏自己消失了。
 *
 * 根因：两个视图的抽屉状态各存一份。聊天用共享 store（mobileSiderState），
 * 实验区用 AgentView 里的 useState——切到实验区时组件重新挂载，状态回到
 * 初始值 false，看起来就是"边栏被收起了"。
 *
 * 抽屉是"整个应用的移动端边栏"，不是某个视图的内部状态，所以两处必须同源。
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
      // 窄屏：useIsMobile() === true
      matches: true,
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
const { openMobileSider, closeMobileSider } = await import(
  '../web/src/components/sider/mobileSiderState.js'
)

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

const drawerOf = () =>
  container.querySelector('[class*="drawer"]:not([class*="Mask"])') as HTMLElement | null

beforeEach(async () => {
  const { setLocale } = await import('../web/src/services/settings')
  setLocale('zh-CN')
  useAgentStore.getState().reset()
  closeMobileSider()
  apiMock.listRecent.mockResolvedValue({ items: [], unreadCompletionCount: 0 })
  apiMock.listSessionStatus.mockResolvedValue({})
  apiMock.listSessions.mockResolvedValue([])
  apiMock.listQuestions.mockResolvedValue([])
  apiMock.listPermissions.mockResolvedValue([])
  apiMock.listInbox.mockResolvedValue([])
  apiMock.listAgents.mockResolvedValue([])
  apiMock.listProfiles.mockResolvedValue([])
  apiMock.listModels.mockResolvedValue([])
  apiMock.listProjects.mockResolvedValue([{ id: 'p1', name: '影响力指数' }])
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  closeMobileSider()
})

describe('手机端切换视图后抽屉保持打开', () => {
  it('抽屉已打开时切到实验区，边栏仍在', () => {
    useAgentStore.setState({ scopeID: 'p1', session: null })
    // 模拟：在聊天侧栏里已经打开了抽屉
    act(() => openMobileSider())

    act(() => root.render(<AgentView />))

    expect(drawerOf(), '切到实验区后边栏不该自己消失').not.toBeNull()
  })

  it('从实验区切走再切回来，抽屉仍是打开状态', () => {
    useAgentStore.setState({ scopeID: 'p1', session: null })
    act(() => root.render(<AgentView />))

    const menu = [...container.querySelectorAll('button')].find((b) =>
      /打开边栏|打开侧栏|sidebar/i.test(b.getAttribute('aria-label') ?? ''),
    )
    expect(menu, '顶栏要有打开侧栏的菜单按钮').toBeTruthy()
    act(() => menu!.click())
    expect(drawerOf(), '点开后要有抽屉').not.toBeNull()

    // 切走：实验区卸载
    act(() => root.unmount())
    container.remove()
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)

    // 切回来：重新挂载
    act(() => root.render(<AgentView />))
    expect(drawerOf(), '切回来边栏应保持打开，而不是回到默认收起').not.toBeNull()
  })

  it('点收起按钮真的会关掉（不能为了保持打开而不响应点击）', () => {
    useAgentStore.setState({ scopeID: 'p1', session: null })
    act(() => root.render(<AgentView />))

    const menu = [...container.querySelectorAll('button')].find((b) =>
      /打开边栏|打开侧栏|sidebar/i.test(b.getAttribute('aria-label') ?? ''),
    )
    act(() => menu!.click())
    expect(drawerOf()).not.toBeNull()

    const collapse = [...container.querySelectorAll('button')].find((b) =>
      /收起边栏|收起侧栏|collapse|close sidebar/i.test(b.getAttribute('aria-label') ?? ''),
    )
    expect(collapse, '抽屉里要有收起按钮').toBeTruthy()
    act(() => collapse!.click())
    expect(drawerOf(), '点收起要真的关掉').toBeNull()
  })
})
