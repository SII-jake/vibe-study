// @vitest-environment jsdom
/**
 * 打开会话要清掉未读角标（用户 2026-12-04）。
 *
 * 现象：「Fork Synergy 仓库自行维护」那条一直挂着 2 条未读，反复点进去也不消。
 *
 * 实测过 PATCH 是有效的（清完 unreadCount 立刻变 0），所以问题在前端根本没发这个请求：
 * 判断「要不要清」时优先用 /session 列表里的条目，而那个接口不返回 completionNotice，
 * 条件于是永远不成立。角标来自 /global/recent，清除却看另一份数据。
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

const SID = 'ses_fork'
const SCOPE = 'scope-synergy'

beforeEach(() => {
  vi.clearAllMocks()
  apiMock.clearCompletionNotice.mockResolvedValue(undefined)
  apiMock.getSession.mockResolvedValue({})
  apiMock.listMessages.mockResolvedValue([])
  apiMock.listInbox.mockResolvedValue([])
  apiMock.listQuestions.mockResolvedValue([])
  apiMock.listPermissions.mockResolvedValue([])
  apiMock.listCommands.mockResolvedValue([])
  apiMock.listAgents.mockResolvedValue([])
  useAgentStore.getState().reset()
})

describe('打开带未读的会话', () => {
  it('项目列表里没有 completionNotice 时，仍要按「最近」里的未读去清', async () => {
    useAgentStore.setState({
      scopeID: SCOPE,
      // /session 列表：没有 completionNotice 这个字段
      sessions: [{ id: SID, title: 'Fork Synergy 仓库自行维护' }],
      // /global/recent：带未读，侧栏角标就是从这里来的
      recent: [
        {
          id: SID,
          title: 'Fork Synergy 仓库自行维护',
          completionNotice: { unread: true, unreadCount: 2 },
        },
      ],
      recentUnread: 2,
    })

    await useAgentStore.getState().openSession(SID, SCOPE)

    expect(apiMock.clearCompletionNotice, '点进会话就该清角标').toHaveBeenCalledWith(SID, SCOPE)
  })

  it('清除成功后本地角标一起归零，不必等下一次拉列表', async () => {
    useAgentStore.setState({
      scopeID: SCOPE,
      sessions: [{ id: SID, title: 'Fork Synergy 仓库自行维护' }],
      recent: [
        {
          id: SID,
          title: 'Fork Synergy 仓库自行维护',
          completionNotice: { unread: true, unreadCount: 2 },
        },
      ],
      recentUnread: 2,
    })

    await useAgentStore.getState().openSession(SID, SCOPE)
    await Promise.resolve()

    const state = useAgentStore.getState()
    expect(state.recent.find((item) => item.id === SID)?.completionNotice).toEqual({
      unread: false,
      unreadCount: 0,
    })
    expect(state.recentUnread).toBe(0)
  })

  it('本来就没有未读时不发多余请求', async () => {
    useAgentStore.setState({
      scopeID: SCOPE,
      sessions: [{ id: SID, title: '没有未读的会话' }],
      recent: [{ id: SID, title: '没有未读的会话', completionNotice: { unread: false, unreadCount: 0 } }],
      recentUnread: 0,
    })

    await useAgentStore.getState().openSession(SID, SCOPE)

    expect(apiMock.clearCompletionNotice).not.toHaveBeenCalled()
  })
})