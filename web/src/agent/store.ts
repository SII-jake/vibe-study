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

  /** 当前会话的可渲染状态 */
  session: AgentSessionState | null

  /** 会话级错误提示（发消息失败、事件流断开等） */
  error: string | null
  /** 连接状态：离线时顶部给出提示，但不阻塞浏览已有内容 */
  connectivity: 'unknown' | 'live' | 'offline'

  loadProjects: () => Promise<void>
  loadRecent: () => Promise<void>
  openScope: (scopeID: string) => Promise<void>
  openSession: (sessionID: string, scopeID: string) => Promise<void>
  newSession: (scopeID: string) => Promise<string | null>
  send: (text: string) => Promise<boolean>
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
  session: null,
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

  openScope: async (scopeID) => {
    writeLocal(LAST_SCOPE_KEY, scopeID)
    set({ scopeID, sessionsLoading: true })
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

    set({
      sessionID,
      scopeID,
      error: null,
      connectivity: 'unknown',
      session: createAgentSessionState(sessionID),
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
  },

  newSession: async (scopeID) => {
    try {
      const created = await api.createSession(scopeID)
      if (!created?.id) return null
      await get().openSession(created.id, scopeID)
      void get().loadRecent()
      return created.id
    } catch (cause) {
      set({ error: cause instanceof Error ? cause.message : String(cause) })
      return null
    }
  },

  send: async (text) => {
    const { sessionID, scopeID } = get()
    if (sessionID === '' || text.trim() === '') return false
    try {
      await api.sendMessage(sessionID, scopeID, text)
      return true
    } catch (cause) {
      set({ error: cause instanceof Error ? cause.message : String(cause) })
      return false
    }
  },

  stop: async () => {
    const { sessionID, scopeID } = get()
    if (sessionID === '') return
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
      scopeID: '',
      sessionID: '',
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
  await Promise.all([state.loadProjects(), state.loadRecent()])
}
