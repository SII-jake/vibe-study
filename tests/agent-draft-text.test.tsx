// @vitest-environment jsdom
/**
 * 输入框草稿按会话隔离（用户 2026-11-30）。
 *
 * 现象：在一段没发送的文字上切到另一个会话，文字跟着过去了。
 * 期望：每个会话各自的草稿，切回来还在，互不串。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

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
}))

vi.mock('../web/src/agent/api.js', () => apiMock)
vi.mock('../web/src/agent/events.js', () => ({
  subscribeAgentEvents: vi.fn(() => ({ close: () => {} })),
}))

import { useAgentStore, draftKeyOf } from '../web/src/agent/store.js'

const SESSION_A = 'ses_a'
const SESSION_B = 'ses_b'
const SCOPE = 'proj1'

beforeEach(() => {
  vi.clearAllMocks()
  useAgentStore.getState().reset()
  useAgentStore.setState({ scopeID: SCOPE })
  apiMock.listRecent.mockResolvedValue({ items: [], unreadCompletionCount: 0 })
  apiMock.listSessionStatus.mockResolvedValue({})
  apiMock.listSessions.mockResolvedValue([])
  apiMock.listQuestions.mockResolvedValue([])
  apiMock.listPermissions.mockResolvedValue([])
  apiMock.listInbox.mockResolvedValue([])
  apiMock.listAgents.mockResolvedValue([])
  apiMock.getSession.mockResolvedValue({})
  apiMock.clearCompletionNotice.mockResolvedValue({})
})

describe('草稿文字按会话绑定', () => {
  it('两个会话各存各的字，切来切去都不串', async () => {
    await useAgentStore.getState().openSession(SESSION_A, SCOPE)
    useAgentStore.getState().setDraftText('A 的草稿')

    await useAgentStore.getState().openSession(SESSION_B, SCOPE)
    expect(useAgentStore.getState().draftTextFor(SESSION_B)).toBe('')
    useAgentStore.getState().setDraftText('B 的草稿')

    await useAgentStore.getState().openSession(SESSION_A, SCOPE)
    expect(useAgentStore.getState().draftTextFor(SESSION_A)).toBe('A 的草稿')

    await useAgentStore.getState().openSession(SESSION_B, SCOPE)
    expect(useAgentStore.getState().draftTextFor(SESSION_B)).toBe('B 的草稿')
  })

  it('新建的草稿会话与已有会话互不影响', () => {
    useAgentStore.getState().newSession(SCOPE)
    useAgentStore.getState().setDraftText('新会话要写的话')
    const newKey = draftKeyOf(useAgentStore.getState())

    useAgentStore.setState({ sessionID: SESSION_A, draft: false })
    expect(useAgentStore.getState().draftTextFor(SESSION_A)).toBe('')
    expect(useAgentStore.getState().drafts[newKey]?.text).toBe('新会话要写的话')
  })

  it('发送成功后只清掉该会话的草稿，别的会话不受影响', async () => {
    await useAgentStore.getState().openSession(SESSION_A, SCOPE)
    useAgentStore.getState().setDraftText('A 的草稿')
    await useAgentStore.getState().openSession(SESSION_B, SCOPE)
    useAgentStore.getState().setDraftText('B 的草稿')

    apiMock.sendMessage.mockResolvedValue({ status: 'started' })
    await useAgentStore.getState().send('B 的草稿', [])

    expect(useAgentStore.getState().draftTextFor(SESSION_B)).toBe('')
    expect(useAgentStore.getState().draftTextFor(SESSION_A)).toBe('A 的草稿')
  })

  it('空白文字不占位：全是空白等于没有草稿', () => {
    useAgentStore.setState({ sessionID: SESSION_A, draft: false })
    useAgentStore.getState().setDraftText('   ')
    expect(useAgentStore.getState().draftTextFor(SESSION_A)).toBe('')
  })
})
