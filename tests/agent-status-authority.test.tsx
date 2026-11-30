// @vitest-environment jsdom
/**
 * 状态表不得覆盖 SSE 已判定的状态（真机 2026-11-30）。
 *
 * 现象：会话跑完了，停止按钮还在。
 *
 * 根因：loadStatus 每 3 秒把 /global/session/status 同步进当前会话，而那张表
 * 相对 SSE 是滞后的——实测 SSE 已经报 idle 之后，表里仍写着 busy（上游要等
 * 运行期收尾才清）。旧实现无条件覆盖，于是刚结束的会话被改回 busy，
 * 此后没有新的 session.status 事件来纠正，停止按钮就永久残留。
 *
 * 期望：SSE 给过状态之后就以 SSE 为准，轮询只负责"打开时已经在跑"的兜底。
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

describe('SSE 优先于滞后的状态表', () => {
  it('SSE 已报 idle 后，滞后的状态表不能把它改回 busy', async () => {
    // 打开时表里说在跑 → 兜底 busy
    useAgentStore.setState({ sessionStatus: { [SESSION]: { type: 'busy' } } })
    await useAgentStore.getState().openSession(SESSION, SCOPE)
    expect(useAgentStore.getState().session?.status).toBe('busy')

    // SSE 报这一轮结束
    captured.options?.onEvent?.({
      type: 'session.status',
      properties: { sessionID: SESSION, status: { type: 'idle' } },
    })
    expect(useAgentStore.getState().session?.status).toBe('idle')

    // 状态表还滞后地写着 busy
    apiMock.listSessionStatus.mockResolvedValue({ [SESSION]: { type: 'busy' } })
    await useAgentStore.getState().loadStatus()

    expect(useAgentStore.getState().session?.status, '结束态被滞后的表覆盖').toBe('idle')
  })

  it('SSE 还没给过状态时，状态表仍然兜底（打开已在跑的会话）', async () => {
    await useAgentStore.getState().openSession(SESSION, SCOPE)
    expect(useAgentStore.getState().session?.status).toBe('idle')

    apiMock.listSessionStatus.mockResolvedValue({ [SESSION]: { type: 'busy' } })
    await useAgentStore.getState().loadStatus()

    expect(useAgentStore.getState().session?.status, '兜底失效会导致停止按钮不出现').toBe('busy')
  })

  it('SSE 报 busy 之后，表里的 paused 也不推翻它（同一轮内以事件为准）', async () => {
    await useAgentStore.getState().openSession(SESSION, SCOPE)
    captured.options?.onEvent?.({
      type: 'session.status',
      properties: { sessionID: SESSION, status: { type: 'busy' } },
    })
    apiMock.listSessionStatus.mockResolvedValue({ [SESSION]: { type: 'paused' } })

    await useAgentStore.getState().loadStatus()

    expect(useAgentStore.getState().session?.status).toBe('busy')
  })

  it('换一个会话后，事件权威标记不带到新会话', async () => {
    await useAgentStore.getState().openSession(SESSION, SCOPE)
    captured.options?.onEvent?.({
      type: 'session.status',
      properties: { sessionID: SESSION, status: { type: 'idle' } },
    })

    await useAgentStore.getState().openSession('ses_b', SCOPE)
    apiMock.listSessionStatus.mockResolvedValue({ ses_b: { type: 'busy' } })
    await useAgentStore.getState().loadStatus()

    expect(useAgentStore.getState().session?.status).toBe('busy')
  })
})
