// @vitest-environment jsdom
/**
 * 侧栏里的项目：点名字只展开/收起会话列表，新建对话是它右边单独的按钮
 * （用户 2026-12-02 二次修订）。
 *
 * 上一版点项目名 = 切到该项目并关掉当前会话，实测把输入框弄死了：
 * 关会话连草稿一起清，草稿态没了、sessionID 也空，输入框 disabled，
 * 用户必须再去输入框上方的项目下拉里重选一次才能打字。而"点项目名"这个动作
 * 在用户心里只是想看看这个项目下有哪些会话。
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
const { zh } = await import('../web/src/i18n/zh')

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const projects = [
  { id: 'p1', name: '影响力指数' },
  { id: 'p2', name: 'vibe-study' },
]

const SESSION_P1 = {
  id: 'ses_p1',
  title: '影响力指数里的会话',
  scope: { id: 'p1', type: 'project' },
  time: { created: 1, updated: 2 },
}
const SESSION_P2 = {
  id: 'ses_p2',
  title: 'vibe-study 里的会话',
  scope: { id: 'p2', type: 'project' },
  time: { created: 1, updated: 2 },
}

let container: HTMLDivElement
let root: Root

const drawerOf = () =>
  container.querySelector('[class*="drawer"]:not([class*="Mask"])') as HTMLElement | null

/** 项目名那一行的开关按钮（只有它带展开状态） */
const projectToggle = (name: string) =>
  [...container.querySelectorAll('button')].find(
    (b) => b.getAttribute('aria-expanded') !== null && b.textContent?.includes(name),
  ) as HTMLButtonElement | undefined

/** 项目行右侧的新建按钮 */
const projectNewButton = (name: string) =>
  [...container.querySelectorAll('button')].find(
    (b) => b.getAttribute('aria-label') === zh.agentNewSessionInProject.replace('{name}', name),
  ) as HTMLButtonElement | undefined

const textOf = (needle: string) =>
  [...container.querySelectorAll('button')].some((b) => b.textContent?.includes(needle))

const composerInput = () => container.querySelector('textarea') as HTMLTextAreaElement | null

const openDrawer = () => {
  const menu = [...container.querySelectorAll('button')].find((b) =>
    /打开边栏|打开侧栏|sidebar/i.test(b.getAttribute('aria-label') ?? ''),
  )
  expect(menu, '顶栏要有打开侧栏的菜单按钮').toBeTruthy()
  act(() => menu!.click())
}

beforeEach(async () => {
  const { setLocale } = await import('../web/src/services/settings')
  setLocale('zh-CN')
  useAgentStore.getState().reset()
  closeMobileSider()
  apiMock.listRecent.mockResolvedValue({ items: [], unreadCompletionCount: 0 })
  apiMock.listSessionStatus.mockResolvedValue({})
  apiMock.listSessions.mockImplementation(async (scope: string) =>
    scope === 'p1' ? [SESSION_P1] : [SESSION_P2],
  )
  apiMock.listQuestions.mockResolvedValue([])
  apiMock.listPermissions.mockResolvedValue([])
  apiMock.listInbox.mockResolvedValue([])
  apiMock.listAgents.mockResolvedValue([])
  apiMock.listProfiles.mockResolvedValue([])
  apiMock.listModels.mockResolvedValue([])
  apiMock.listMessages.mockResolvedValue([])
  apiMock.listProjects.mockResolvedValue(projects)
  apiMock.clearCompletionNotice.mockResolvedValue(null)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  closeMobileSider()
})

describe('项目行：点名字展开会话，右边按钮新建对话', () => {
  it('点项目名只展开会话列表，不把当前对话关掉', async () => {
    useAgentStore.setState({
      projects,
      scopeID: 'p1',
      sessionID: 'ses_p1',
      draft: false,
      session: null,
      // 当前项目的列表由 openScope 拉好放在 sessions 里，这里照实模拟
      sessions: [SESSION_P1],
    })
    act(() => root.render(<AgentView />))
    openDrawer()

    // 当前项目默认展开：打开侧栏就该看见自己在哪条会话里
    const current = projectToggle('影响力指数')
    expect(current, '项目名要是一个带展开状态的按钮').toBeTruthy()
    expect(current!.getAttribute('aria-expanded'), '当前项目默认展开').toBe('true')
    expect(textOf(SESSION_P1.title), '当前项目的会话应立即可见').toBe(true)

    // 别的项目默认收起
    const other = projectToggle('vibe-study')!
    expect(other.getAttribute('aria-expanded')).toBe('false')
    expect(textOf(SESSION_P2.title), '未展开时不该先铺出会话').toBe(false)

    await act(async () => {
      other.click()
    })

    expect(other.getAttribute('aria-expanded'), '点完要展开').toBe('true')
    expect(textOf(SESSION_P2.title), '展开后要看到这个项目的会话').toBe(true)
    // 关键回归：展开这个动作不能动当前会话
    const state = useAgentStore.getState()
    expect(state.sessionID, '点项目名不该关掉当前会话').toBe('ses_p1')
    expect(state.scopeID, '点项目名不该切走当前项目').toBe('p1')
    expect(drawerOf(), '只是看列表，抽屉不该自己关掉').not.toBeNull()
  })

  it('再点一次收起', async () => {
    useAgentStore.setState({ projects, scopeID: '', sessionID: '', session: null })
    act(() => root.render(<AgentView />))
    openDrawer()

    const toggle = projectToggle('影响力指数')!
    await act(async () => {
      toggle.click()
    })
    expect(textOf(SESSION_P1.title)).toBe(true)

    await act(async () => {
      toggle.click()
    })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(textOf(SESSION_P1.title), '收起后会话行要消失').toBe(false)
  })

  it('展开别的项目不影响正在写的草稿（用户报的就是这条）', async () => {
    useAgentStore.setState({ projects, scopeID: '', sessionID: '', session: null })
    act(() => root.render(<AgentView />))
    openDrawer()

    // 先在 p1 下开一个草稿并写点字
    await act(async () => {
      projectNewButton('影响力指数')!.click()
    })
    expect(useAgentStore.getState().draft, '点右侧新建要进入草稿').toBe(true)
    expect(useAgentStore.getState().scopeID).toBe('p1')
    expect(drawerOf(), '新建之后抽屉要让开，好让用户直接打字').toBeNull()

    await act(async () => {
      useAgentStore.getState().setDraftText('先写一半')
    })
    expect(composerInput()?.disabled, '草稿态输入框必须能打字').toBe(false)

    // 再打开抽屉去展开另一个项目
    openDrawer()
    await act(async () => {
      projectToggle('vibe-study')!.click()
    })
    expect(textOf(SESSION_P2.title), '另一个项目的会话要能看到').toBe(true)

    // 回到正文：草稿还在、还能输入
    await act(async () => {
      closeMobileSider()
    })
    const input = composerInput()
    expect(input?.disabled, '展开别的项目后输入框仍要能打字').toBe(false)
    expect(input?.value, '草稿文字不能被这次展开冲掉').toBe('先写一半')
    expect(useAgentStore.getState().scopeID, '草稿归属的项目不该被改').toBe('p1')
  })

  it('右侧按钮在该项目下新建对话（而不是当前项目）', async () => {
    useAgentStore.setState({
      projects,
      scopeID: 'p1',
      sessionID: 'ses_p1',
      draft: false,
      session: null,
    })
    act(() => root.render(<AgentView />))
    openDrawer()

    const newer = projectNewButton('vibe-study')
    expect(newer, '每个项目行都要有新建按钮').toBeTruthy()
    await act(async () => {
      newer!.click()
    })

    const state = useAgentStore.getState()
    expect(state.draft, '要进入草稿态').toBe(true)
    expect(state.scopeID, '新对话属于被点的那一行项目').toBe('p2')
    expect(state.sessionID, '新建要脱离原会话').toBe('')
    expect(drawerOf(), '手机端点完要把抽屉让开').toBeNull()
  })
})
