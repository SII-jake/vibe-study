// @vitest-environment jsdom
/**
 * Agent 正文要标成「可选中复制」区（用户 2026-12-02）。
 *
 * 只改守卫不接线等于没改：壳只看 selectionGuard 上报的值，而上报值依赖正文
 * 带 data-select-text。这里钉住视图确实打了这个标记，否则测试全绿但手机依旧选不了。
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
const { installSelectionGuard } = await import('../web/src/services/selectionGuard.js')

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const AGENT_TEXT = '这段正文应该能被选中复制'
const USER_TEXT = '我发的这句话也应该能选中复制'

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
  apiMock.listMessages.mockResolvedValue([])
  apiMock.listProjects.mockResolvedValue([{ id: 'p1', name: '影响力指数' }])

  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const renderWithMessages = () => {
  const session = createAgentSessionState('ses_sel')
  session.order = ['prt_u', 'prt_a']
  session.parts = {
    prt_u: { id: 'prt_u', sessionID: 'ses_sel', messageID: 'msg_u', type: 'text', text: USER_TEXT },
    prt_a: { id: 'prt_a', sessionID: 'ses_sel', messageID: 'msg_a', type: 'text', text: AGENT_TEXT },
  } as unknown as typeof session.parts
  session.roles = { msg_u: 'user', msg_a: 'assistant' }

  useAgentStore.setState({
    projects: [{ id: 'p1', name: '影响力指数' }],
    scopeID: 'p1',
    sessionID: 'ses_sel',
    draft: false,
    session,
    sessions: [
      {
        id: 'ses_sel',
        title: '可选中的会话',
        scope: { id: 'p1', type: 'project' },
        time: { created: 1, updated: 2 },
      },
    ],
  })
  act(() => root.render(<AgentView />))
}

describe('Agent 正文可选中复制', () => {
  it('每条消息都落在 data-select-text 区里', () => {
    renderWithMessages()
    const marked = [...container.querySelectorAll('[data-select-text]')]
    expect(marked.length, '用户与助手两轮都该被标记').toBeGreaterThanOrEqual(2)
    const all = marked.map((node) => node.textContent ?? '').join('\n')
    expect(all, '正文要在可选中区里').toContain(AGENT_TEXT)
    expect(all, '用户气泡也要在可选中区里').toContain(USER_TEXT)
  })

  it('选中正文后守卫上报放行，系统复制菜单才不会被壳掐掉', () => {
    const reported: boolean[] = []
    Object.defineProperty(window, 'VibeSelectionGuard', {
      configurable: true,
      value: { setEditableFocused: (focused: boolean) => reported.push(focused) },
    })
    const teardown = installSelectionGuard()
    try {
      renderWithMessages()
      const marked = [...container.querySelectorAll('[data-select-text]')].find((node) =>
        (node.textContent ?? '').includes(AGENT_TEXT),
      )!
      const range = document.createRange()
      range.selectNodeContents(marked)
      const selection = window.getSelection()!
      selection.removeAllRanges()
      selection.addRange(range)
      document.dispatchEvent(new Event('selectionchange'))

      expect(reported.at(-1), '选中正文必须上报放行').toBe(true)
    } finally {
      teardown()
      window.getSelection()?.removeAllRanges()
      delete (window as { VibeSelectionGuard?: unknown }).VibeSelectionGuard
    }
  })
})