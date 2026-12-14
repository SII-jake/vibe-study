/**
 * 实验区的状态容器。
 *
 * 与聊天视图的 store 完全独立：那边是本地权威 + /api/nodes 同步盘，这边 Synergy
 * 是唯一权威，本地只保存"当前打开的是哪个会话"这一个导航记忆。
 */
import { create } from 'zustand'

import * as api from './api.js'
import { translate } from '../i18n/index.js'
import { pickSlashCommands } from './slash.js'
import { subscribeAgentEvents, type AgentEventSource } from './events.js'
import { applyAgentEvent, createAgentSessionState, type AgentSessionState } from './parts.js'
import type { AgentCommand, AgentModelOption, AgentOption, ControlProfileOption } from './api.js'
import { resolveAgentChoice } from './parts.js'
import { buildMessageParts, type DraftAttachment } from './attachments.js'
import { quoteTextOf, type AgentQuote } from './quote.js'
import type { AgentConnection, AgentProject, AgentSessionStatusMap, AgentSessionSummary } from './types.js'

/** 一个会话的草稿：还没发出去的文字与附件。 */
export type AgentDraft = {
  text: string
  attachments: DraftAttachment[]
  /** 引用其他消息（用户 2026-12-04）：发送时拼成引用块放在正文前 */
  quotes?: AgentQuote[]
  /** 引用是否发全文。默认只发首尾锚点，省 token 又能让模型定位 */
  quoteFull?: boolean
}

/**
 * 草稿归属的键。
 *
 * 已有会话用 sessionID；还没落地的「新建」草稿用 `draft:<scopeID>`——
 * 那时上游还没有 id，不能拿空串当键，否则所有新建会话共用一份草稿。
 */
export const draftKeyOf = (state: { sessionID: string; draft: boolean; scopeID: string }) =>
  state.sessionID !== '' ? state.sessionID : state.draft ? `draft:${state.scopeID}` : ''

/**
 * 导航记忆：只记 id，不存消息。
 *
 * 必须按连接分键：不同后端各有自己的 scopeID / sessionID，混用会拿 A 的 id
 * 去 B 查。默认连接沿用旧键，老用户的记忆不丢。
 */
const LAST_CONN_KEY = 'agent:last-conn'
const lastScopeKey = (conn: string) =>
  conn === 'default' ? 'agent:last-scope' : `agent:${conn}:last-scope`
const lastSessionKey = (conn: string) =>
  conn === 'default' ? 'agent:last-session' : `agent:${conn}:last-session`

const readLocal = (key: string) => {
  try {
    return window.localStorage.getItem(key) ?? ''
  } catch {
    return ''
  }
}

const writeLocal = (key: string, value: string) => {
  try {
    if (value === '') window.localStorage.removeItem(key)
    else window.localStorage.setItem(key, value)
  } catch {
    // 隐私模式下写入会抛，导航记忆失败不影响使用
  }
}

export type AgentState = {
  /** 当前连接（服务端 connections.json 里的一条） */
  connID: string
  connections: AgentConnection[]
  /** 项目列表（/scope） */
  projects: AgentProject[]
  projectsLoading: boolean
  projectsError: string | null

  /** 跨项目最近会话 */
  recent: AgentSessionSummary[]
  recentLoading: boolean
  /** 最近列表的未读完成总数（/global/recent 的 unreadCompletionCount） */
  recentUnread: number
  /**
   * 会话运行状态表：键存在即在跑/重试/暂停，缺失即空闲。
   *
   * 跨项目只能靠它——/event 是按 scope 的，别的项目跑完的事件到不了当前订阅。
   */
  sessionStatus: AgentSessionStatusMap

  /** 当前选中项目下的会话 */
  sessions: AgentSessionSummary[]
  sessionsLoading: boolean
  /**
   * 按项目缓存的会话列表，键是 scopeID。
   *
   * 侧栏要能一个个展开看项目下的会话，而"展开"不该改动当前选中项目——
   * 复用 openScope 会把 scopeID 一起换掉，正在写的草稿就跟着换了归属。
   * 所以另存一份缓存，展开只是读，不动当前上下文。
   */
  sessionsByScope: Record<string, AgentSessionSummary[]>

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
  /**
   * 当前会话的标题（会话详情里的那份）。
   *
   * 列表里的标题只在创建时拉过一次，上游起名（ensure-title）之后不会自己更新，
   * 顶栏就会出现永久停在占位串的情况；详情每次打开都会重拉，作为较新的一份来源。
   */
  sessionTitle: string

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

  /** 拉连接列表并探测在线状态 */
  loadConnections: () => Promise<void>
  /** 切后端：清会话、重拉项目与最近，再恢复该连接上次的项目 */
  switchConn: (id: string) => Promise<void>
  /** 回退到某条消息：把这条及之后从有效历史里摘掉，并把原文放回输入框 */
  revertTo: (messageID: string) => Promise<boolean>
  loadProjects: () => Promise<void>
  loadModels: (scopeID: string, query?: string) => Promise<void>
  setModel: (model: { providerID: string; modelID: string }) => Promise<boolean>
  loadAgents: (scopeID: string) => Promise<void>
  /** 可用的斜杠命令：内置命令 + 当前项目 .synergy/command，随项目变 */
  commands: AgentCommand[]
  loadCommands: (scopeID: string) => Promise<void>
  /** 执行一条命令；没有真实会话（草稿态）时不执行，返回 false */
  runCommand: (name: string, args: string) => Promise<boolean>
  setAgent: (name: string) => void
  loadProfiles: () => Promise<void>
  setProfile: (profileID: string) => Promise<boolean>
  loadRecent: () => Promise<void>
  /** 拉一次跨项目状态表；失败保留旧值，避免侧栏闪成"全空闲" */
  loadStatus: () => Promise<void>
  openScope: (scopeID: string) => Promise<void>
  /** 只拉某个项目的会话列表填进缓存，不动当前项目/会话（侧栏展开用） */
  loadProjectSessions: (scopeID: string) => Promise<void>
  openSession: (sessionID: string, scopeID: string) => Promise<void>
  newSession: (scopeID: string) => Promise<string | null>
  /**
   * 每个会话各自的草稿（文字 + 附件），键见 draftKeyOf。
   *
   * 原先文字是输入框组件里的 useState，切会话就跟着走。用户要求"每个会话
   * 准备不同的文字"，所以草稿归 store 管、按会话键存，切回来还在、互不串。
   */
  drafts: Record<string, AgentDraft>
  draftTextFor: (key: string) => string
  setDraftText: (text: string) => void
  /** 引用一条消息到当前草稿；同一条重复点不叠加 */
  addQuote: (quote: AgentQuote) => void
  removeQuote: (messageID: string) => void
  /** 切换「引用发全文」：默认 false（首尾锚点） */
  setQuoteFull: (full: boolean) => void
  /** 上传附件：成功后进当前会话的草稿，随下一条消息发出 */
  uploadFiles: (files: File[]) => Promise<void>
  attachmentsUploading: boolean
  removeAttachment: (index: number) => void
  /** 上传失败时按描述重试 */
  closeSession: () => void
  send: (text: string, attachments?: DraftAttachment[]) => Promise<boolean>
  stop: () => Promise<void>
  /** 把排队项插到当前回合的下一次模型请求之前 */
  guideInbox: (itemID: string) => Promise<boolean>
  /** 撤回一条还没送出的排队消息 */
  removeInbox: (itemID: string) => Promise<boolean>
  reset: () => void
}

let source: AgentEventSource | null = null
let generation = 0

/**
 * 项目切换序号。
 *
 * 切项目时请求是并发的：先打开 A、马上切到 B，B 先返回、A 后返回。
 * A 的迟到响应若照常写 sessions，就把 B 的列表顶成了 A 的会话，而 scopeID 已是 B，
 * 侧栏展开 B 时用 sessions 兜底 → 显示成 A 的列表（用户 2026-12-04：两个项目的
 * 会话混在一起）。所以「当前项目快照」只允许最新一次请求写。
 */
let scopeGeneration = 0

/**
 * agent 清单请求序号。
 *
 * 清单按项目取（上游 /agent 认 scopeID），切项目时可能两次请求同时在飞。
 * 迟到的旧项目响应若照常落库，会把清单和"已选 agent"一起换成旧项目的版本，
 * 表现就是"选好的 agent 忽然变回空"（用户 2026-12-14）。只让最新一次能写。
 */
let agentsGeneration = 0

/**
 * 哪些会话的状态已经由 SSE 的 session.status 事件定过。
 *
 * 状态表（/global/session/status）相对 SSE 是滞后的：实测 SSE 已报 idle 之后，
 * 表里仍写着 busy，上游要等运行期收尾才清。轮询无条件覆盖的话，刚跑完的会话会被
 * 改回 busy，而此后不会再有 session.status 事件来纠正——停止按钮就永久残留。
 *
 * 所以分工：SSE 给过的会话以 SSE 为准，轮询只负责"打开时已经在跑"的兜底。
 * 会话跑完离开状态表时顺手清掉标记，下一轮重新由兜底逻辑接管。
 */
const statusFromEvent = new Set<string>()

/**
 * 连续几轮在状态表里查不到某个会话。
 *
 * 状态表只收录非空闲会话，"从表里消失"本身就是这一轮跑完的信号（真机 2026-12-02：
 * 会话早结束，顶栏一直 Running、停止按钮一直挂着，重进会话才"自己好了"）。
 * 但表相对开跑有一小段写入延迟，第一次空手就判结束会让停止按钮在开跑瞬间闪没，
 * 所以连续两次空手才认。表里重新出现就清零。
 */
const missingFromTable = new Map<string, number>()

/** 连续空手到这个次数即认定这一轮结束 */
const MISSING_POLLS_TO_FINISH = 2

const closeSource = () => {
  source?.close()
  source = null
}

export const useAgentStore = create<AgentState>((set, get) => ({
  connID: readLocal(LAST_CONN_KEY) || 'default',
  connections: [],
  projects: [],
  projectsLoading: false,
  projectsError: null,
  recent: [],
  recentLoading: false,
  recentUnread: 0,
  sessionStatus: {},
  sessions: [],
  sessionsLoading: false,
  sessionsByScope: {},
  scopeID: '',
  sessionID: '',
  draft: false,
  session: null,
  models: [],
  modelsLoading: false,
  currentModel: null,
  workspace: null,
  sessionTitle: '',
  agents: [],
  agentsLoading: false,
  currentAgent: '',
  drafts: {},
  attachmentsUploading: false,
  profiles: [],
  currentProfile: '',
  commands: [],
  error: null,
  connectivity: 'unknown',

  loadConnections: async () => {
    try {
      const connections = await api.listConnections()
      set({ connections })
      // 服务端删掉了当前连接：退回第一条，别让界面停在一个不存在的后端上
      const current = get().connID
      if (connections.length > 0 && !connections.some((item) => item.id === current)) {
        await get().switchConn(connections[0].id)
      }
    } catch (cause) {
      set({ error: cause instanceof Error ? cause.message : String(cause) })
    }
  },

  switchConn: async (id) => {
    if (id === get().connID) return
    // 切后端等于换了一整套 scope/session 空间：在途响应全部作废
    generation += 1
    closeSource()
    api.setActiveConn(id)
    writeLocal(LAST_CONN_KEY, id)
    set({
      connID: id,
      sessionID: '',
      session: null,
      sessionTitle: '',
      scopeID: '',
      draft: false,
      error: null,
      recent: [],
      recentUnread: 0,
      sessions: [],
      sessionsByScope: {},
      sessionStatus: {},
      projects: [],
    })
    await Promise.all([get().loadProjects(), get().loadRecent()])
    // 恢复这个后端上次打开的项目；没有就停在空态让用户自己选
    const scope = readLocal(lastScopeKey(id))
    if (scope !== '') await get().openScope(scope)
  },

  revertTo: async (messageID) => {
    const before = get()
    const { sessionID, scopeID } = before
    if (sessionID === '' || before.draft) return false
    const session = before.session
    if (!session) return false
    // 上游 rollback 要求空闲：运行中的回合没法回退
    if (session.status === 'busy' || session.status === 'retry') {
      set({ error: '会话正在运行，先停止再回退' })
      return false
    }
    const text = quoteTextOf(
      Object.values(session.parts).filter((part) => part.messageID === messageID),
    )
    try {
      await api.rollbackSession(sessionID, scopeID, { cutMessageID: messageID })
    } catch (cause) {
      set({ error: cause instanceof Error ? cause.message : String(cause) })
      return false
    }
    // 重新拉有效历史（被回退的消息上游会过滤掉），再把原文放回输入框
    await get().openSession(sessionID, scopeID)
    if (text !== '') get().setDraftText(text)
    return true
  },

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
      const { items, unreadCompletionCount } = await api.listRecent(10)
      set({ recent: items, recentUnread: unreadCompletionCount, recentLoading: false })
    } catch {
      set({ recentLoading: false })
    }
  },

  loadStatus: async () => {
    const before = get().sessionStatus
    try {
      const sessionStatus = await api.listSessionStatus()
      set({ sessionStatus })
      /**
       * 把状态表同步进当前会话。
       *
       * `session.status` 平时只由 SSE 的 session.status 事件驱动，而那条事件在会话
       * 开跑那一刻就发完了。打开一个已经在跑的会话永远等不到它，停止按钮因此不出现
       * （真机复现：会话里 sleep 150 在跑，输入框却只有"发送"）。
       *
       * 只在表里**有**这条会话时才覆盖：表里没有可能是刚开跑还没写进去，
       * 这时强行改成 idle 会误判成结束，反而把停止按钮弄没。结束交给 SSE。
       *
       * 表相对 SSE 是滞后的（真机实测：SSE 已报 idle 后表里还写着 busy），
       * 所以 SSE 给过状态的会话不再听表的——否则刚跑完的会话被改回 busy，
       * 停止按钮就永久残留。
       *
       * 表只收录非空闲会话，所以"表里没有"本身也是结束信号：SSE 的 idle 在
       * 切后台/断线时送不到，只靠表里有值那一条分支就永远退不出 busy
       * （真机 2026-12-02：会话早结束，顶栏一直 Running，重进才自己好）。
       * 开跑瞬间表还没写进去，所以连续两轮空手才认，见 MISSING_POLLS_TO_FINISH。
       */
      const { session } = get()
      const entry = session ? sessionStatus[session.sessionID] : undefined
      if (session && entry && !statusFromEvent.has(session.sessionID)) {
        const type = entry.type
        if (type !== session.status) set({ session: { ...session, status: type } })
      }
      if (session) {
        if (entry) {
          missingFromTable.delete(session.sessionID)
        } else if (session.status !== 'idle') {
          const misses = (missingFromTable.get(session.sessionID) ?? 0) + 1
          missingFromTable.set(session.sessionID, misses)
          if (misses >= MISSING_POLLS_TO_FINISH) {
            missingFromTable.delete(session.sessionID)
            // 判结束即把权威交回状态表：万一是误判（开跑瞬间表还没写进去），
            // 表下一轮列出这条会话时才能把它改回在跑。不撤标记就永久停在 idle。
            statusFromEvent.delete(session.sessionID)
            set({ session: { ...session, status: 'idle' } })
          }
        } else {
          missingFromTable.delete(session.sessionID)
        }
      }
      // 有会话从表里消失 = 它这一轮跑完了：这时才去刷 recent 拿角标。
      // 每轮都刷是白花的流量，而"跨项目跑完"没有事件可订阅（/event 按 scope）。
      const finished = Object.keys(before).some((id) => sessionStatus[id] === undefined)
      // 跑完离开状态表就撤掉权威标记，下一轮重新由兜底逻辑接管（否则同名会话
      // 再次开跑时，轮询会让"打开已在跑的会话"这条兜底失效）
      for (const id of statusFromEvent) {
        if (sessionStatus[id] === undefined) statusFromEvent.delete(id)
      }
      if (finished) void get().loadRecent()
    } catch {
      // 轮询失败不动已有状态：宁可显示上一次的"在跑"，也不要闪成空闲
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
    const seq = ++agentsGeneration
    set({ agentsLoading: true })
    try {
      const payload = await api.listAgents(scopeID)
      // 与 sessions 同理：迟到的旧项目响应不许覆盖新项目的清单
      if (seq !== agentsGeneration) return
      // 必须挡非数组：上游对未知项目回 ScopeNotFound 对象，代理出错时也可能回 null。
      // 但"拿不到清单"不等于"这个人不存在"——这两种情况一律保留原清单与已选，
      // 否则一次失败请求就把用户的选择抹掉（用户 2026-12-14：跑完 /compact 后
      // 已选 agent 有概率变回空）。空数组同样按"没读到"处理。
      const agents = Array.isArray(payload) ? payload : []
      if (agents.length === 0) {
        set({ agentsLoading: false })
        return
      }
      // 不回落清单首项：拿 pico 顶替会让历史会话（跑的是 atlas）显示成 pico，
      // 下一条消息随之悄悄换人。没选过就留空，由 resolveAgentChoice 跟历史、
      // 或最终交给上游自己的默认。清单里确实没有这个人（agent 被删）才清空。
      const current = get().currentAgent
      const keep = current !== '' && agents.some((item) => item.name === current)
      set({ agents, agentsLoading: false, currentAgent: keep ? current : '' })
    } catch (cause) {
      if (seq !== agentsGeneration) return
      set({
        agentsLoading: false,
        error: cause instanceof Error ? cause.message : String(cause),
      })
    }
  },

  loadCommands: async (scopeID) => {
    try {
      const listed = await api.listCommands(scopeID)
      // 上游 /command 不含内置的 compact（ACP 层特事特办直调 summarize），由客户端补上；
      // 同时只保留几条常用的——上游会把项目里 14 条全给回来，全铺进手机小菜单反而难找
      const commands = pickSlashCommands(listed, {
        name: 'compact',
        description: translate('agentCommandCompact'),
      })
      set({ commands })
    } catch (cause) {
      // 命令清单拉不到不能挡住发消息：留空清单，输入框按普通文本发
      set({ commands: [], error: cause instanceof Error ? cause.message : String(cause) })
    }
  },

  runCommand: async (name, args) => {
    const { sessionID, scopeID, draft } = get()
    // 命令作用于会话本身；草稿态还没有会话，先让用户发第一条消息
    if (sessionID === '' || draft) return false
    try {
      if (name === 'compact') {
        // 压缩不是注册命令，走 summarize，且必须带会话当前模型
        const model = get().currentModel
        if (!model) {
          set({ error: translate('agentCommandCompactNoModel') })
          return false
        }
        await api.summarizeSession(sessionID, scopeID, model)
      } else {
        await api.runCommand(sessionID, scopeID, name, args)
      }
      // 命令已发出，这条会话的草稿可以清掉
      const drafts = { ...get().drafts }
      delete drafts[sessionID]
      set({ drafts })
      return true
    } catch (cause) {
      set({ error: cause instanceof Error ? cause.message : String(cause) })
      return false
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
    const seq = ++scopeGeneration
    writeLocal(lastScopeKey(get().connID), scopeID)
    set({ scopeID, sessionsLoading: true })
    // agent 清单按项目取（上游 /agent 认 scopeID），换项目要跟着刷新
    void get().loadAgents(scopeID)
    // 命令清单同理：项目自定义命令来自项目自己的 .synergy/command
    void get().loadCommands(scopeID)
    try {
      const sessions = await api.listSessions(scopeID)
      // 按 key 缓存：迟到的响应也要归到它自己的项目下，直接丢掉等于白拉一次
      set({ sessionsByScope: { ...get().sessionsByScope, [scopeID]: sessions } })
      // 只有最新一次能写「当前项目快照」，否则慢请求返回会把新项目的列表顶掉
      if (seq !== scopeGeneration) return
      set({ sessions, sessionsLoading: false })
    } catch (cause) {
      if (seq !== scopeGeneration) return
      set({
        sessionsLoading: false,
        error: cause instanceof Error ? cause.message : String(cause),
      })
    }
  },

  loadProjectSessions: async (scopeID) => {
    if (scopeID === '') return
    try {
      const sessions = await api.listSessions(scopeID)
      set({ sessionsByScope: { ...get().sessionsByScope, [scopeID]: sessions } })
    } catch (cause) {
      set({ error: cause instanceof Error ? cause.message : String(cause) })
    }
  },

  openSession: async (sessionID, scopeID) => {
    const current = ++generation
    closeSource()
    // 打开 = 建立一条新订阅。旧订阅那句"状态以事件为准"不能带过来，
    // 否则重开一个已在跑的会话时，轮询兜底会被上一轮留下的标记挡掉，
    // 停止按钮又不出现了。
    statusFromEvent.delete(sessionID)
    // 空手计数同理：重进会话等于重新开始观察，不继承上次留下的次数
    missingFromTable.delete(sessionID)
    writeLocal(lastScopeKey(get().connID), scopeID)
    writeLocal(lastSessionKey(get().connID), sessionID)
    // 命令清单跟着会话所属项目走。只在 openScope 里加载会漏：从「最近」或
    // 直接进会话时不经过 openScope，输入框的斜杠菜单就是空的（真机复现 2026-12-03）
    void get().loadCommands(scopeID)

    // 先从列表带一个初值（列表可能没有 modelSelection），再从详情补准。
    // 两处都查：从「最近」进来时会话属于别的项目，不在当前项目的 sessions 里。
    const state = get()
    const summary =
      state.sessions.find((item) => item.id === sessionID) ??
      state.sessionsByScope[scopeID]?.find((item) => item.id === sessionID) ??
      state.recent.find((item) => item.id === sessionID)
    const selected = summary?.modelSelection?.selected?.model
    /**
     * 打开时就带上已知的运行状态。
     *
     * session.status 只由 SSE 的 session.status 事件推动，而那条事件在会话开跑那一刻
     * 就发完了。打开一个已经在跑的会话永远等不到它，停止按钮因此不出现
     * （真机复现：会话里 sleep 150 在跑，输入框却只有"发送"）。
     * 状态表是另一份权威数据，这里先用它兜底，之后的轮询与 SSE 再校正。
     */
    const knownStatus = state.sessionStatus[sessionID]?.type
    set({
      sessionID,
      scopeID,
      draft: false,
      error: null,
      connectivity: 'unknown',
      sessionTitle: summary?.title ?? '',
      session: {
        ...createAgentSessionState(sessionID),
        ...(knownStatus ? { status: knownStatus } : {}),
      },
      currentModel:
        selected?.providerID && selected?.modelID
          ? { providerID: selected.providerID, modelID: selected.modelID }
          : null,
    })

    /**
     * 打开即视为已读：角标的意义是"还没看的完成"，点进来了就该消失。
     *
     * 判断来源必须是 /global/recent：只有它带 completionNotice，而 /session 列表
     * （summary 的前两个来源）没有这个字段。原先拿 summary 判断，从项目列表点进来时
     * completionNotice 恒为 undefined，条件永远不成立，角标点了也不消
     * （用户 2026-12-04：Fork Synergy 那条一直挂着 2 条未读）。
     *
     * 失败不影响打开——清角标只是附带动作，不该挡着看内容。
     */
    const notice = state.recent.find((item) => item.id === sessionID)?.completionNotice
    const unread = notice?.unreadCount ?? 0
    if (notice?.unread === true || unread > 0) {
      void api
        .clearCompletionNotice(sessionID, scopeID)
        .then(() => {
          set({
            recent: get().recent.map((item) =>
              item.id === sessionID
                ? { ...item, completionNotice: { unread: false, unreadCount: 0 } }
                : item,
            ),
            recentUnread: Math.max(0, get().recentUnread - unread),
          })
        })
        .catch(() => {})
    }

    // 订阅在前、拉快照在后：订阅建立期间到达的事件先落地，快照再补齐历史，
    // 避免"先拉后订"之间产生的空窗丢事件。
    // 快照只在 onOpen 里拉一次——连上才拉才有意义，且不能与下面的 await 重复请求。
    source = subscribeAgentEvents({
      scopeID,
      onEvent: (event) => {
        if (current !== generation) return
        const state = get().session
        if (!state || state.sessionID !== sessionID) return
        // 状态事件到达即标记：此后这个会话的状态以 SSE 为准，轮询不得覆盖
        if (event.type === 'session.status') statusFromEvent.add(sessionID)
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
        // 标题以详情为准：列表里的标题只在创建时拉过一次，上游起名后不会自己更新
        if (typeof detail?.title === 'string' && detail.title !== '') {
          set({ sessionTitle: detail.title })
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

  draftTextFor: (key) => get().drafts[key]?.text ?? '',

  setDraftText: (text) => {
    const state = get()
    const key = draftKeyOf(state)
    if (key === '') return
    // 空白不占位：否则"清空输入框"会在 drafts 里留一条空记录，
    // 切回来时看不出区别，却让 isDirty 之类的判断变复杂
    const next = { ...state.drafts }
    const trimmed = text.trim()
    if (trimmed === '') {
      const attachments = state.drafts[key]?.attachments ?? []
      if (attachments.length === 0) delete next[key]
      else next[key] = { text: '', attachments }
    } else {
      next[key] = { text, attachments: state.drafts[key]?.attachments ?? [] }
    }
    set({ drafts: next })
  },

  uploadFiles: async (files) => {
    if (files.length === 0) return
    const { scopeID } = get()
    const key = draftKeyOf(get())
    set({ attachmentsUploading: true })
    try {
      const uploaded = await Promise.all(
        files.map(async (file) => ({ asset: await api.uploadAsset(scopeID, file), filename: file.name })),
      )
      // 上传期间可能已切走：按当时的键写入，别把附件挂到另一个会话上
      const drafts = { ...get().drafts }
      const current = drafts[key]
      drafts[key] = {
        text: current?.text ?? '',
        attachments: [...(current?.attachments ?? []), ...uploaded],
      }
      set({ drafts, attachmentsUploading: false })
    } catch (cause) {
      set({
        attachmentsUploading: false,
        error: cause instanceof Error ? cause.message : String(cause),
      })
    }
  },

  removeAttachment: (index) => {
    const state = get()
    const key = draftKeyOf(state)
    const current = state.drafts[key]
    if (!current) return
    const attachments = current.attachments.filter((_, i) => i !== index)
    const drafts = { ...state.drafts }
    if (current.text.trim() === '' && attachments.length === 0) delete drafts[key]
    else drafts[key] = { text: current.text, attachments }
    set({ drafts })
  },

  addQuote: (quote) => {
    const key = draftKeyOf(get())
    if (key === '') return
    const drafts = { ...get().drafts }
    const current = drafts[key] ?? { text: '', attachments: [] }
    const quotes = current.quotes ?? []
    // 同一条引两次没有意义，还会让引用块重复
    if (quotes.some((item) => item.messageID === quote.messageID)) return
    drafts[key] = { ...current, quotes: [...quotes, quote] }
    set({ drafts })
  },

  removeQuote: (messageID) => {
    const key = draftKeyOf(get())
    const current = get().drafts[key]
    if (!current?.quotes?.length) return
    const drafts = { ...get().drafts }
    drafts[key] = {
      ...current,
      quotes: current.quotes.filter((item) => item.messageID !== messageID),
    }
    set({ drafts })
  },

  setQuoteFull: (full) => {
    const key = draftKeyOf(get())
    const current = get().drafts[key]
    if (!current) return
    const drafts = { ...get().drafts }
    drafts[key] = { ...current, quoteFull: full }
    set({ drafts })
  },

  closeSession: () => {
    // 关掉当前会话（含草稿）：草稿不能跟着跨项目，否则切换后仍停在"可发首条"的状态
    generation += 1
    closeSource()
    writeLocal(lastSessionKey(get().connID), '')
    set({ sessionID: '', draft: false, session: null, sessionTitle: '', error: null })
  },

  newSession: (scopeID) => {
    // 只进草稿：不发创建请求，因此上游不会留下空会话。
    // generation 递增让在途的快照/详情回调作废——上一个会话的响应不能落进草稿。
    generation += 1
    closeSource()
    writeLocal(lastScopeKey(get().connID), scopeID)
    writeLocal(lastSessionKey(get().connID), '')
    /**
     * 草稿态换项目时把草稿带过去。
     *
     * 草稿按 `draft:<scopeID>` 存，换项目就换了键；不迁移的话，
     * 用户刚在输入框写的字会在点项目的一瞬间消失。
     * 目标项目已经有草稿时不覆盖，原草稿留在原项目里，回去还能看到。
     */
    const before = get()
    const drafts = { ...before.drafts }
    if (before.draft && before.scopeID !== scopeID) {
      const fromKey = draftKeyOf({ sessionID: '', draft: true, scopeID: before.scopeID })
      const toKey = draftKeyOf({ sessionID: '', draft: true, scopeID })
      const carried = drafts[fromKey]
      if (carried && !drafts[toKey]) {
        drafts[toKey] = carried
        delete drafts[fromKey]
      }
    }
    set({
      scopeID,
      sessionID: '',
      draft: true,
      error: null,
      drafts,
      connectivity: 'unknown',
      // 空状态让正文区正常渲染"空提示"，而不是冻住上一次的内容
      session: createAgentSessionState(''),
    })
    return Promise.resolve(null)
  },

  send: async (text, attachments = []) => {
    // 只有附件、没有文字也是合法的一条消息
    if (text.trim() === '' && attachments.length === 0) return false
    const before = get()
    if (before.sessionID === '' && !before.draft) return false
    // 还没有项目就没有可建的会话：让用户先在输入框上方选项目，
    // 而不是发出去一个必然失败的建会话请求（用户 2026-11-30）
    if (before.draft && before.scopeID === '') return false
    // 草稿键要在建会话之前取：草稿态用的是 `draft:<scopeID>`，
    // 会话建好后键会变成 sessionID，那时再取就清不掉原来那条草稿了。
    const draftKey = draftKeyOf(before)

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
      const result = await api.sendMessage(sessionID, after.scopeID, parts, agent || undefined)
      /**
       * 忙的时候这条消息进队列排队，本地先垫一条，用户不用等下一帧事件。
       *
       * 两个坑（真机 2026-11-30）：
       * 1. 上游对**空闲**会话也回 `status:'queued'`，队列项随即被物化成正式消息。
       *    空闲时垫这一行只会闪一下再消失，看起来像"发重了"，所以只在真忙时垫。
       * 2. 本地追加和 SSE 的 `session.inbox.updated` 谁先到不确定，两边都写就会
       *    出现同一个 id 两行。按 id 去重，已存在就不再加。
       */
      if (result?.status === 'queued' && result.item) {
        const current = get().session
        const busy = current?.status === 'busy' || current?.status === 'retry'
        const known = current?.inbox.some((entry) => entry.id === result.item!.id) ?? false
        if (current?.sessionID === sessionID && busy && !known) {
          set({ session: { ...current, inbox: [...current.inbox, result.item] } })
        }
      }
      // 发出去了才清这条会话的草稿：失败时留着，用户不用重打一遍；
      // 也只清这一条——别的会话的草稿不受影响。
      const drafts = { ...get().drafts }
      delete drafts[draftKey]
      set({ drafts })
      return true
    } catch (cause) {
      set({ error: cause instanceof Error ? cause.message : String(cause) })
      return false
    }
  },

  guideInbox: async (itemID) => {
    const { sessionID, scopeID, draft } = get()
    if (sessionID === '' || draft) return false
    try {
      await api.guideInboxItem(sessionID, itemID, scopeID)
      // 成功后从本地队列去掉即可：上游会接着发 session.inbox.updated，
      // 但界面上要立刻有反馈，不能等下一帧事件
      const current = get().session
      if (current?.sessionID === sessionID) {
        set({ session: { ...current, inbox: current.inbox.filter((item) => item.id !== itemID) } })
      }
      return true
    } catch (cause) {
      // 失败必须留队列并报错：假装成功会让用户以为消息进去了
      set({ error: cause instanceof Error ? cause.message : String(cause) })
      return false
    }
  },

  removeInbox: async (itemID) => {
    const { sessionID, scopeID, draft } = get()
    if (sessionID === '' || draft) return false
    try {
      await api.removeInboxItem(sessionID, itemID, scopeID)
      const current = get().session
      if (current?.sessionID === sessionID) {
        set({ session: { ...current, inbox: current.inbox.filter((item) => item.id !== itemID) } })
      }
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
    // 模块级缓存不随 set({}) 重置，这里显式清掉，免得跨视图残留
    statusFromEvent.clear()
    missingFromTable.clear()
    set({
      sessions: [],
      sessionsByScope: {},
      models: [],
      currentModel: null,
      workspace: null,
      sessionTitle: '',
      agents: [],
      currentAgent: '',
      drafts: {},
      attachmentsUploading: false,
      profiles: [],
      currentProfile: '',
      scopeID: '',
      sessionID: '',
      draft: false,
      session: null,
      error: null,
      connectivity: 'unknown',
      sessionStatus: {},
      recentUnread: 0,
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
  const [messages, questions, permissions, inbox] = await Promise.allSettled([
    api.listMessages(sessionID, scopeID),
    api.listQuestions(scopeID),
    api.listPermissions(scopeID, sessionID),
    api.listInbox(sessionID, scopeID),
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

  if (inbox.status === 'fulfilled' && Array.isArray(inbox.value)) {
    // 队列是权威的：以服务端这份为准，而不是把本地猜的合并进来
    next = { ...next, inbox: inbox.value }
  }

  if (next !== state) useAgentStore.setState({ session: next })
}

/** 进入实验区时调用：并行拉项目与最近列表。 */
export const initAgent = async () => {
  const state = useAgentStore.getState()
  // 先让请求层知道当前连接，后面所有请求才带得上 X-Study-Conn
  api.setActiveConn(state.connID)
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
  void state.loadConnections()
}
