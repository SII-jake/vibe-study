/**
 * 实验区的状态容器。
 *
 * 与聊天视图的 store 完全独立：那边是本地权威 + /api/nodes 同步盘，这边 Synergy
 * 是唯一权威，本地只保存"当前打开的是哪个会话"这一个导航记忆。
 */
import { create } from 'zustand'

import * as api from './api.js'
import { subscribeAgentEvents, type AgentEventSource } from './events.js'
import { applyAgentEvent, createAgentSessionState, type AgentSessionState } from './parts.js'
import type { AgentModelOption, AgentOption, ControlProfileOption } from './api.js'
import { resolveAgentChoice } from './parts.js'
import { buildMessageParts, type DraftAttachment } from './attachments.js'
import type { AgentProject, AgentSessionSummary } from './types.js'

/** 导航记忆：只记 id，不存消息。 */
const LAST_SCOPE_KEY = 'agent:last-scope'
const LAST_SESSION_KEY = 'agent:last-session'

const writeLocal = (key: string, value: string) => {
  try {
    if (value === '') window.localStorage.removeItem(key)
    else window.localStorage.setItem(key, value)
  } catch {
    // 隐私模式下写入会抛，导航记忆失败不影响使用
  }
}

export type AgentState = {
  /** 项目列表（/scope） */
  projects: AgentProject[]
  projectsLoading: boolean
  projectsError: string | null

  /** 跨项目最近会话 */
  recent: AgentSessionSummary[]
  recentLoading: boolean

  /** 当前选中项目下的会话 */
  sessions: AgentSessionSummary[]
  sessionsLoading: boolean

  /** 当前项目与当前会话 */
  scopeID: string
  sessionID: string
  /**
   * 草稿态：点了「新建」但还没发第一条消息。
   *
   * 此时上游没有这个会话——一条消息都没发就在 Synergy 里落一条空会话，
   * 会让「最近」列表被空壳塞满。真正 createSession 推迟到首次发送。
   */
  draft: boolean

  /** 当前会话的可渲染状态 */
  session: AgentSessionState | null

  /** 可选模型（只含已连接的 provider） */
  models: AgentModelOption[]
  modelsLoading: boolean
  /** 当前会话生效的模型，来自会话列表的 modelSelection.selected.model */
  currentModel: { providerID: string; modelID: string } | null
  /** 当前会话的工作区：正文里的相对文件链接要靠它才能读到内容 */
  workspace: { id: string; generation: number } | null

  /** 可选 agent（上游 54 个里只有 3 个是给人选的） */
  agents: AgentOption[]
  agentsLoading: boolean
  /** 下一条消息用哪个 agent；空表示用上游默认 */
  currentAgent: string
  /** 权限档位清单与当前会话的档位 */
  profiles: ControlProfileOption[]
  currentProfile: string

  /** 会话级错误提示（发消息失败、事件流断开等） */
  error: string | null
  /** 连接状态：离线时顶部给出提示，但不阻塞浏览已有内容 */
  connectivity: 'unknown' | 'live' | 'offline'

  loadProjects: () => Promise<void>
  loadModels: (scopeID: string, query?: string) => Promise<void>
  setModel: (model: { providerID: string; modelID: string }) => Promise<boolean>
  loadAgents: (scopeID: string) => Promise<void>
  setAgent: (name: string) => void
  loadProfiles: () => Promise<void>
  setProfile: (profileID: string) => Promise<boolean>
  loadRecent: () => Promise<void>
  openScope: (scopeID: string) => Promise<void>
  openSession: (sessionID: string, scopeID: string) => Promise<void>
  newSession: (scopeID: string) => Promise<string | null>
  /** 上传附件：成功后进草稿列表，随下一条消息发出 */
  uploadFiles: (files: File[]) => Promise<void>
  /** 已选待发送的附件 */
  attachments: DraftAttachment[]
  attachmentsUploading: boolean
  removeAttachment: (index: number) => void
  /** 上传失败时按描述重试 */
  closeSession: () => void
  send: (text: string, attachments?: DraftAttachment[]) => Promise<boolean>
  stop: () => Promise<void>
  reset: () => void
}

let source: AgentEventSource | null = null
let generation = 0

const closeSource = () => {
  source?.close()
  source = null
}

export const useAgentStore = create<AgentState>((set, get) => ({
  projects: [],
  projectsLoading: false,
  projectsError: null,
  recent: [],
  recentLoading: false,
  sessions: [],
  sessionsLoading: false,
  scopeID: '',
  sessionID: '',
  draft: false,
  session: null,
  models: [],
  modelsLoading: false,
  currentModel: null,
  workspace: null,
  agents: [],
  agentsLoading: false,
  currentAgent: '',
  attachments: [],
  attachmentsUploading: false,
  profiles: [],
  currentProfile: '',
  error: null,
  connectivity: 'unknown',

  loadProjects: async () => {
    set({ projectsLoading: true, projectsError: null })
    try {
      const projects = await api.listProjects()
      set({ projects, projectsLoading: false })
    } catch (cause) {
      set({
        projectsLoading: false,
        projectsError: cause instanceof Error ? cause.message : String(cause),
      })
    }
  },

  loadRecent: async () => {
    set({ recentLoading: true })
    try {
      const recent = await api.listRecent(10)
      set({ recent, recentLoading: false })
    } catch {
      set({ recentLoading: false })
    }
  },

  loadModels: async (scopeID, query = '') => {
    set({ modelsLoading: true })
    try {
      const models = await api.listModels(scopeID, query)
      set({ models, modelsLoading: false })
    } catch (cause) {
      set({
        modelsLoading: false,
        error: cause instanceof Error ? cause.message : String(cause),
      })
    }
  },

  setModel: async (model) => {
    const { sessionID, scopeID, draft } = get()
    // 同上：草稿期没有会话可改，先记本地，首条消息建好会话后再补落
    if (draft) {
      set({ currentModel: model })
      return true
    }
    if (sessionID === '') return false
    try {
      await api.setSessionModel(sessionID, scopeID, model)
      set({ currentModel: model })
      // 会话列表里的 modelSelection 也变了，顺手刷新免得切回来显示旧值
      void get().openScope(scopeID)
      return true
    } catch (cause) {
      set({ error: cause instanceof Error ? cause.message : String(cause) })
      return false
    }
  },

  loadAgents: async (scopeID) => {
    // scopeID 可以为空：上游 /agent 不带作用域也返回清单（实测 54 个）。
    // 之前只在 openScope 里调用，而首次进入时 scopeID 恒为空（导航记忆只写不读），
    // 于是从「最近」直接进会话的人永远拿不到清单，选择器一直是禁用的。
    set({ agentsLoading: true })
    try {
      const agents = await api.listAgents(scopeID)
      // 不回落清单首项：拿 pico 顶替会让历史会话（跑的是 atlas）显示成 pico，
      // 下一条消息随之悄悄换人。没选过就留空，由 resolveAgentChoice 跟历史、
      // 或最终交给上游自己的默认。
      const current = get().currentAgent
      const keep = current !== '' && agents.some((item) => item.name === current)
      set({ agents, agentsLoading: false, currentAgent: keep ? current : '' })
    } catch (cause) {
      set({
        agentsLoading: false,
        error: cause instanceof Error ? cause.message : String(cause),
      })
    }
  },

  setAgent: (name) => set({ currentAgent: name }),

  loadProfiles: async () => {
    try {
      const profiles = await api.listProfiles()
      set({ profiles })
    } catch {
      // 档位清单拉不到不阻塞对话：输入框退化为只显示当前档位
    }
  },

  setProfile: async (profileID) => {
    const { sessionID, scopeID, draft } = get()
    // 草稿期会话还不存在，没有可 PATCH 的对象；只记下来，等建会话时带上
    if (draft) {
      set({ currentProfile: profileID })
      return true
    }
    if (sessionID === '') return false
    try {
      await api.setSessionProfile(sessionID, scopeID, profileID)
      set({ currentProfile: profileID })
      return true
    } catch (cause) {
      set({ error: cause instanceof Error ? cause.message : String(cause) })
      return false
    }
  },

  openScope: async (scopeID) => {
    writeLocal(LAST_SCOPE_KEY, scopeID)
    set({ scopeID, sessionsLoading: true })
    // agent 清单按项目取（上游 /agent 认 scopeID），换项目要跟着刷新
    void get().loadAgents(scopeID)
    try {
      const sessions = await api.listSessions(scopeID)
      set({ sessions, sessionsLoading: false })
    } catch (cause) {
      set({
        sessionsLoading: false,
        error: cause instanceof Error ? cause.message : String(cause),
      })
    }
  },

  openSession: async (sessionID, scopeID) => {
    const current = ++generation
    closeSource()
    writeLocal(LAST_SCOPE_KEY, scopeID)
    writeLocal(LAST_SESSION_KEY, sessionID)

    // 先从列表带一个初值（列表可能没有 modelSelection），再从详情补准。
    // 两处都查：从「最近」进来时会话属于别的项目，不在当前项目的 sessions 里。
    const state = get()
    const summary =
      state.sessions.find((item) => item.id === sessionID) ??
      state.recent.find((item) => item.id === sessionID)
    const selected = summary?.modelSelection?.selected?.model
    set({
      sessionID,
      scopeID,
      draft: false,
      error: null,
      connectivity: 'unknown',
      session: createAgentSessionState(sessionID),
      currentModel:
        selected?.providerID && selected?.modelID
          ? { providerID: selected.providerID, modelID: selected.modelID }
          : null,
    })

    // 订阅在前、拉快照在后：订阅建立期间到达的事件先落地，快照再补齐历史，
    // 避免"先拉后订"之间产生的空窗丢事件。
    // 快照只在 onOpen 里拉一次——连上才拉才有意义，且不能与下面的 await 重复请求。
    source = subscribeAgentEvents({
      scopeID,
      onEvent: (event) => {
        if (current !== generation) return
        const state = get().session
        if (!state || state.sessionID !== sessionID) return
        const next = applyAgentEvent(state, event)
        if (next !== state) set({ session: next })
      },
      onOpen: () => {
        if (current !== generation) return
        set({ connectivity: 'live', error: null })
        void refreshSnapshot(sessionID, scopeID, current)
      },
      onError: (message) => {
        if (current !== generation) return
        set({ connectivity: 'offline', error: message })
      },
    })

    // agent 清单与会话无关（上游按项目过滤，但不影响"有哪些可选"），
    // 这里补一次：从「最近」直接进会话的人没点过项目，否则清单一直是空的。
    if (get().agents.length === 0) void get().loadAgents(scopeID)

    // 模型以会话详情为准：列表不带 modelSelection，只有详情返回它
    void api
      .getSession(sessionID, scopeID)
      .then((detail) => {
        if (current !== generation) return
        const model = detail?.modelSelection?.selected?.model
        if (typeof detail?.controlProfile === 'string' && detail.controlProfile !== '') {
          set({ currentProfile: detail.controlProfile })
        }
        const workspaceID = detail?.workspace?.id
        // 不能叫 generation：会遮蔽模块级的重连代号计数器
        const workspaceGeneration = detail?.workspace?.generation
        set({
          ...(model?.providerID && model?.modelID
            ? { currentModel: { providerID: model.providerID, modelID: model.modelID } }
            : {}),
          ...(typeof workspaceID === 'string' &&
          workspaceID !== '' &&
          typeof workspaceGeneration === 'number'
            ? { workspace: { id: workspaceID, generation: workspaceGeneration } }
            : {}),
        })
      })
      .catch(() => {
        // 详情拉不到不影响看历史，模型名保持列表里的初值
      })
  },

  uploadFiles: async (files) => {
    if (files.length === 0) return
    const { scopeID } = get()
    set({ attachmentsUploading: true })
    try {
      const uploaded = await Promise.all(
        files.map(async (file) => ({ asset: await api.uploadAsset(scopeID, file), filename: file.name })),
      )
      set({
        attachments: [...get().attachments, ...uploaded],
        attachmentsUploading: false,
      })
    } catch (cause) {
      set({
        attachmentsUploading: false,
        error: cause instanceof Error ? cause.message : String(cause),
      })
    }
  },

  removeAttachment: (index) =>
    set({ attachments: get().attachments.filter((_, i) => i !== index) }),

  closeSession: () => {
    // 关掉当前会话（含草稿）：草稿不能跟着跨项目，否则切换后仍停在"可发首条"的状态
    generation += 1
    closeSource()
    writeLocal(LAST_SESSION_KEY, '')
    set({ sessionID: '', draft: false, session: null, error: null })
  },

  newSession: (scopeID) => {
    // 只进草稿：不发创建请求，因此上游不会留下空会话。
    // generation 递增让在途的快照/详情回调作废——上一个会话的响应不能落进草稿。
    generation += 1
    closeSource()
    writeLocal(LAST_SCOPE_KEY, scopeID)
    writeLocal(LAST_SESSION_KEY, '')
    set({
      scopeID,
      sessionID: '',
      draft: true,
      error: null,
      connectivity: 'unknown',
      // 空状态让正文区正常渲染"空提示"，而不是冻住上一次的内容
      session: createAgentSessionState(''),
      // 待发附件属于上一条草稿，切走就清，别串到新会话
      attachments: [],
    })
    return Promise.resolve(null)
  },

  send: async (text, attachments = []) => {
    // 只有附件、没有文字也是合法的一条消息
    if (text.trim() === '' && attachments.length === 0) return false
    const before = get()
    if (before.sessionID === '' && !before.draft) return false

    let sessionID = before.sessionID
    if (before.draft) {
      // 第一条消息才真正落会话；草稿期选好的档位/模型一并带过去
      const draftModel = before.currentModel
      let created
      try {
        created = await api.createSession(
          before.scopeID,
          undefined,
          before.currentProfile || undefined,
        )
      } catch (cause) {
        set({ error: cause instanceof Error ? cause.message : String(cause) })
        return false
      }
      if (!created?.id) {
        set({ error: '创建会话失败' })
        return false
      }
      sessionID = created.id
      // openSession 会按上游详情重置档位/模型，所以在它之后再补草稿里的选择
      await get().openSession(sessionID, before.scopeID)
      set({ draft: false })
      if (draftModel) await get().setModel(draftModel)
      // 会话这时才真的存在，侧栏两份列表要跟着刷新，否则用户看不到刚建的这条
      void get().openScope(before.scopeID)
      void get().loadRecent()
    }

    const after = get()
    // 用户没选过就跟这个会话实际在跑的 agent，避免悄悄换人；都空就不传
    const agent = resolveAgentChoice(after.currentAgent, after.session?.lastAgent ?? '')
    const parts = buildMessageParts(text, attachments)
    if (parts.length === 0) return false
    try {
      await api.sendMessage(sessionID, after.scopeID, parts, agent || undefined)
      // 发出去了才清附件：失败时留着，用户不用重新选一遍文件
      set({ attachments: [] })
      return true
    } catch (cause) {
      set({ error: cause instanceof Error ? cause.message : String(cause) })
      return false
    }
  },

  stop: async () => {
    const { sessionID, scopeID, draft } = get()
    if (sessionID === '' || draft) return
    try {
      await api.abortSession(sessionID, scopeID)
    } catch (cause) {
      set({ error: cause instanceof Error ? cause.message : String(cause) })
    }
  },

  reset: () => {
    generation += 1
    closeSource()
    set({
      sessions: [],
      models: [],
      currentModel: null,
      workspace: null,
      agents: [],
      currentAgent: '',
      attachments: [],
      attachmentsUploading: false,
      profiles: [],
      currentProfile: '',
      scopeID: '',
      sessionID: '',
      draft: false,
      session: null,
      error: null,
      connectivity: 'unknown',
    })
  },
}))

/**
 * 重连兜底：合并"消息快照"与"待处理提问/权限清单"。
 *
 * 不依赖事件补发——上游 journal 只保留 5 分钟，切后台超过这个时长必得 reset。
 * 提问与权限有独立的列举端点，这才是它们的权威来源。
 */
async function refreshSnapshot(sessionID: string, scopeID: string, token: number) {
  const [messages, questions, permissions] = await Promise.allSettled([
    api.listMessages(sessionID, scopeID),
    api.listQuestions(scopeID),
    api.listPermissions(scopeID, sessionID),
  ])
  if (token !== generation) return

  const state = useAgentStore.getState().session
  if (!state || state.sessionID !== sessionID) return

  let next = state

  if (messages.status === 'fulfilled') {
    // 历史消息按 part 展开；顺序沿用服务端返回顺序，流式事件后续只做覆盖
    for (const message of messages.value) {
      // 角色只能从 message 本体拿（part 上没有 role），少了它用户消息会被画成回答
      if (message?.info) {
        next = applyAgentEvent(next, { type: 'message.updated', properties: { info: message.info } })
      }
      const parts = Array.isArray(message?.parts) ? message.parts : []
      for (const part of parts) {
        next = applyAgentEvent(next, { type: 'message.part.updated', properties: { part } })
      }
    }
  }

  if (questions.status === 'fulfilled') {
    const pending: Record<string, (typeof next.questions)[string]> = {}
    for (const request of questions.value) {
      if (request?.sessionID === sessionID && request.id) pending[request.id] = request
    }
    next = { ...next, questions: pending }
  }

  if (permissions.status === 'fulfilled') {
    const pending: Record<string, (typeof next.permissions)[string]> = {}
    for (const request of permissions.value) {
      if (request?.sessionID === sessionID && request.id) pending[request.id] = request
    }
    next = { ...next, permissions: pending }
  }

  if (next !== state) useAgentStore.setState({ session: next })
}

/** 进入实验区时调用：并行拉项目与最近列表。 */
export const initAgent = async () => {
  const state = useAgentStore.getState()
  // agent 与档位清单与项目列表并行拉：它们只在有 scopeID 时才有意义，
  // 而 scopeID 要么来自上次本地记录、要么等用户点项目，故先按当前值拉一次，
  // openScope 时再补。
  await Promise.all([
    state.loadProjects(),
    state.loadRecent(),
    state.loadProfiles(),
    // 不带作用域也拉：清单与具体项目无关，缺了它选择器就是灰的
    state.loadAgents(state.scopeID),
  ])
}
