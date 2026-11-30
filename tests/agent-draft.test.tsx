// @vitest-environment jsdom
/**
 * 草稿会话：点「新建」不应该立刻在 Synergy 上落一条空会话。
 *
 * 期望口径（用户 2026-11-29）：一条消息都没发，这个 session 就还没真的被创建出来。
 * 所以「新建」只进入本地草稿态，真正 createSession 推迟到第一条消息发送时。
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
  abortSession: vi.fn(),
  readWorkspaceFile: vi.fn(),
}))

vi.mock('../web/src/agent/api.js', () => apiMock)
// 订阅只在真正建好会话后才发生；草稿期不该开 SSE
vi.mock('../web/src/agent/events.js', () => ({
  subscribeAgentEvents: vi.fn(() => ({ close: () => {} })),
}))

import { useAgentStore } from '../web/src/agent/store.js'

const SCOPE = 'proj1'

beforeEach(() => {
  vi.clearAllMocks()
  useAgentStore.getState().reset()
  useAgentStore.setState({ scopeID: SCOPE })
  apiMock.createSession.mockResolvedValue({ id: 'ses_new' })
  apiMock.sendMessage.mockResolvedValue({ status: 'started' })
  apiMock.listSessions.mockResolvedValue([])
  apiMock.getSession.mockResolvedValue({})
  apiMock.listQuestions.mockResolvedValue([])
  apiMock.listPermissions.mockResolvedValue([])
  apiMock.listAgents.mockResolvedValue([])
  apiMock.listProfiles.mockResolvedValue([])
  apiMock.listModels.mockResolvedValue([])
  // listRecent 现在返回 {items, unreadCompletionCount}：recent 列表要带完成角标
  apiMock.listRecent.mockResolvedValue({ items: [], unreadCompletionCount: 0 })
  apiMock.setSessionModel.mockResolvedValue({})
  apiMock.setSessionProfile.mockResolvedValue({})
})

describe('新建会话只进草稿，不落会话', () => {
  it('点新建不发任何创建请求', async () => {
    useAgentStore.getState().newSession(SCOPE)
    await Promise.resolve()
    expect(apiMock.createSession).not.toHaveBeenCalled()
    const state = useAgentStore.getState()
    expect(state.draft).toBe(true)
    expect(state.sessionID).toBe('')
  })

  it('草稿里发第一条消息才真正建会话，并把这条消息发进去', async () => {
    useAgentStore.getState().newSession(SCOPE)
    const ok = await useAgentStore.getState().send('你好')

    expect(ok).toBe(true)
    expect(apiMock.createSession).toHaveBeenCalledTimes(1)
    // 发消息的载荷是 parts 数组（附件也要走同一条路），不再是裸文本
    expect(apiMock.sendMessage).toHaveBeenCalledWith(
      'ses_new',
      SCOPE,
      [{ type: 'text', text: '你好' }],
      undefined,
    )

    const state = useAgentStore.getState()
    expect(state.sessionID).toBe('ses_new')
    expect(state.draft).toBe(false)
  })

  it('建会话失败时报错，且不把消息发到不存在的会话', async () => {
    apiMock.createSession.mockRejectedValue(new Error('主机离线'))
    useAgentStore.getState().newSession(SCOPE)

    const ok = await useAgentStore.getState().send('你好')

    expect(ok).toBe(false)
    expect(apiMock.sendMessage).not.toHaveBeenCalled()
    expect(useAgentStore.getState().error).toContain('主机离线')
  })

  it('既没有会话也不在草稿态时，发送直接失败，不凭空造会话', async () => {
    const ok = await useAgentStore.getState().send('你好')
    expect(ok).toBe(false)
    expect(apiMock.createSession).not.toHaveBeenCalled()
  })

  it('草稿里的档位只记在本地：会话都还没有，不该发 PATCH', async () => {
    useAgentStore.getState().newSession(SCOPE)
    const ok = await useAgentStore.getState().setProfile('guarded')

    expect(ok).toBe(true)
    expect(apiMock.setSessionProfile).not.toHaveBeenCalled()
    expect(useAgentStore.getState().currentProfile).toBe('guarded')
  })

  it('草稿里选的档位会随第一条消息带到建会话请求里', async () => {
    useAgentStore.getState().newSession(SCOPE)
    await useAgentStore.getState().setProfile('guarded')
    await useAgentStore.getState().send('你好')

    expect(apiMock.createSession).toHaveBeenCalledWith(SCOPE, undefined, 'guarded')
  })

  it('草稿里选的模型在建好会话后补落一次（模型是会话级设置）', async () => {
    useAgentStore.getState().newSession(SCOPE)
    await useAgentStore.getState().setModel({ providerID: 'sii', modelID: 'Kimi-K3' })
    expect(apiMock.setSessionModel).not.toHaveBeenCalled()

    await useAgentStore.getState().send('你好')
    expect(apiMock.setSessionModel).toHaveBeenCalledWith('ses_new', SCOPE, {
      providerID: 'sii',
      modelID: 'Kimi-K3',
    })
  })
})

describe('草稿的清理', () => {
  it('关会话连草稿一起清：否则切到别的项目后仍停在"可发首条"的状态', async () => {
    useAgentStore.getState().newSession(SCOPE)
    expect(useAgentStore.getState().draft).toBe(true)

    useAgentStore.getState().closeSession()
    const state = useAgentStore.getState()
    expect(state.draft).toBe(false)
    expect(state.sessionID).toBe('')
    expect(state.session).toBeNull()
  })

  it('打开一个已有会话时退出草稿态', async () => {
    useAgentStore.getState().newSession(SCOPE)
    await useAgentStore.getState().openSession('ses_old', SCOPE)
    const state = useAgentStore.getState()
    expect(state.draft).toBe(false)
    expect(state.sessionID).toBe('ses_old')
  })
})

describe('agent 清单的加载时机', () => {
  it('从「最近」直接进会话（未点过项目）时也要拉 agent 清单', async () => {
    // 现场：scopeID 恒为空（导航记忆只写不读），initAgent 因此从不拉清单，
    // 选择器被禁用 → 用户报"Agent 没法选择"。
    apiMock.listAgents.mockResolvedValue([
      { name: 'pico', description: '' },
      { name: 'atlas', description: '' },
    ])
    useAgentStore.setState({ scopeID: '' })

    await useAgentStore.getState().loadAgents('')

    expect(apiMock.listAgents).toHaveBeenCalledWith('')
    expect(useAgentStore.getState().agents.map((a) => a.name)).toEqual(['pico', 'atlas'])
  })

  it('打开已有会话时补拉 agent 清单（不依赖先前是否点过项目）', async () => {
    apiMock.listAgents.mockResolvedValue([{ name: 'pico', description: '' }])
    useAgentStore.setState({ scopeID: '', agents: [] })

    await useAgentStore.getState().openSession('ses_x', SCOPE)

    expect(apiMock.listAgents).toHaveBeenCalled()
    expect(useAgentStore.getState().agents).toHaveLength(1)
  })
})
