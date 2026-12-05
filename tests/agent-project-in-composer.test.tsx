// @vitest-environment jsdom
/**
 * 项目选择放在输入框那里，做成下拉（用户 2026-11-30）。
 *
 * 原先平铺在正文中间，一屏列表把对话区挤得很乱；而且只要之前进过别的会话，
 * 新建时 scopeID 已经有值，正文就直接渲染"空提示"，根本没有选项目的地方。
 *
 * 期望：
 * - 新对话（还没发第一条）在输入框上方给一个项目下拉，随时能换项目；
 * - 正文不再平铺项目列表；
 * - 已经有真实会话时不显示这个下拉（项目已定，中途换项目没有语义）。
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  // jsdom 没有 ResizeObserver，而 Picker 的浮层定位（components/base/anchored）用它测量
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

const { AgentComposer } = await import('../web/src/agent/components/AgentComposer')
const { useAgentStore } = await import('../web/src/agent/store.js')
const { createAgentSessionState } = await import('../web/src/agent/parts.js')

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
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

/** 输入框上方的项目下拉触发器（整页只有一个，正文里不再有项目列表） */
const projectTrigger = () =>
  container.querySelector('[class*="composerProjectRow"] [class*="pickerTrigger"]') as
    | HTMLButtonElement
    | null

/** 下拉菜单被 portal 到 body，不在 container 里 */
const menuItems = () =>
  [...document.querySelectorAll('[class*="pickerMenu"] [class*="pickerItem"]')] as HTMLButtonElement[]

const renderDraft = (scopeID: string) => {
  useAgentStore.setState({
    scopeID,
    sessionID: '',
    draft: true,
    projects,
    session: createAgentSessionState(''),
  })
  act(() => root.render(<AgentComposer />))
}

describe('新对话在输入框上方选项目', () => {
  it('草稿态给出项目下拉，标签是当前项目', () => {
    renderDraft('p2')
    const trigger = projectTrigger()
    expect(trigger, '新对话必须有选项目的地方').not.toBeNull()
    expect(trigger?.textContent).toContain('vibe-study')
  })

  it('还没选项目时也给下拉（不是一片死掉、无处可选）', () => {
    renderDraft('')
    const trigger = projectTrigger()
    expect(trigger, '没选项目时更要能选').not.toBeNull()
    expect(trigger?.textContent).toContain('选择项目')
  })

  it('点开是下拉菜单，列出全部项目', () => {
    renderDraft('p2')
    act(() => projectTrigger()!.click())
    const names = menuItems().map((b) => b.textContent ?? '')
    expect(names.some((n) => n.includes('影响力指数'))).toBe(true)
    expect(names.some((n) => n.includes('vibe-study'))).toBe(true)
  })

  it('选另一个项目就切到那个项目的草稿', () => {
    renderDraft('p2')
    act(() => projectTrigger()!.click())
    const other = menuItems().find((b) => b.textContent?.includes('影响力指数'))!
    act(() => other.click())

    const state = useAgentStore.getState()
    expect(state.scopeID).toBe('p1')
    expect(state.draft).toBe(true)
  })

  it('已有真实会话时不显示项目下拉（项目已定）', () => {
    useAgentStore.setState({
      scopeID: 'p2',
      sessionID: 'ses_a',
      draft: false,
      projects,
      session: createAgentSessionState('ses_a'),
    })
    act(() => root.render(<AgentComposer />))
    expect(projectTrigger(), '真实会话中途换项目没有语义').toBeNull()
  })
})

/**
 * 草稿期换项目，已经打的字不能凭空消失。
 *
 * 草稿按 `draft:<scopeID>` 存，换项目就换了键；不迁移的话用户刚写的内容
 * 会在切项目的一瞬间没了。
 */
describe('草稿期换项目不丢已输入内容', () => {
  it('换项目时把文字带到新项目', async () => {
    renderDraft('p2')
    act(() => useAgentStore.getState().setDraftText('帮我看看这个仓库'))

    await act(async () => {
      await useAgentStore.getState().newSession('p1')
    })

    const state = useAgentStore.getState()
    expect(state.scopeID).toBe('p1')
    expect(state.draftTextFor('draft:p1')).toBe('帮我看看这个仓库')
  })

  it('目标项目已有内容时不覆盖，原草稿留在原项目里', async () => {
    useAgentStore.setState({ drafts: { 'draft:p1': { text: '目标项目原有的字', attachments: [] } } })
    renderDraft('p2')
    act(() => useAgentStore.getState().setDraftText('当前项目写的字'))

    await act(async () => {
      await useAgentStore.getState().newSession('p1')
    })

    const state = useAgentStore.getState()
    expect(state.draftTextFor('draft:p1'), '不能悄悄覆盖目标项目已有的草稿').toBe('目标项目原有的字')
    expect(state.draftTextFor('draft:p2'), '原草稿应留在原项目，回去还能看到').toBe('当前项目写的字')
  })
})
