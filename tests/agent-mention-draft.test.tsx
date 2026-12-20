// @vitest-environment jsdom
/**
 * 「新对话」草稿态下也要能 @ 引用会话（用户 2026-12-20：手机端 @ 不好使了）。
 *
 * 手机端建新会话的路径是先点「新对话」——那是草稿态（sessionID 为空），
 * 第一条消息发出才真正建会话。mention 只往正文里插一段文字，不依赖已有会话，
 * 却沿用了斜杠命令那道「草稿态没有会话，菜单不弹」的门，于是 @ 毫无反应。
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
  listCommands: vi.fn(),
  runCommand: vi.fn(),
  summarizeSession: vi.fn(),
  searchSessions: vi.fn(async () => []),
}))
vi.mock('../web/src/agent/api.js', () => apiMock)
vi.mock('../web/src/agent/events.js', () => ({
  subscribeAgentEvents: vi.fn(() => ({ close: () => {} })),
}))

const { AgentComposer } = await import('../web/src/agent/components/AgentComposer')
const { useAgentStore } = await import('../web/src/agent/store.js')

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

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
  document.body.innerHTML = ''
})

const recent = [{ id: 'ses_b', title: 'VibeStudy 开发', scope: { id: 'proj1' } }]

/** 在输入框里「敲」出文本（React 受控输入：走原生 setter + input 事件） */
const typeInto = (value: string) => {
  const textarea = container.querySelector('textarea') as HTMLTextAreaElement
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  act(() => {
    setter.call(textarea, value)
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const mentionMenu = () => container.querySelector('[role="listbox"]')

describe('草稿态（新对话）下的 @ 会话引用', () => {
  it('打 @ 就弹出最近会话候选', () => {
    useAgentStore.setState({
      scopeID: 'proj1',
      sessionID: '',
      draft: true,
      recent,
      drafts: {},
    })
    act(() => root.render(<AgentComposer />))
    typeInto('@')

    expect(mentionMenu(), '草稿态也应该弹 @ 候选').not.toBeNull()
    expect(mentionMenu()!.textContent).toContain('VibeStudy 开发')
  })

  it('点候选把引用插进草稿', () => {
    useAgentStore.setState({
      scopeID: 'proj1',
      sessionID: '',
      draft: true,
      recent,
      drafts: {},
    })
    act(() => root.render(<AgentComposer />))
    typeInto('@')

    const item = mentionMenu()!.querySelector('[role="option"]') as HTMLButtonElement
    act(() => {
      item.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    })

    expect(useAgentStore.getState().drafts['draft:proj1']?.text).toBe(
      '@VibeStudy 开发（ses_b）',
    )
  })

  it('斜杠命令仍然只在已有会话里弹（命令要作用在会话上）', () => {
    useAgentStore.setState({
      scopeID: 'proj1',
      sessionID: '',
      draft: true,
      commands: [{ name: 'compact', description: '压缩会话历史' }],
      recent,
      drafts: {},
    })
    act(() => root.render(<AgentComposer />))
    typeInto('/')

    expect(mentionMenu()).toBeNull()
  })
})
