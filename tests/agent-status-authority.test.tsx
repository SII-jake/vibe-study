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

/**
 * 会话从状态表消失 = 这一轮跑完了（用户 2026-12-02 真机）。
 *
 * 现象：会话早就结束，顶栏一直写着 Running、输入框一直挂着停止按钮；
 * 过一会儿重进会话又好了，所以看着像"偶发"。
 *
 * 根因：状态表只收录非空闲会话，"从表里消失"本来就是结束信号，但旧实现只拿它
 * 去刷未读角标，从不用它修正当前会话的状态。手机切后台或连接断过时 SSE 的
 * idle 事件送不到，这个会话就再没有别的东西能让它退出 busy——直到用户重进会话，
 * openSession 按表重建状态，才"自己好了"。偶发正是因为取决于那一次 idle 有没有送到。
 *
 * 表相对开跑有一小段写入延迟，刚发出消息那一下确实查不到，所以连续两次空手才
 * 判定结束：一次空手只记数，避免停止按钮在开跑瞬间闪没。
 */
describe('会话从状态表消失即视为结束', () => {
  it('上一轮还在表里、这一轮消失，连续两次空手后退出 busy', async () => {
    useAgentStore.setState({ sessionStatus: { [SESSION]: { type: 'busy' } } })
    await useAgentStore.getState().openSession(SESSION, SCOPE)
    expect(useAgentStore.getState().session?.status, '打开时按表兜底为在跑').toBe('busy')

    // SSE 的 idle 丢掉了（切后台/断线），表里也不再收录这条会话
    apiMock.listSessionStatus.mockResolvedValue({})
    await useAgentStore.getState().loadStatus()
    expect(useAgentStore.getState().session?.status, '一次空手还在宽限期内').toBe('busy')

    await useAgentStore.getState().loadStatus()
    expect(
      useAgentStore.getState().session?.status,
      '连续两次空手必须退出在跑，否则停止按钮永久残留',
    ).toBe('idle')
  })

  it('本地状态来自 SSE、从未进过表，连续两次空手同样退出 busy', async () => {
    await useAgentStore.getState().openSession(SESSION, SCOPE)
    captured.options?.onEvent?.({
      type: 'session.status',
      properties: { sessionID: SESSION, status: { type: 'busy' } },
    })
    expect(useAgentStore.getState().session?.status).toBe('busy')

    apiMock.listSessionStatus.mockResolvedValue({})
    await useAgentStore.getState().loadStatus()
    await useAgentStore.getState().loadStatus()

    expect(
      useAgentStore.getState().session?.status,
      'SSE 权威挡的是"表里的旧值"，挡不住"表里已经没了"这个结束信号',
    ).toBe('idle')
  })

  it('刚发出消息只空手一次，停止按钮不能闪没', async () => {
    await useAgentStore.getState().openSession(SESSION, SCOPE)
    captured.options?.onEvent?.({
      type: 'session.status',
      properties: { sessionID: SESSION, status: { type: 'busy' } },
    })

    // 表还没写进去，这一轮空手
    apiMock.listSessionStatus.mockResolvedValue({})
    await useAgentStore.getState().loadStatus()
    expect(useAgentStore.getState().session?.status, '刚开跑就判结束会让停止按钮闪没').toBe('busy')

    // 下一轮表里有了，计数要清掉
    apiMock.listSessionStatus.mockResolvedValue({ [SESSION]: { type: 'busy' } })
    await useAgentStore.getState().loadStatus()
    expect(useAgentStore.getState().session?.status).toBe('busy')
  })

  it('空手计数不跨会话串', async () => {
    useAgentStore.setState({ sessionStatus: { [SESSION]: { type: 'busy' } } })
    await useAgentStore.getState().openSession(SESSION, SCOPE)

    // 旧会话先空手一次
    apiMock.listSessionStatus.mockResolvedValue({})
    await useAgentStore.getState().loadStatus()

    // 换到另一个正在跑的会话：它自己也只空手一次，不能被旧会话的计数带成 idle
    useAgentStore.setState({ sessionStatus: { ses_b: { type: 'busy' } } })
    await useAgentStore.getState().openSession('ses_b', SCOPE)
    expect(useAgentStore.getState().session?.status, '打开时按表兜底为在跑').toBe('busy')

    apiMock.listSessionStatus.mockResolvedValue({})
    await useAgentStore.getState().loadStatus()

    expect(useAgentStore.getState().session?.status, '新会话只空手一次，仍在宽限期').toBe('busy')
  })
})
