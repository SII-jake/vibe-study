// @vitest-environment jsdom
/**
 * 会话忙时发出去的消息会进 inbox 排队（用户 2026-11-30）。
 *
 * 现象：agent 正在跑时再发一条，它进了 inbox，界面上却毫无痕迹，
 * 也看不到"等当前 turn 结束就插入"这个动作。
 *
 * 上游契约：
 * - `POST /input` 在忙时返回 `{status:'queued', item}`，item 就是排队项
 * - `GET  /session/{id}/inbox` 列当前排队项
 * - `POST /session/{id}/inbox/{itemID}/guide` 插到当前回合下一次模型请求之前
 * - `DELETE /session/{id}/inbox/{itemID}` 撤回
 * - SSE 事件 `session.inbox.updated` 带 `{sessionID, items}`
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
  // refreshSnapshot 里 Promise.allSettled 的参数是求值即调用的：
  // 少一个 mock 会同步抛错，四个请求就一个都不会发出去
  setActiveConn: vi.fn(),
  listConnections: vi.fn(async () => []),
  listMessages: vi.fn(),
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
// 快照（消息/提问/权限/排队）在订阅建立成功（onOpen）后才拉，
// 所以这里要主动触发一次，否则测的只是"没连上"的状态
vi.mock('../web/src/agent/events.js', () => ({
  subscribeAgentEvents: vi.fn((options: { onOpen?: () => void }) => {
    void options.onOpen?.()
    return { close: () => {} }
  }),
}))

import { useAgentStore } from '../web/src/agent/store.js'
import { applyAgentEvent, createAgentSessionState } from '../web/src/agent/parts.js'
import { describeInboxItem } from '../web/src/agent/inbox.js'

const SCOPE = 'proj1'
const SESSION = 'ses_a'

const item = (id: string, title: string, mode: 'task' | 'steer' | 'context' = 'steer') => ({
  id,
  sessionID: SESSION,
  mode,
  summary: { title },
  source: { type: 'user' },
  time: { created: 1796000000000 },
  orderKey: `ord_${id}`,
  messageID: `msg_${id}`,
})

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
  apiMock.listMessages.mockResolvedValue([])
  apiMock.listAgents.mockResolvedValue([])
  apiMock.getSession.mockResolvedValue({})
  apiMock.clearCompletionNotice.mockResolvedValue({})
})

describe('排队消息进入界面', () => {
  it('打开会话时把 inbox 拉进快照', async () => {
    apiMock.listInbox.mockResolvedValue([item('inb_1', '等一下再看这个')])

    await useAgentStore.getState().openSession(SESSION, SCOPE)
    await vi.waitFor(() => expect(apiMock.listInbox).toHaveBeenCalledWith(SESSION, SCOPE))
    await vi.waitFor(() => expect(useAgentStore.getState().session?.inbox ?? []).toHaveLength(1))
    expect(useAgentStore.getState().session?.inbox).toHaveLength(1)
  })

  it('忙时发送返回 queued，那条消息立刻出现在排队里（不用等下次轮询）', async () => {
    await useAgentStore.getState().openSession(SESSION, SCOPE)
    // 上游对空闲会话也回 queued，但那条会立刻物化成正式消息；
    // 只有真忙时才该垫排队行，所以这条用例必须先落到 busy（见 docs/risks/frontend-risks.md）
    useAgentStore.setState({
      session: { ...useAgentStore.getState().session!, status: 'busy' },
    })
    apiMock.sendMessage.mockResolvedValue({ status: 'queued', item: item('inb_9', '排着的那句') })

    await useAgentStore.getState().send('排着的那句', [])

    const inbox = useAgentStore.getState().session?.inbox ?? []
    expect(inbox.map((entry) => entry.id)).toEqual(['inb_9'])
  })

  it('session.inbox.updated 事件整体替换排队列表', () => {
    const state = createAgentSessionState(SESSION)

    const next = applyAgentEvent(state, {
      type: 'session.inbox.updated',
      properties: { sessionID: SESSION, items: [item('inb_a', 'A'), item('inb_b', 'B')] },
    })

    expect((next.inbox ?? []).map((entry) => entry.id)).toEqual(['inb_a', 'inb_b'])
  })

  it('别的会话的 inbox 事件不影响当前会话（引用不变，便于跳过重渲染）', () => {
    const state = createAgentSessionState(SESSION)

    const next = applyAgentEvent(state, {
      type: 'session.inbox.updated',
      properties: { sessionID: 'ses_other', items: [item('inb_x', 'X')] },
    })

    expect(next).toBe(state)
  })
})

describe('排队消息的两个动作', () => {
  it('插入当前回合走 guide，成功后从排队里去掉', async () => {
    apiMock.listInbox.mockResolvedValue([item('inb_1', '插进去')])
    await useAgentStore.getState().openSession(SESSION, SCOPE)
    await vi.waitFor(() => expect(useAgentStore.getState().session?.inbox ?? []).toHaveLength(1))
    apiMock.guideInboxItem.mockResolvedValue({ ...item('inb_1', '插进去'), mode: 'steer' })

    await useAgentStore.getState().guideInbox('inb_1')

    expect(apiMock.guideInboxItem).toHaveBeenCalledWith(SESSION, 'inb_1', SCOPE)
    expect(useAgentStore.getState().session?.inbox ?? []).toHaveLength(0)
  })

  it('撤回走 DELETE，成功后从排队里去掉', async () => {
    apiMock.listInbox.mockResolvedValue([item('inb_1', '撤掉')])
    await useAgentStore.getState().openSession(SESSION, SCOPE)
    await vi.waitFor(() => expect(useAgentStore.getState().session?.inbox ?? []).toHaveLength(1))
    apiMock.removeInboxItem.mockResolvedValue(undefined)

    await useAgentStore.getState().removeInbox('inb_1')

    expect(apiMock.removeInboxItem).toHaveBeenCalledWith(SESSION, 'inb_1', SCOPE)
    expect(useAgentStore.getState().session?.inbox ?? []).toHaveLength(0)
  })

  it('guide 失败时保留排队项并报错（不能假装成功）', async () => {
    apiMock.listInbox.mockResolvedValue([item('inb_1', '插不进去')])
    await useAgentStore.getState().openSession(SESSION, SCOPE)
    await vi.waitFor(() => expect(useAgentStore.getState().session?.inbox ?? []).toHaveLength(1))
    apiMock.guideInboxItem.mockRejectedValue(new Error('回合已结束'))

    await useAgentStore.getState().guideInbox('inb_1')

    expect(useAgentStore.getState().session?.inbox ?? []).toHaveLength(1)
    expect(useAgentStore.getState().error).toContain('回合已结束')
  })
})

describe('排队项的展示信息', () => {
  it('有标题就用标题（上游给真正描述性标题时）', () => {
    expect(describeInboxItem(item('inb_1', '排着的这句')).title).toBe('排着的这句')
  })

  /**
   * 真机暴露：上游给用户自己发的排队消息填的标题是固定的 "Queued by you"，
   * 真实文字在 summary.preview / detail.text 里。照标题优先取值，界面上每条
   * 都显示 "Queued by you"，用户看不出自己排的是哪句话。
   */
  it('上游只给通用标题时，显示用户真正的文字（preview 优先）', () => {
    const real = {
      id: 'inb_real',
      sessionID: SESSION,
      mode: 'steer' as const,
      summary: { title: 'Queued by you', preview: '这条是我真正的文字' },
      detail: { text: '这条是我真正的文字' },
    }
    expect(describeInboxItem(real).title).toBe('这条是我真正的文字')
  })

  it('preview 为空时退到 detail.text', () => {
    const real = {
      id: 'inb_real2',
      sessionID: SESSION,
      mode: 'steer' as const,
      summary: { title: 'Queued by you', preview: '' },
      detail: { text: '正文里的文字' },
    }
    expect(describeInboxItem(real).title).toBe('正文里的文字')
  })

  it('没有标题时回落到 summary.preview，再回落到 detail.text', () => {
    const noTitle = { ...item('inb_2', ''), summary: { title: '', preview: '预览文字' } }
    expect(describeInboxItem(noTitle).title).toBe('预览文字')

    const onlyDetail = { ...item('inb_3', ''), summary: { title: '' }, detail: { text: '正文文字' } }
    expect(describeInboxItem(onlyDetail).title).toBe('正文文字')
  })

  it('全都没有时给一句占位，不留空格子', () => {
    const bare = { ...item('inb_4', ''), summary: { title: '' } }
    expect(describeInboxItem(bare).title).not.toBe('')
  })

  it('失败的排队项要标出来（否则会一直默默排着）', () => {
    const failed = { ...item('inb_5', '失败的'), status: 'failed' as const, failReason: '模型不支持' }
    expect(describeInboxItem(failed)).toMatchObject({ title: '失败的', failed: true })
  })
})
