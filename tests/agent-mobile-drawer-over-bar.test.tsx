// @vitest-environment jsdom
/**
 * 手机端实验区抽屉要盖住顶栏，而不是被顶栏挤下去（用户 2026-11-30）。
 *
 * 原先抽屉挂在 .body 里，而 .body 是 position: relative：绝对定位的抽屉只能从
 * 顶栏下沿开始量，高度少了一整条顶栏（实测 390x844 上 top=48、h=796），
 * 点顶栏位置命中的还是顶栏而不是抽屉。
 *
 * 抽屉属于"盖住整屏的浮层"，必须挂在视图根上（与聊天视图挂在 frame 层同构）。
 * 这里锁结构：抽屉不是 .body 的后代，而是视图根的直接子元素。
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
      // 窄屏：'not all and (min-width: 768px)' 命中 → useIsMobile() === true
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
  apiMock.listProjects.mockResolvedValue([{ id: 'p1', name: '影响力指数' }])
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const openDrawer = () => {
  const menu = [...container.querySelectorAll('button')].find((b) =>
    /打开边栏|打开侧栏|sidebar/i.test(b.getAttribute('aria-label') ?? ''),
  )
  expect(menu, '顶栏要有打开侧栏的菜单按钮').toBeTruthy()
  act(() => menu!.click())
}

describe('手机端实验区抽屉盖住整屏', () => {
  it('抽屉挂在视图根上，不是 .body 的后代', () => {
    useAgentStore.setState({ scopeID: 'p1', session: null })
    act(() => root.render(<AgentView />))

    openDrawer()

    const drawer = container.querySelector('[class*="drawer"]:not([class*="Mask"])') as HTMLElement
    expect(drawer, '打开后要出现抽屉').not.toBeNull()

    const body = container.querySelector('[class*="body"]') as HTMLElement
    expect(body, '正文容器要在').not.toBeNull()
    expect(
      body.contains(drawer),
      '抽屉若挂在 .body 里，绝对定位只能从顶栏下沿量起，高度会少一条顶栏',
    ).toBe(false)

    // 视图根 = 最外层容器：抽屉应是它的直接子元素
    const viewRoot = container.firstElementChild as HTMLElement
    expect(drawer.parentElement, '抽屉要挂在视图根上').toBe(viewRoot)
  })

  it('遮罩与抽屉同层：也挂在视图根，盖住顶栏那一带', () => {
    useAgentStore.setState({ scopeID: 'p1', session: null })
    act(() => root.render(<AgentView />))

    openDrawer()

    const mask = container.querySelector('[class*="siderMask"]') as HTMLElement
    expect(mask, '打开后要出现遮罩').not.toBeNull()
    const viewRoot = container.firstElementChild as HTMLElement
    expect(mask.parentElement, '遮罩要挂在视图根上').toBe(viewRoot)
    const drawer = container.querySelector('[class*="drawer"]:not([class*="Mask"])') as HTMLElement
    expect(mask.compareDocumentPosition(drawer) & Node.DOCUMENT_POSITION_FOLLOWING, '遮罩要在抽屉之下').toBeTruthy()
  })
})
