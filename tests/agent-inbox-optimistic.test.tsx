// @vitest-environment jsdom
/**
 * 「我刚发的那条」在排队区的显示（用户 2026-11-30）。
 *
 * 现象一：会话明明空闲，发一条消息，输入框上方冒出两行一样的排队消息，
 * 过一会儿两行一起消失——看着像发重了。
 * 现象二：空闲会话根本不需要"等待"，那行排队提示纯属误导。
 *
 * 根因：`POST /input` 对**空闲**会话也返回 `status:'queued'`，而队列项随即被
 * 物化成真正的消息；同时 SSE 的 session.inbox.updated 可能先于 HTTP 响应到达，
 * 本地再乐观追加一次，同一个 id 就出现两遍。
 *
 * 期望：
 * - 会话忙：本地先垫一条，且同一个 id 不重复；
 * - 会话空闲：不垫（它马上就是正式消息，不该显示成"排队等待"）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Options = { onEvent?: (e: unknown) => void; onOpen?: () => void }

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

const captured = { options: null as Options | null }
vi.mock('../web/src/agent/api.js', () => apiMock)
vi.mock('../web/src/agent/events.js', () => ({
  subscribeAgentEvents: vi.fn((options: Options) => {
    captured.options = options
    return { close: () => {} }
  }),
}))

import { useAgentStore } from '../web/src/agent/store.js'

const SCOPE = 'proj1'
const SESSION = 'ses_a'

const item = (id: string, title = '我刚发的那句') => ({
  id,
  sessionID: SESSION,
  mode: 'task' as const,
  summary: { title },
  source: { type: 'user' },
  time: { created: 1796000000000 },
  orderKey: `ord_${id}`,
  messageID: `msg_${id}`,
})

beforeEach(() => {
  vi.clearAllMocks()
  captured.options = null
  useAgentStore.getState().reset()
  useAgentStore.setState({ scopeID: SCOPE })
  apiMock.listRecent.mockResolvedValue({ items: [], unreadCompletionCount: 0 })
  apiMock.listSessionStatus.mockResolvedValue({})
  apiMock.listSessions.mockResolvedValue([])
  apiMock.listQuestions.mockResolvedValue([])
  apiMock.listPermissions.mockResolvedValue([])
  apiMock.listInbox.mockResolvedValue([])
  apiMock.listMessages.mockResolvedValue([])
  apiMock.listAgents.mockResolvedValue([])
  apiMock.getSession.mockResolvedValue({})
  apiMock.clearCompletionNotice.mockResolvedValue({})
})

const inboxIDs = () => (useAgentStore.getState().session?.inbox ?? []).map((entry) => entry.id)

describe('我刚发的那条不该出现两行', () => {
  it('SSE 先到、HTTP 后到：同一个 id 只留一行', async () => {
    await useAgentStore.getState().openSession(SESSION, SCOPE)
    // 会话在跑，消息确实要排队
    captured.options?.onEvent?.({
      type: 'session.status',
      properties: { sessionID: SESSION, status: { type: 'busy' } },
    })

    // HTTP 响应还没回来，SSE 已经把这条排队项推下来了
    captured.options?.onEvent?.({
      type: 'session.inbox.updated',
      properties: { sessionID: SESSION, items: [item('inb_1')] },
    })
    expect(inboxIDs()).toEqual(['inb_1'])

    apiMock.sendMessage.mockResolvedValue({ status: 'queued', item: item('inb_1') })
    await useAgentStore.getState().send('我刚发的那句', [])

    expect(inboxIDs(), '同一条排了两次').toEqual(['inb_1'])
  })

  it('HTTP 先到、SSE 后到：也只留一行', async () => {
    await useAgentStore.getState().openSession(SESSION, SCOPE)
    captured.options?.onEvent?.({
      type: 'session.status',
      properties: { sessionID: SESSION, status: { type: 'busy' } },
    })

    apiMock.sendMessage.mockResolvedValue({ status: 'queued', item: item('inb_2') })
    await useAgentStore.getState().send('我刚发的那句', [])
    expect(inboxIDs()).toEqual(['inb_2'])

    captured.options?.onEvent?.({
      type: 'session.inbox.updated',
      properties: { sessionID: SESSION, items: [item('inb_2')] },
    })
    expect(inboxIDs(), '事件回来后又多出一行').toEqual(['inb_2'])
  })

  it('会话空闲时不显示"排队等待"：它马上就是正式消息', async () => {
    await useAgentStore.getState().openSession(SESSION, SCOPE)
    expect(useAgentStore.getState().session?.status).toBe('idle')

    // 上游对空闲会话同样回 queued，但队列项会被立刻物化
    apiMock.sendMessage.mockResolvedValue({ status: 'queued', item: item('inb_3') })
    await useAgentStore.getState().send('我先说一句', [])

    expect(inboxIDs(), '空闲会话不该出现排队行').toEqual([])
  })

  it('已有的排队项不受影响（本地垫一条不能把队列清空）', async () => {
    // 打开时就有一条更早的排队项：快照会在 onOpen 里拉一次
    apiMock.listInbox.mockResolvedValue([item('inb_old', '更早排的那句')])
    await useAgentStore.getState().openSession(SESSION, SCOPE)
    captured.options?.onOpen?.()
    await vi.waitFor(() => expect(inboxIDs()).toEqual(['inb_old']))

    captured.options?.onEvent?.({
      type: 'session.status',
      properties: { sessionID: SESSION, status: { type: 'busy' } },
    })
    apiMock.sendMessage.mockResolvedValue({ status: 'queued', item: item('inb_new', '新排的') })
    await useAgentStore.getState().send('新排的', [])

    expect(inboxIDs(), '应保留旧项并追加新项').toEqual(['inb_old', 'inb_new'])
  })
})
