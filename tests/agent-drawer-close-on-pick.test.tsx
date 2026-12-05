// @vitest-environment jsdom
/**
 * 手机端在实验区侧栏里点已有会话，抽屉要收起来（用户 2026-12-01）。
 *
 * 抽屉改成共享状态后，点会话不再顺带关抽屉：抽屉一直盖在正文上，
 * 看起来像"点了没反应"——而这正是用户要"方便选已有会话"的那个动作。
 * 聊天侧栏的行早就这么做了（SessionItem 里 selectSession 后 closeMobileSider），
 * 实验区这边漏了。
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
const { closeMobileSider } = await import('../web/src/components/sider/mobileSiderState.js')

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

const drawerOf = () =>
  container.querySelector('[class*="drawer"]:not([class*="Mask"])') as HTMLElement | null

const SESSION = {
  id: 'sess-1',
  title: '一光年等于多少米',
  scope: { id: 'p1', type: 'project' },
  time: { created: 1, updated: 2 },
}

beforeEach(async () => {
  const { setLocale } = await import('../web/src/services/settings')
  setLocale('zh-CN')
  useAgentStore.getState().reset()
  closeMobileSider()
  apiMock.listRecent.mockResolvedValue({ items: [SESSION], unreadCompletionCount: 0 })
  apiMock.listSessionStatus.mockResolvedValue({})
  apiMock.listSessions.mockResolvedValue([SESSION])
  apiMock.listQuestions.mockResolvedValue([])
  apiMock.listPermissions.mockResolvedValue([])
  apiMock.listInbox.mockResolvedValue([])
  apiMock.listAgents.mockResolvedValue([])
  apiMock.listProfiles.mockResolvedValue([])
  apiMock.listModels.mockResolvedValue([])
  apiMock.listMessages.mockResolvedValue([])
  apiMock.getSession.mockResolvedValue({ id: 'sess-1' })
  apiMock.clearCompletionNotice.mockResolvedValue(null)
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

const openDrawer = () => {
  const menu = [...container.querySelectorAll('button')].find((b) =>
    /打开边栏|打开侧栏|sidebar/i.test(b.getAttribute('aria-label') ?? ''),
  )
  expect(menu, '顶栏要有打开侧栏的菜单按钮').toBeTruthy()
  act(() => menu!.click())
}

describe('手机端在抽屉里点已有会话', () => {
  it('点「最近」里的会话后抽屉收起', async () => {
    useAgentStore.setState({ scopeID: 'p1', recent: [SESSION] })
    act(() => root.render(<AgentView />))

    openDrawer()
    expect(drawerOf(), '打开后要有抽屉').not.toBeNull()

    const row = [...container.querySelectorAll('button')].find((b) =>
      /一光年等于多少米/.test(b.textContent ?? ''),
    )
    expect(row, '抽屉里要有这条会话').toBeTruthy()
    await act(async () => {
      row!.click()
      // 让 openSession 的异步链跑完
      await Promise.resolve()
    })

    expect(drawerOf(), '点完会话抽屉要收起来，否则一直盖着正文').toBeNull()
  })
})
