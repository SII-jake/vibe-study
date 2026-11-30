// @vitest-environment jsdom
/**
 * 空对话的正文里就能选项目（用户 2026-11-30）。
 *
 * 约束：草稿态（已经选完项目、正在写第一条）不能再显示项目选择，
 * 否则用户刚选完又看到一遍列表，输入框还被顶掉。
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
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
  // 不设返回值会让 store 把 models 写成 undefined，ModelPicker 渲染时崩掉（测试桩漏项，非产品缺陷）
  apiMock.listModels.mockResolvedValue([])
  apiMock.listProjects.mockResolvedValue([
    { id: 'p1', name: '影响力指数' },
    { id: 'p2', name: 'vibe-study' },
  ])
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const projects = [
  { id: 'p1', name: '影响力指数' },
  { id: 'p2', name: 'vibe-study' },
]

/**
 * 只查正文里的选择器（.chooserRow），不查整页文本。
 * 侧栏本来就列出全部项目，拿全页文本断言会永远命中侧栏那一份——
 * 分不清"正文有选择器"和"侧栏有项目列表"。
 */
const chooserRows = () => [...container.querySelectorAll('[class*="chooserRow"]')] as HTMLButtonElement[]

describe('空对话正文里的项目选择', () => {
  it('没有会话时正文给项目列表，不用先去侧栏', () => {
    useAgentStore.setState({ projects, scopeID: '', session: null })
    act(() => root.render(<AgentView />))
    const names = chooserRows().map((b) => b.textContent ?? '')
    expect(names.some((n) => n.includes('影响力指数'))).toBe(true)
    expect(names.some((n) => n.includes('vibe-study'))).toBe(true)
  })

  it('点一个项目就进这个项目的草稿态', async () => {
    useAgentStore.setState({ projects, scopeID: '', session: null })
    act(() => root.render(<AgentView />))
    const btn = chooserRows().find((b) => b.textContent?.includes('vibe-study'))!
    await act(async () => {
      btn.click()
      await Promise.resolve()
    })
    const state = useAgentStore.getState()
    expect(state.scopeID).toBe('p2')
    expect(state.draft).toBe(true)
  })

  it('草稿态正文不再显示项目列表（刚选完不该又看到一遍）', async () => {
    useAgentStore.setState({ projects, scopeID: 'p2', draft: true, session: null })
    act(() => root.render(<AgentView />))
    expect(chooserRows()).toHaveLength(0)
  })

  it('还没选项目就点侧栏新建：不进"无项目的草稿"，正文仍是选择器', async () => {
    useAgentStore.setState({ projects, scopeID: '', session: null })
    act(() => root.render(<AgentView />))
    const newBtn = [...container.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === '新建实验',
    ) as HTMLButtonElement
    await act(async () => {
      newBtn.click()
      await Promise.resolve()
    })
    const state = useAgentStore.getState()
    expect(state.draft, '没有项目的草稿发不出第一条消息').toBe(false)
    expect(chooserRows().length).toBeGreaterThan(0)
  })
})
