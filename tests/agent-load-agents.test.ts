/**
 * agent 清单加载不能吞掉用户已选的 agent（用户 2026-12-14）。
 *
 * 现象：手机端跑完 /compact 后有概率"已选的 agent 变回空"，得手动重选。
 *
 * 根因在 loadAgents：只要返回的不是「含该 agent 的数组」，就把 currentAgent 清空。
 * 上游对未知项目回的是对象（{"name":"ScopeNotFound"}），代理/网关异常也可能回
 * null——这些都不是"这个人不存在"，却把选择抹掉了。另外两次请求交错时，
 * 迟到的旧项目响应也会把清单和选择一起顶掉。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const apiMock = vi.hoisted(() => ({
  listAgents: vi.fn(),
  listConnections: vi.fn(async () => []),
  listCommands: vi.fn(async () => []),
  setActiveConn: vi.fn(),
}))

vi.mock('../web/src/agent/api.js', () => apiMock)
vi.mock('../web/src/agent/events.js', () => ({
  subscribeAgentEvents: vi.fn(() => ({ close: () => {} })),
}))

import { useAgentStore } from '../web/src/agent/store.js'

const agents = [{ name: 'atlas' }, { name: 'pico' }] as never

beforeEach(() => {
  vi.clearAllMocks()
  useAgentStore.getState().reset()
})

describe('loadAgents 不抹掉已选 agent', () => {
  it('上游回非数组（如 ScopeNotFound）时保留已选', async () => {
    useAgentStore.setState({ currentAgent: 'pico' })
    apiMock.listAgents.mockResolvedValueOnce({ name: 'ScopeNotFound' })

    await useAgentStore.getState().loadAgents('bogus')

    expect(useAgentStore.getState().currentAgent).toBe('pico')
  })

  it('回空数组时保留已选', async () => {
    useAgentStore.setState({ currentAgent: 'pico' })
    apiMock.listAgents.mockResolvedValueOnce([])

    await useAgentStore.getState().loadAgents('p1')

    expect(useAgentStore.getState().currentAgent).toBe('pico')
  })

  it('清单里确实没有这个人时才清空（agent 被删了）', async () => {
    useAgentStore.setState({ currentAgent: 'retired-agent' })
    apiMock.listAgents.mockResolvedValueOnce(agents)

    await useAgentStore.getState().loadAgents('p1')

    expect(useAgentStore.getState().currentAgent).toBe('')
    expect(useAgentStore.getState().agents).toHaveLength(2)
  })

  it('清单里有这个人时保持不变', async () => {
    useAgentStore.setState({ currentAgent: 'atlas' })
    apiMock.listAgents.mockResolvedValueOnce(agents)

    await useAgentStore.getState().loadAgents('p1')

    expect(useAgentStore.getState().currentAgent).toBe('atlas')
  })

  it('两次请求交错时，迟到的旧响应不能顶掉新清单', async () => {
    useAgentStore.setState({ currentAgent: 'pico' })
    let resolveOld: (value: unknown) => void = () => {}
    let resolveNew: (value: unknown) => void = () => {}
    apiMock.listAgents
      .mockImplementationOnce(() => new Promise((resolve) => (resolveOld = resolve)))
      .mockImplementationOnce(() => new Promise((resolve) => (resolveNew = resolve)))

    const first = useAgentStore.getState().loadAgents('p1')
    const second = useAgentStore.getState().loadAgents('p2')

    // 新的先回：只有 pico 一个
    resolveNew([{ name: 'pico' }])
    await second
    // 旧的后回：没有 pico，不许覆盖
    resolveOld(agents)
    await first

    expect(useAgentStore.getState().agents).toEqual([{ name: 'pico' }])
    expect(useAgentStore.getState().currentAgent).toBe('pico')
  })
})
