// @vitest-environment jsdom
/**
 * 两个项目的会话列表串台（用户 2026-12-04）。
 *
 * 现象：同时在两个项目里跑会话，侧栏一个项目展开后看到的是另一个项目的会话。
 *
 * 成因是 openScope 没有竞态守卫：先打开 A（请求慢）、紧接着切到 B（请求快），
 * B 先写回 scopeID=B 与 B 的列表；A 后返回，又把 sessions 覆盖成 A 的数据，
 * 而 scopeID 已经是 B。侧栏展开 B 时用 sessions 兜底，就显示成 A 的会话。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const apiMock = vi.hoisted(() => ({
  listSessions: vi.fn(),
  listProjects: vi.fn(),
  listRecent: vi.fn(),
  listSessionStatus: vi.fn(),
  listAgents: vi.fn(),
  listProfiles: vi.fn(),
  listCommands: vi.fn(),
  listModels: vi.fn(),
}))

vi.mock('../web/src/agent/api.js', () => apiMock)
vi.mock('../web/src/agent/events.js', () => ({
  subscribeAgentEvents: vi.fn(() => ({ close: () => {} })),
}))

const { useAgentStore } = await import('../web/src/agent/store.js')

const A = 'scope-a'
const B = 'scope-b'

const rowOf = (id: string, scope: string) => ({
  id,
  title: `${scope} 的会话 ${id}`,
  scope: { id: scope },
  time: { created: 0, updated: 0 },
})

beforeEach(() => {
  vi.clearAllMocks()
  apiMock.listAgents.mockResolvedValue([])
  apiMock.listProfiles.mockResolvedValue([])
  apiMock.listCommands.mockResolvedValue([])
  apiMock.listProjects.mockResolvedValue([
    { id: A, name: '项目 A' },
    { id: B, name: '项目 B' },
  ])
  apiMock.listRecent.mockResolvedValue({ items: [], unreadCompletionCount: 0 })
  apiMock.listSessionStatus.mockResolvedValue({})
  useAgentStore.getState().reset()
})

describe('切换项目时的会话列表归属', () => {
  it('慢请求后返回，不能把新项目的列表顶掉', async () => {
    const aRows = [rowOf('ses_a1', A)]
    const bRows = [rowOf('ses_b1', B)]

    // A 慢、B 快：模拟用户先切到 A、立刻又切到 B
    let releaseA: (rows: unknown) => void = () => {}
    apiMock.listSessions.mockImplementation((scopeID: string) => {
      if (scopeID === A) {
        return new Promise((resolve) => {
          releaseA = resolve
        })
      }
      return Promise.resolve(bRows)
    })

    const first = useAgentStore.getState().openScope(A)
    const second = useAgentStore.getState().openScope(B)
    await second
    // 此时再放行 A，模拟迟到的响应
    releaseA(aRows)
    await first

    const state = useAgentStore.getState()
    expect(state.scopeID, '当前项目仍是 B').toBe(B)
    expect(state.sessions, '当前列表必须是 B 的，不能被 A 的迟到响应覆盖').toEqual(bRows)
    expect(state.sessionsByScope[A], 'A 的结果要按它自己的 key 缓存，不能丢').toEqual(aRows)
    expect(state.sessionsByScope[B]).toEqual(bRows)
  })

  it('正常顺序切换时各自归位', async () => {
    apiMock.listSessions.mockImplementation(async (scopeID: string) =>
      scopeID === A ? [rowOf('ses_a1', A)] : [rowOf('ses_b1', B)],
    )

    await useAgentStore.getState().openScope(A)
    expect(useAgentStore.getState().sessions[0]?.id).toBe('ses_a1')

    await useAgentStore.getState().openScope(B)
    expect(useAgentStore.getState().sessions[0]?.id).toBe('ses_b1')
    expect(useAgentStore.getState().sessionsByScope[A]?.[0]?.id).toBe('ses_a1')
  })
})