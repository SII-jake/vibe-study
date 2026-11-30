// @vitest-environment jsdom
/**
 * 侧栏的「在跑 / 跑完了」标记（用户 2026-11-30）。
 *
 * 背景：Synergy 是异步的，可能同时多个会话在跑；用户只想扫一眼侧栏就知道
 * 哪个跑完了，不想一个个点开看。
 *
 * 数据来自两处，缺一不可：
 * - /api/agent/recent（= /global/recent）→ completionNotice 未读角标
 * - /api/agent/status（= /global/session/status）→ 正在跑的会话；表里没有即空闲
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const apiMock = vi.hoisted(() => ({
  createSession: vi.fn(),
  sendMessage: vi.fn(),
  listSessions: vi.fn(),
  getSession: vi.fn(),
  listQuestions: vi.fn(),
  listPermissions: vi.fn(),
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
}))

vi.mock('../web/src/agent/api.js', () => apiMock)
vi.mock('../web/src/agent/events.js', () => ({
  subscribeAgentEvents: vi.fn(() => ({ close: () => {} })),
}))

import { useAgentStore } from '../web/src/agent/store.js'

const SCOPE = 'proj1'

beforeEach(() => {
  vi.clearAllMocks()
  useAgentStore.getState().reset()
  useAgentStore.setState({ scopeID: SCOPE })
  apiMock.listRecent.mockResolvedValue([])
  apiMock.listSessionStatus.mockResolvedValue({})
  apiMock.listSessions.mockResolvedValue([])
  apiMock.getSession.mockResolvedValue({})
  apiMock.clearCompletionNotice.mockResolvedValue({})
})

describe('状态表：正在跑的会话', () => {
  it('把状态表存进 store，键是会话 id', async () => {
    apiMock.listSessionStatus.mockResolvedValue({
      ses_a: { type: 'busy', activity: { phase: 'running_tools', tool: { id: 'bash', count: 2 } } },
      ses_b: { type: 'paused', reason: 'aborted', since: 1791431500736 },
    })

    await useAgentStore.getState().loadStatus()

    const status = useAgentStore.getState().sessionStatus
    expect(status.ses_a.type).toBe('busy')
    expect(status.ses_b.type).toBe('paused')
  })

  it('表里没有的会话就是空闲——不需要额外的 idle 条目', async () => {
    apiMock.listSessionStatus.mockResolvedValue({ ses_a: { type: 'busy' } })
    await useAgentStore.getState().loadStatus()

    const status = useAgentStore.getState().sessionStatus
    expect(status.ses_idle_other).toBeUndefined()
  })

  it('轮询失败不清空已有状态（宁可显示旧状态，也不要闪成空闲）', async () => {
    useAgentStore.setState({ sessionStatus: { ses_a: { type: 'busy' } } })
    apiMock.listSessionStatus.mockRejectedValue(new Error('offline'))

    await useAgentStore.getState().loadStatus()

    expect(useAgentStore.getState().sessionStatus.ses_a.type).toBe('busy')
  })

  it('有会话从状态表消失（=跑完了）时顺带刷一次 recent 拿角标', async () => {
    useAgentStore.setState({ sessionStatus: { ses_a: { type: 'busy' } } })
    apiMock.listSessionStatus.mockResolvedValue({})
    apiMock.listRecent.mockResolvedValue({ items: [], unreadCompletionCount: 1 })

    await useAgentStore.getState().loadStatus()

    expect(apiMock.listRecent).toHaveBeenCalled()
  })

  it('状态表没变化时不重复刷 recent（每 3 秒都刷是白花的流量）', async () => {
    useAgentStore.setState({ sessionStatus: { ses_a: { type: 'busy' } } })
    apiMock.listSessionStatus.mockResolvedValue({ ses_a: { type: 'busy' } })

    await useAgentStore.getState().loadStatus()

    expect(apiMock.listRecent).not.toHaveBeenCalled()
  })

  it('reset 清掉状态表，避免带到下一次进入', async () => {
    useAgentStore.setState({ sessionStatus: { ses_a: { type: 'busy' } } })
    useAgentStore.getState().reset()
    expect(useAgentStore.getState().sessionStatus).toEqual({})
  })
})

describe('打开一个"已经在跑"的会话', () => {
  /**
   * 真机暴露：会话里 sleep 150 还在跑，但输入框只显示"发送"、没有"停止"。
   *
   * 原因是 session.status 只由 SSE 的 session.status 事件驱动，而那条事件
   * 在会话开跑那一刻就发完了。打开一个已经在跑的会话，永远等不到它，
   * 状态就一直停在 idle——停止按钮因此不出现。
   *
   * 状态表（/global/session/status）是另一条权威来源，打开时就要用它兜底。
   */
  it('打开时用状态表兜底：已在跑的会话立刻是 busy', async () => {
    useAgentStore.setState({ sessionStatus: { ses_a: { type: 'busy' } } })

    await useAgentStore.getState().openSession('ses_a', SCOPE)

    expect(useAgentStore.getState().session?.status).toBe('busy')
  })

  it('打开时状态表里是暂停也照样兜底', async () => {
    useAgentStore.setState({ sessionStatus: { ses_a: { type: 'paused' } } })

    await useAgentStore.getState().openSession('ses_a', SCOPE)

    expect(useAgentStore.getState().session?.status).toBe('paused')
  })

  it('状态表里没有这条会话时保持 idle（不凭空造出忙态）', async () => {
    useAgentStore.setState({ sessionStatus: {} })

    await useAgentStore.getState().openSession('ses_a', SCOPE)

    expect(useAgentStore.getState().session?.status).toBe('idle')
  })

  it('轮询拿到状态后同步到当前会话（SSE 那条事件早已错过）', async () => {
    await useAgentStore.getState().openSession('ses_a', SCOPE)
    expect(useAgentStore.getState().session?.status).toBe('idle')

    apiMock.listSessionStatus.mockResolvedValue({ ses_a: { type: 'busy' } })
    await useAgentStore.getState().loadStatus()

    expect(useAgentStore.getState().session?.status).toBe('busy')
  })

  it('轮询发现该会话已不在状态表里，不强行改成 idle（交给 SSE，避免刚开跑就被误判结束）', async () => {
    await useAgentStore.getState().openSession('ses_a', SCOPE)
    useAgentStore.setState({
      session: { ...useAgentStore.getState().session!, status: 'busy' },
    })

    apiMock.listSessionStatus.mockResolvedValue({})
    await useAgentStore.getState().loadStatus()

    expect(useAgentStore.getState().session?.status).toBe('busy')
  })
})

describe('打开会话时清未读角标', () => {
  it('有未读的会话被点开就 ack，并把本地最近列表的角标归零', async () => {
    const recent = [
      { id: 'ses_a', title: '跑完的', completionNotice: { unread: true, unreadCount: 2 } },
      { id: 'ses_b', title: '没跑的' },
    ]
    useAgentStore.setState({ recent })

    await useAgentStore.getState().openSession('ses_a', SCOPE)

    expect(apiMock.clearCompletionNotice).toHaveBeenCalledWith('ses_a', SCOPE)
    const after = useAgentStore.getState().recent
    expect(after.find((item) => item.id === 'ses_a')?.completionNotice?.unreadCount).toBe(0)
    expect(after.find((item) => item.id === 'ses_b')?.completionNotice).toBeUndefined()
  })

  it('没有未读的会话不产生多余的 PATCH 请求', async () => {
    useAgentStore.setState({
      recent: [{ id: 'ses_b', title: '没跑的', completionNotice: { unread: false, unreadCount: 0 } }],
    })

    await useAgentStore.getState().openSession('ses_b', SCOPE)

    expect(apiMock.clearCompletionNotice).not.toHaveBeenCalled()
  })

  it('ack 失败不影响会话打开（清角标只是附带动作）', async () => {
    useAgentStore.setState({
      recent: [{ id: 'ses_a', completionNotice: { unread: true, unreadCount: 1 } }],
    })
    apiMock.clearCompletionNotice.mockRejectedValue(new Error('boom'))

    await expect(useAgentStore.getState().openSession('ses_a', SCOPE)).resolves.toBeUndefined()
    expect(useAgentStore.getState().sessionID).toBe('ses_a')
  })
})
