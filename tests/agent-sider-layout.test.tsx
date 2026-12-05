// @vitest-environment jsdom
/**
 * 实验区侧栏与聊天侧栏是同一套骨架（用户 2026-11-30）。
 *
 * 原先两边差得远：聊天有应用名+收起按钮、胶囊新建、独立滚动区、底部设置；
 * 实验区只有一个方框新建按钮，整栏一起滚，没有应用名、没有收起、没有设置。
 * 同一个产品里两个侧栏长得不一样，切换视图时会有明显的"换了个应用"感。
 *
 * 这里锁住骨架一致的部分；几何（列表独立滚动、标题吸顶）在真机浏览器里量。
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
const { useSettings } = await import('../web/src/services/settings.js')

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  const { setLocale, setSiderCollapsed } = await import('../web/src/services/settings')
  setLocale('zh-CN')
  setSiderCollapsed(false)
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

const q = (selector: string) => container.querySelector(selector) as HTMLElement | null

/** 侧栏外壳上的三处标志：应用名、新建胶囊、底部设置 */
const shell = () => ({
  appName: q('[class*="appName"]')?.textContent?.trim() ?? null,
  newChat: q('button[class*="newChat"]')?.textContent?.trim() ?? null,
  settings: q('button[class*="settings"]')?.textContent?.trim() ?? null,
  hasListArea: q('[class*="listWrap"]') !== null,
})

describe('实验区侧栏用聊天侧栏那套骨架', () => {
  it('桌面端有应用名、新建按钮与底部设置', () => {
    useAgentStore.setState({ scopeID: 'p1', session: null })
    act(() => root.render(<AgentView />))
    const s = shell()
    expect(s.appName, '应用名位置要和聊天侧栏一致').toBe('vibe study')
    expect(s.newChat, '新建按钮要用同一套文案').toBeTruthy()
    expect(s.settings, '底部要有设置入口').toBeTruthy()
    expect(s.hasListArea, '列表要有独立滚动区').toBe(true)
  })

  it('点收起按钮后侧栏消失，只剩收起态的按钮组', () => {
    useAgentStore.setState({ scopeID: 'p1', session: null })
    act(() => root.render(<AgentView />))
    const collapse = q('button[aria-label="收起边栏"]') as HTMLButtonElement
    expect(collapse, '侧栏顶部要有收起按钮').toBeTruthy()

    act(() => collapse.click())

    expect(useSettings.getState().siderCollapsed, '收起状态要落到设置里').toBe(true)
    expect(q('[class*="appName"]'), '收起后侧栏应消失').toBeNull()
    expect(q('[class*="collapsed"]'), '收起后留下展开按钮组').toBeTruthy()
  })

  it('收起状态与聊天视图共用（切回来仍然是收起的）', async () => {
    const { setSiderCollapsed } = await import('../web/src/services/settings')
    act(() => setSiderCollapsed(true))
    useAgentStore.setState({ scopeID: 'p1', session: null })
    act(() => root.render(<AgentView />))

    expect(q('[class*="appName"]')).toBeNull()
    expect(q('[class*="collapsed"]')).toBeTruthy()
  })
})
