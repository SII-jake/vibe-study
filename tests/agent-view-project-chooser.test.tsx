// @vitest-environment jsdom
/**
 * 项目选择的位置与入口（用户 2026-11-30 二次修订）。
 *
 * 第一版把项目平铺在正文中间，实测两个问题：一屏列表把对话区挤得很乱；
 * 而且只要之前进过别的会话，scopeID 已经有值，新建时正文只剩一句提示，
 * 根本没有选项目的地方。
 *
 * 现在的约定：
 * - 正文不再平铺项目列表；
 * - 项目选择在输入框上方的下拉里，新对话随时能换；
 * - 侧栏"新对话"在任何状态下都进得了草稿（不必先选项目）。
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  // jsdom 没有 ResizeObserver，Picker 的浮层定位用它测量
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
const { zh } = await import('../web/src/i18n/zh')
/** 侧栏新建按钮的文案来自共享骨架，与聊天侧栏同一个 key */
const NEW_CHAT_LABEL = zh.newChat
const { useAgentStore } = await import('../web/src/agent/store.js')

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

const projects = [
  { id: 'p1', name: '影响力指数' },
  { id: 'p2', name: 'vibe-study' },
]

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
  // 不设返回值会让 store 把 models 写成 undefined，ModelPicker 渲染时崩掉
  apiMock.listModels.mockResolvedValue([])
  apiMock.listProjects.mockResolvedValue(projects)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

/** 正文里的平铺项目列表已移除：这个类名不该再出现 */
const flatChooserRows = () =>
  [...container.querySelectorAll('[class*="chooserRow"]')] as HTMLButtonElement[]

/** 输入框上方的项目下拉 */
const projectTrigger = () =>
  container.querySelector('[class*="composerProjectRow"] [class*="pickerTrigger"]') as
    | HTMLButtonElement
    | null

describe('项目选择不再平铺在正文里', () => {
  it('没有会话时正文不给项目列表', () => {
    useAgentStore.setState({ projects, scopeID: '', session: null })
    act(() => root.render(<AgentView />))
    expect(flatChooserRows(), '正文不该再平铺项目').toHaveLength(0)
  })

  it('项目选择改在输入框上方', () => {
    useAgentStore.setState({ projects, scopeID: 'p2', draft: true, sessionID: '', session: null })
    act(() => root.render(<AgentView />))
    expect(projectTrigger(), '新对话的项目下拉要在输入框那里').not.toBeNull()
  })

  it('选过别的会话后新建，仍然有选项目的地方（第一版在这里丢过入口）', async () => {
    // 模拟"之前进过 p2 的某个会话"：scopeID 有值、sessionID 也有值
    useAgentStore.setState({
      projects,
      scopeID: 'p2',
      sessionID: 'ses_old',
      draft: false,
      session: null,
    })
    act(() => root.render(<AgentView />))
    expect(projectTrigger(), '有真实会话时不该显示（项目已定）').toBeNull()

    // 点侧栏"新对话"进入草稿
    const newBtn = [...container.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === NEW_CHAT_LABEL,
    ) as HTMLButtonElement
    expect(newBtn, '侧栏新建按钮应与聊天侧栏同一文案').toBeTruthy()
    await act(async () => {
      newBtn.click()
      await Promise.resolve()
    })

    expect(useAgentStore.getState().draft, '新建后要进草稿态').toBe(true)
    expect(projectTrigger(), '进草稿后必须能选项目').not.toBeNull()
  })

  it('没选过项目也能经侧栏新建，正文给提示而不是死路', async () => {
    useAgentStore.setState({ projects, scopeID: '', session: null })
    act(() => root.render(<AgentView />))
    const newBtn = [...container.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === NEW_CHAT_LABEL,
    ) as HTMLButtonElement
    await act(async () => {
      newBtn.click()
      await Promise.resolve()
    })
    expect(useAgentStore.getState().draft, '没有项目的草稿也要能进（进去再选）').toBe(true)
    expect(projectTrigger(), '进去之后必须能选项目').not.toBeNull()
  })
})
