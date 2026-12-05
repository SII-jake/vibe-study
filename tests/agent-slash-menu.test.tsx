// @vitest-environment jsdom
/**
 * 输入框的斜杠命令下拉（用户 2026-12-03）。
 *
 * 纯逻辑在 agent-slash.test.ts 里定过契约；这里验组件真的把它接上了：
 * 打斜杠弹菜单、前缀过滤、回车选中、Esc 收起、发命令走命令接口而不是普通消息。
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
  listCommands: vi.fn(),
  runCommand: vi.fn(),
  summarizeSession: vi.fn(),
}))
vi.mock('../web/src/agent/api.js', () => apiMock)
vi.mock('../web/src/agent/events.js', () => ({
  subscribeAgentEvents: vi.fn(() => ({ close: () => {} })),
}))

// 输入框链路会拖进 Tooltip → viewport，jsdom 没有 matchMedia，必须在导入前补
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

const { AgentComposer } = await import('../web/src/agent/components/AgentComposer')
const { useAgentStore } = await import('../web/src/agent/store.js')
const { createAgentSessionState } = await import('../web/src/agent/parts.js')

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const SESSION = 'ses_a'
const SCOPE = 'proj1'

let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  const { setLocale } = await import('../web/src/services/settings')
  setLocale('zh-CN')
  useAgentStore.getState().reset()
  apiMock.runCommand.mockReset()
  apiMock.runCommand.mockResolvedValue(undefined)
  apiMock.summarizeSession.mockReset()
  apiMock.summarizeSession.mockResolvedValue(undefined)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
})

const COMMANDS = [
  { name: 'compact', description: '压缩会话历史' },
  { name: 'commit', description: '提交改动' },
  { name: 'continue', description: '继续上次' },
]

/** 已有会话、命令清单就绪，输入框里放一段草稿 */
const renderWithSession = (text = '') => {
  useAgentStore.setState({
    scopeID: SCOPE,
    sessionID: SESSION,
    draft: false,
    commands: COMMANDS,
    session: createAgentSessionState(SESSION),
    drafts: text === '' ? {} : { [SESSION]: { text, attachments: [] } },
  })
  act(() => root.render(<AgentComposer />))
}

const type = (value: string) => act(() => useAgentStore.getState().setDraftText(value))
const menu = () => container.querySelector('[class*="commandMenu"]')
const items = () => [...container.querySelectorAll('[class*="commandItem"]')] as HTMLButtonElement[]
const textarea = () => container.querySelector('textarea') as HTMLTextAreaElement
const press = (key: string) =>
  act(() => {
    textarea().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
  })

describe('斜杠命令下拉', () => {
  it('打一个斜杠就弹菜单，列出可用命令', () => {
    renderWithSession()
    type('/')
    expect(menu(), '要弹菜单').not.toBeNull()
    expect(items().map((item) => item.textContent)).toEqual([
      '/compact压缩会话历史',
      '/commit提交改动',
      '/continue继续上次',
    ])
  })

  it('普通文字不弹菜单', () => {
    renderWithSession()
    type('帮我看看这个报错')
    expect(menu()).toBeNull()
  })

  it('按前缀过滤，命不中就收起', () => {
    renderWithSession()
    type('/com')
    expect(items()).toHaveLength(2)
    type('/zzz')
    expect(menu()).toBeNull()
  })

  it('回车选中第一项，草稿补成「命令名 + 空格」', () => {
    renderWithSession()
    type('/co')
    press('Enter')
    expect(useAgentStore.getState().drafts[SESSION]?.text).toBe('/compact ')
    expect(menu(), '选完收起').toBeNull()
  })

  it('方向键换选中项，Esc 收起', () => {
    renderWithSession()
    type('/co')
    press('ArrowDown')
    expect(items()[1]?.getAttribute('aria-selected')).toBe('true')
    press('Escape')
    expect(menu()).toBeNull()
  })

  it('按 Esc 收起后继续打字能重新弹出', () => {
    renderWithSession()
    type('/co')
    press('Escape')
    expect(menu()).toBeNull()
    type('/com')
    expect(menu()).not.toBeNull()
  })

  it('/compact 走 summarize（它不是注册命令），不再是普通消息', async () => {
    renderWithSession('/compact')
    useAgentStore.setState({ currentModel: { providerID: 'p', modelID: 'm' } })
    await act(async () => {
      press('Enter')
      await Promise.resolve()
    })
    expect(apiMock.summarizeSession).toHaveBeenCalledWith(SESSION, SCOPE, { providerID: 'p', modelID: 'm' })
    expect(apiMock.runCommand).not.toHaveBeenCalled()
    expect(apiMock.sendMessage).not.toHaveBeenCalled()
  })

  it('提交普通命令走命令接口，不当普通消息发', async () => {
    renderWithSession('/commit -m "fix x"')
    await act(async () => {
      press('Enter')
      await Promise.resolve()
    })
    expect(apiMock.runCommand).toHaveBeenCalledWith(SESSION, SCOPE, 'commit', '-m "fix x"')
    expect(apiMock.sendMessage).not.toHaveBeenCalled()
  })

  it('打错的命令名照常当消息发出去', async () => {
    renderWithSession('/compcat')
    await act(async () => {
      press('Enter')
      await Promise.resolve()
    })
    expect(apiMock.runCommand).not.toHaveBeenCalled()
    expect(apiMock.sendMessage).toHaveBeenCalled()
  })

  it('草稿态（还没建会话）不弹菜单——命令都作用于会话', () => {
    useAgentStore.setState({
      scopeID: SCOPE,
      sessionID: '',
      draft: true,
      commands: COMMANDS,
      session: createAgentSessionState(''),
      projects: [{ id: SCOPE, name: '项目' }],
    })
    act(() => root.render(<AgentComposer />))
    type('/')
    expect(menu()).toBeNull()
  })
})