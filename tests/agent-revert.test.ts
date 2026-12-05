// @vitest-environment jsdom
/**
 * 回退到某条消息（用户 2026-12-05）。
 *
 * 需求：从某条消息开始，把这条及之后的内容清掉，再重新发送——是 revert，不是 fork。
 *
 * 上游提供 POST /session/:id/rollback（cutMessageID 模式：该条及之后从有效历史里
 * 摘掉，要求会话空闲）。这里守住三件事：空闲时才调、被回退那条的原文要回到输入框、
 * 运行中不硬调（上游会 assertIdle）。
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
  abandonSession: vi.fn(),
  rollbackSession: vi.fn(),
  readWorkspaceFile: vi.fn(),
  guideInboxItem: vi.fn(),
  removeInboxItem: vi.fn(),
  listCommands: vi.fn(),
  setActiveConn: vi.fn(),
  listConnections: vi.fn(async () => []),
  listMessages: vi.fn(),
}))

vi.mock('../web/src/agent/api.js', () => apiMock)
vi.mock('../web/src/agent/events.js', () => ({
  subscribeAgentEvents: vi.fn(() => ({ close: () => {} })),
}))

const { useAgentStore } = await import('../web/src/agent/store.js')
const { createAgentSessionState } = await import('../web/src/agent/parts.js')

const SID = 'ses_revert'
const SCOPE = 'scope-1'

const setup = (status: 'idle' | 'busy') => {
  useAgentStore.setState({
    sessionID: SID,
    scopeID: SCOPE,
    draft: false,
    drafts: {},
    session: {
      ...createAgentSessionState(SID),
      status,
      order: ['p1', 'p2'],
      parts: {
        p1: { id: 'p1', messageID: 'm1', type: 'text', text: '第一条' },
        p2: { id: 'p2', messageID: 'm2', type: 'text', text: '第二条' },
      },
      roles: { m1: 'user', m2: 'user' },
    },
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  apiMock.rollbackSession.mockResolvedValue({ id: 'hist_1', type: 'rollback' })
  apiMock.getSession.mockResolvedValue({})
  apiMock.listMessages.mockResolvedValue([])
  apiMock.listInbox.mockResolvedValue([])
  apiMock.listQuestions.mockResolvedValue([])
  apiMock.listPermissions.mockResolvedValue([])
  apiMock.listCommands.mockResolvedValue([])
  apiMock.listAgents.mockResolvedValue([])
  apiMock.listSessionStatus.mockResolvedValue({})
  apiMock.clearCompletionNotice.mockResolvedValue(null)
  useAgentStore.getState().reset()
})

describe('回退到某条消息', () => {
  it('按 cutMessageID 调 rollback，并把那条原文放回输入框', async () => {
    setup('idle')
    const ok = await useAgentStore.getState().revertTo('m1')

    expect(ok).toBe(true)
    expect(apiMock.rollbackSession).toHaveBeenCalledWith(SID, SCOPE, { cutMessageID: 'm1' })
    expect(useAgentStore.getState().drafts[SID]?.text).toBe('第一条')
  })

  it('运行中不硬调：上游 rollback 要求空闲', async () => {
    setup('busy')
    const ok = await useAgentStore.getState().revertTo('m1')

    expect(ok).toBe(false)
    expect(apiMock.rollbackSession).not.toHaveBeenCalled()
    expect(useAgentStore.getState().error).toContain('运行')
  })
})