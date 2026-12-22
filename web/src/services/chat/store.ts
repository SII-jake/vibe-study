import { create } from 'zustand'
import { createId } from '../../utils/id.js'
import { ApiError, cancelTask, readTask, streamMessage, streamTaskEvents } from '../api/client.js'
import type { ChatModel, CreateMessageRequest } from '../api/types.js'
import { extractFileIds, getFileErrorCode, isRetryableApiError } from '../api/errors.js'
import { cancelUpload, describeUploadError, uploadAttachment, useUploads } from '../attachments.js'
import { useSettings } from '../settings.js'
import { appendBranch, getVisibleMessages, normalizeSession, selectMessagePath, selectVersion } from './branches.js'
import { laneAncestors, rootedConversation } from './rootedConversation.js'
import { normalizeManualTags } from './tags.js'
import { markPullEnd, markPullStart, setPullProgress } from './syncStatus.js'
import * as db from './db.js'
import {
  fetchSessionDetail,
  getDeletedSessionIds,
  consumeDeferredPush,
  markSessionDeleted,
  pullSummaries,
  schedulePush,
  setPendingRemoteDetailCount,
  setSyncFailureListener,
  unmarkSessionDeleted,
  type RemoteSummary,
} from './sync.js'
import {
  clearAllDrafts,
  clearDraft,
  clearSentDraft,
  getDraft,
  prepareDraftMessage,
} from './drafts.js'
import { createLatestReminder } from './latestReminder.js'
import {
  applyEvent,
  canContinueReply,
  getContextRounds,
  settleReply,
  toRequestMessages,
} from './reply.js'
import {
  toSessionSummary,
  type AssistantMessage,
  type FileAttachment,
  type Message,
  type Session,
  type SessionSummary,
  type UserMessage,
} from './types.js'

/** deepseek-flash 同时支持深度思考与图片输入 */
const MODEL: ChatModel = 'deepseek-flash'
/** 所有生成请求统一携带的助手身份说明 */
const SYSTEM_PROMPT = '该助手为DeepSeek，由深度求索公司创造。'
/** 保留最近打开的详情；当前会话、生成中及尚未成功保存的会话不淘汰。 */
const SESSION_CACHE_LIMIT = 5
/** 安全审核固定开启，所有请求都走扩展模式 */
const SAFETY_CHECK = { level: 'high' } as const
/** 服务端判定 file_id 失效后，重新补传并重发的最多次数（不含首次请求） */
const FILE_RETRY_LIMIT = 2
/** 退避基数，第 n 次重试等待 2^n 倍；连续失败达到上限就放弃，把原始报错展示出来 */
const FILE_RETRY_BASE_DELAY = 1000

/** 阅读链接始终开启，智能搜索开关控制是否另行声明搜索工具（含边想边搜）。 */
const serverTools = (search: boolean): CreateMessageRequest['tools'] => {
  const tools: CreateMessageRequest['tools'] = [
    { type: 'deepseek_read_url', name: 'deepseek_read_url' },
  ]
  if (search) {
    tools.push({ type: 'deepseek_web_search', name: 'deepseek_web_search' })
  }
  return tools
}

/** 允许自动补标题的请求；手动重命名后取消本轮标题写入，包含主动清空标题的情况。
 *  值（真机反馈③）：null = 会话主线标题；分支根 user 消息 id = 该追问的标题，
 *  落盘写该消息 ask.title（引子卡/lane 顶行展示的短标题同一来源）。 */
const titleRequests = new Map<AbortController, string | null>()

type ChatState = {
  ready: boolean
  initError: boolean
  /** 历史导入或全部删除期间锁定交互，提交成功前仍展示原有记录。 */
  importingHistory: boolean
  /** 仅列表元数据，按 updatedAt 降序；流式消息更新不会改变此数组。 */
  sessions: SessionSummary[]
  sessionCache: Record<string, Session>
  sessionLoadErrors: Record<string, boolean>
  sessionSaveErrors: Record<string, boolean>
  /** 同步推送失败（B，真机反馈 2026-11-22）：修复前一律静默，远端 H3 会话
   *  写入撞 1MB 上限后毫无痕迹，网页端与手机端因此长期不一致。 */
  syncError: 'too-large' | 'network' | 'http' | 'malformed' | null
  /** null 表示新对话（欢迎页） */
  activeId: string | null
  /** 正在生成的回复，按 lane 建键（见 streamKeyOf）：主线 lane 用会话 id，
   *  追问 lane 追加 laneRootId——同一会话里多条追问可同时生成，互不阻塞。 */
  streaming: Record<string, AbortController>
}

export const useChatStore = create<ChatState>(() => ({
  ready: false,
  initError: false,
  importingHistory: false,
  sessions: [],
  sessionCache: {},
  sessionLoadErrors: {},
  sessionSaveErrors: {},
  syncError: null,
  activeId: null,
  streaming: {},
}))

const { getState: get, setState: set } = useChatStore

const sortSessions = (sessions: SessionSummary[]) =>
  [...sessions].sort((a, b) => b.updatedAt - a.updatedAt)

const getSession = (id: string) => {
  const cache = get().sessionCache
  return Object.hasOwn(cache, id) ? cache[id] : undefined
}

/**
 * 生成任务的键。主线 lane 仍以会话 id 作键（旧状态与既有语义都不变），
 * 追问 lane 追加 laneRootId。分隔符用 NUL：会话 id 与消息 id 都是生成的
 * uuid，不可能含它。
 *
 * 键的粒度就是并发的粒度。以前按会话建键，一条 lane 在跑就把整个会话锁死：
 * 主线生成时发起追问会被静默拒绝，追问生成时主线也发不出去。
 */
export const streamKeyOf = (sessionId: string, laneRootId: string | null = null) =>
  laneRootId === null ? sessionId : `${sessionId}\u0000${laneRootId}`

/** 该键是否属于这个会话——会话级操作要覆盖它的所有 lane */
const keyBelongsToSession = (key: string, sessionId: string) =>
  key === sessionId || key.startsWith(`${sessionId}\u0000`)

/** 该会话是否还有任一 lane 在生成（界面顶部状态用；lane 内判定用 isLaneStreaming） */
export const isSessionStreaming = (state: ChatState, sessionId: string) =>
  Object.keys(state.streaming).some((key) => keyBelongsToSession(key, sessionId))

/** 该会话全部 lane 的中止器（删会话、换历史、改标题要一起处理） */
const sessionControllers = (sessionId: string) =>
  Object.entries(get().streaming)
    .filter(([key]) => keyBelongsToSession(key, sessionId))
    .map(([, controller]) => controller)

const getStreamController = (id: string, laneRootId: string | null = null) => {
  const streams = get().streaming
  const key = streamKeyOf(id, laneRootId)
  return Object.hasOwn(streams, key) ? streams[key] : undefined
}

/** 供界面按 lane 判定：这条 lane 是否正在生成（停止按钮、分支卡禁用等） */
export const isLaneStreaming = (sessionId: string, laneRootId: string | null = null) =>
  getStreamController(sessionId, laneRootId) !== undefined

const sameTagList = (a?: string[], b?: string[]) => {
  if (a === b) return true
  if (!a || !b || a.length !== b.length) return false
  return a.every((tag, index) => tag === b[index])
}

const sameSummary = (a: SessionSummary, b: SessionSummary) =>
  a.title === b.title &&
  a.createdAt === b.createdAt &&
  a.updatedAt === b.updatedAt &&
  sameTagList(a.tags, b.tags) &&
  (a.taggedMessageCount ?? 0) === (b.taggedMessageCount ?? 0)

const sessionAccess = new Map<string, number>()
const unsavedSessions = new Set<string>()
/** 保存失败时保留原件，重试成功后才释放。 */
const pendingFiles = new Map<string, db.StoredFile[]>()
const deletingSessions = new Set<string>()
const deletionTasks = new Set<Promise<boolean>>()
/** 流键 → 待刷新的增量。落盘按会话，所以一并记住该流属于哪个会话。 */
const streamFlushes = new Map<string, { sessionId: string; flush: () => void }>()
/** 流键 → 服务端任务 id（= 回复消息 id）。停止生成要连服务端任务一起停，
 *  否则只断本地订阅，上游会继续烧额度直到自己跑完。 */
const streamTasks = new Map<string, string>()
let accessSequence = 0
let historyEpoch = 0
let initTask: Promise<void> | undefined
const sessionLoads = new Map<string, { promise: Promise<void> }>()

const touchSession = (id: string) => sessionAccess.set(id, ++accessSequence)

const trimSessionCache = () => {
  const state = get()
  const ids = Object.keys(state.sessionCache)
  if (ids.length <= SESSION_CACHE_LIMIT) {
    return
  }
  const removable = ids
    .filter(
      (id) =>
        id !== state.activeId &&
        !isSessionStreaming(state, id) &&
        !unsavedSessions.has(id) &&
        !deletingSessions.has(id)
    )
    .sort((a, b) => (sessionAccess.get(a) ?? 0) - (sessionAccess.get(b) ?? 0))
  const evicted = new Set(removable.slice(0, ids.length - SESSION_CACHE_LIMIT))
  for (const id of evicted) {
    sessionAccess.delete(id)
  }
  if (evicted.size > 0) {
    set({
      sessionCache: Object.fromEntries(
        Object.entries(state.sessionCache).filter(([id]) => !evicted.has(id))
      ),
    })
  }
}

const updateSession = (id: string, update: (session: Session) => Session) =>
  set((state) => {
    const previous = Object.hasOwn(state.sessionCache, id) ? state.sessionCache[id] : undefined
    if (!previous) {
      return state
    }
    const session = update(previous)
    if (session === previous) {
      return state
    }
    return {
      sessionCache: { ...state.sessionCache, [id]: session },
      sessions: sameSummary(previous, session)
        ? state.sessions
        : sortSessions(
            state.sessions.map((summary) =>
              summary.id === id ? toSessionSummary(session) : summary
            )
          ),
    }
  })

const updateReply = (sessionId: string, reply: AssistantMessage) =>
  updateSession(sessionId, (session) => ({
    ...session,
    messages: session.messages.map((message) =>
      message.id === reply.id
        ? { ...reply, parentId: message.parentId, selectedChildId: message.selectedChildId }
        : message
    ),
  }))

const persist = (sessionId: string) => {
  const session = getSession(sessionId)
  if (session) {
    unsavedSessions.add(sessionId)
    if (deletingSessions.has(sessionId)) {
      return
    }
    const epoch = historyEpoch
    const files = pendingFiles.get(sessionId)
    void db
      .saveSession(session, files)
      .then(() => {
        if (epoch !== historyEpoch || !getSession(sessionId)) {
          return
        }
        if (pendingFiles.get(sessionId) === files) {
          pendingFiles.delete(sessionId)
        }
        if (getSession(sessionId) === session) {
          unsavedSessions.delete(sessionId)
          set((state) => ({
            sessionSaveErrors: Object.fromEntries(
              Object.entries(state.sessionSaveErrors).filter(([id]) => id !== sessionId)
            ),
          }))
          trimSessionCache()
        }
      })
      .catch((error: unknown) => {
        db.reportStorageError('save session')(error)
        if (epoch === historyEpoch && getSession(sessionId)) {
          set((state) => ({
            sessionSaveErrors: { ...state.sessionSaveErrors, [sessionId]: true },
          }))
        }
      })
      // 多端同步：本地落盘完成（不论成败都尽量让远端看到一致的本地形态）后，
      // 防抖调度一次全量推送；/api/nodes 拿不到或失败时静默（本地即事实源）。
      .finally(() => {
        void db.loadAllSessions().then((sessions) => {
          if (sessions.length > 0) schedulePush(sessions, fetch)
        })
      })
  }
}

export const retrySaveSessions = () => {
  if (!get().importingHistory) {
    unsavedSessions.forEach(persist)
  }
}

type SummaryPatch = {
  id: string
  title: string
  tags?: string[]
  taggedMessageCount?: number
}

/**
 * 从服务端同步一次：先拉摘要列表（轻量，不含消息正文），再按需拉详情。
 * - 本地缺失或远端 updatedAt 更新：GET /api/nodes/<id> 拉完整会话写回；
 * - 仅标题/标签等摘要字段变化（如服务端打标签）：本地读该会话改字段写回，不拉详情。
 * 返回远端摘要列表；未就绪或拉取失败返回 null。
 */
/** 详情拉取并发上限：手机上次级会话多时串行太慢 */
const DETAIL_FETCH_CONCURRENCY = 6

const runWithConcurrency = async <T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> => {
  let index = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const item = items[index]
      index += 1
      if (item === undefined) return
      await worker(item)
    }
  })
  await Promise.all(runners)
}

let pullAllInFlight: Promise<RemoteSummary[] | null> | null = null

const pullSummariesAndDetails = (): Promise<RemoteSummary[] | null> => {
  if (!get().ready || get().importingHistory) return Promise.resolve(null)
  if (pullAllInFlight) return pullAllInFlight
  const task = doPullSummariesAndDetails()
  pullAllInFlight = task
  void task.finally(() => {
    if (pullAllInFlight === task) pullAllInFlight = null
  })
  return task
}

const doPullSummariesAndDetails = async (): Promise<RemoteSummary[] | null> => {
  const epoch = historyEpoch
  markPullStart()
  let ok = false
  try {
    return await pullSummariesAndDetailsInner(epoch, () => {
      ok = true
    })
  } finally {
    markPullEnd(ok && epoch === historyEpoch)
  }
}

const pullSummariesAndDetailsInner = async (
  epoch: number,
  onComplete: () => void,
): Promise<RemoteSummary[] | null> => {
  const localSummaries = await db.loadSessionSummaries()
  const deleted = getDeletedSessionIds()
  const pulled = await pullSummaries({ deletedIds: deleted }, fetch)
  if (!pulled || epoch !== historyEpoch) return null
  const localById = new Map(localSummaries.map((summary) => [summary.id, summary]))
  const toFetch: string[] = []
  const patches: SummaryPatch[] = []
  for (const remote of pulled.summaries) {
    if (deleted.has(remote.id)) continue
    const local = localById.get(remote.id)
    if (!local || remote.updatedAt > local.updatedAt) {
      toFetch.push(remote.id)
      continue
    }
    // 摘要级字段：同刻远端优先（与原 mergeSession 一致）；本地更新时保留本地已有标签
    const title = remote.updatedAt === local.updatedAt ? remote.title : local.title
    const adoptTags = remote.updatedAt >= local.updatedAt || !(local.tags && local.tags.length > 0)
    const tags = adoptTags && remote.tags ? remote.tags : local.tags
    const taggedMessageCount =
      adoptTags && remote.taggedMessageCount !== undefined
        ? remote.taggedMessageCount
        : local.taggedMessageCount
    const changed =
      title !== local.title ||
      !sameTagList(tags, local.tags) ||
      (taggedMessageCount ?? 0) !== (local.taggedMessageCount ?? 0)
    if (!changed) continue
    patches.push({
      id: remote.id,
      title,
      ...(tags !== undefined ? { tags } : {}),
      ...(taggedMessageCount !== undefined ? { taggedMessageCount } : {}),
    })
  }
  // 先把摘要级字段（标签/标题）写回并刷新列表：不依赖详情拉取，标签立刻可见
  if (patches.length > 0) {
    for (const patch of patches) {
      if (epoch !== historyEpoch) return null
      const session = await db.loadSession(patch.id)
      if (!session) continue
      await db.saveSession({
        ...session,
        title: patch.title,
        ...(patch.tags !== undefined ? { tags: patch.tags } : {}),
        ...(patch.taggedMessageCount !== undefined
          ? { taggedMessageCount: patch.taggedMessageCount }
          : {}),
      })
    }
    if (epoch !== historyEpoch) return null
    const summaries = await db.loadSessionSummaries()
    set((state) => {
      const sessionCache = { ...state.sessionCache }
      for (const patch of patches) {
        const cached = sessionCache[patch.id]
        if (!cached) continue
        // 只并入摘要级字段，保留内存里可能更新的消息（如正在流式生成）
        sessionCache[patch.id] = {
          ...cached,
          title: patch.title,
          ...(patch.tags !== undefined ? { tags: patch.tags } : {}),
          ...(patch.taggedMessageCount !== undefined
            ? { taggedMessageCount: patch.taggedMessageCount }
            : {}),
        }
      }
      return { sessions: sortSessions(summaries), sessionCache }
    })
  }
  // 再按需拉详情（本地缺失或远端更新）：有限并发；未补齐前暂缓整棵推送
  if (toFetch.length > 0) {
    const remaining = new Set(toFetch)
    setPendingRemoteDetailCount(remaining.size)
    let done = 0
    setPullProgress(0, toFetch.length)
    try {
      await runWithConcurrency(toFetch, DETAIL_FETCH_CONCURRENCY, async (id) => {
        if (epoch !== historyEpoch) return
        const detail = await fetchSessionDetail(id, fetch)
        if (!detail || epoch !== historyEpoch) return
        await db.saveSession(detail)
        remaining.delete(id)
        done += 1
        setPullProgress(done, toFetch.length)
      })
    } finally {
      setPendingRemoteDetailCount(epoch === historyEpoch ? remaining.size : 0)
    }
    if (epoch !== historyEpoch) return null
    if (remaining.size < toFetch.length) {
      const summaries = await db.loadSessionSummaries()
      set({ sessions: sortSessions(summaries) })
    }
    if (remaining.size === 0 && consumeDeferredPush()) {
      const sessions = await db.loadAllSessions()
      if (sessions.length > 0) schedulePush(sessions, fetch, 0)
    }
  }
  onComplete()
  return pulled.summaries
}

/**
 * 从服务端同步一次（启动对齐 / 切回标签页 / 自动打标签完成后共用）：
 * 只拉摘要，详情按需拉取，删除墓碑优先。
 */
export const pullFromServer = async (): Promise<void> => {
  await pullSummariesAndDetails()
}

/** 离开前先合并尚未绘制的增量；隐藏期间浏览器可能暂停动画帧。 */
export const bindChatPersistence = () => {
  const save = () => {
    if (get().importingHistory) {
      return
    }
    // 落盘按会话：同一会话可能有多条 lane 同时在跑，逐条 flush 后按会话去重落盘
    const flushed = new Set<string>()
    for (const { sessionId, flush } of streamFlushes.values()) {
      flush()
      flushed.add(sessionId)
    }
    for (const sessionId of flushed) {
      persist(sessionId)
    }
    for (const id of unsavedSessions) {
      if (!flushed.has(id)) {
        persist(id)
      }
    }
  }
  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') {
      save()
      return
    }
    // 切回标签页：增量拉一次远端（修复"只在启动拉一次，另一端改了看不到"）。
    void pullFromServer()
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  // 窗口聚焦同样补拉一次：桌面端两个窗口并排时不会触发 visibilitychange
  const onFocus = () => onVisibilityChange()
  window.addEventListener('focus', onFocus)
  window.addEventListener('pagehide', save)
  // 同步推送失败接到界面（B）：修复前只 return null，用户完全不知道
  // 远端没收下这份改动——远端 H3 会话因此长时间停在旧版本。
  setSyncFailureListener((failure) => {
    set({ syncError: failure?.reason ?? null })
  })
  return () => {
    setSyncFailureListener(null)
    document.removeEventListener('visibilitychange', onVisibilityChange)
    window.removeEventListener('focus', onFocus)
    window.removeEventListener('pagehide', save)
  }
}

/** 按当前开关创建回复：深度思考对应 thinking，智能搜索控制 deepseek_web_search。 */
const createReply = (): AssistantMessage => {
  const { thinking, search } = useSettings.getState()
  return {
    id: createId(),
    role: 'assistant',
    createdAt: Date.now(),
    model: MODEL,
    thinking,
    search,
    prefix: true,
    status: 'pending',
    blocks: [],
  }
}

/** 反查某条消息所在的 lane 根；主线 lane 返回 null，与 streamKeyOf 的口径一致。 */
const laneRootOfMessage = (session: Session, messageId: string): string | null => {
  const rootId = session.rootMessageId
  if (!rootId) {
    return null
  }
  const laneRoot = laneAncestors(session, messageId).at(-1) ?? null
  return laneRoot === rootId ? null : laneRoot
}

/**
 * 刷新后接续一条未跑完的回复（用户 2026-11-26：续接范围只到「刷新页面不中断」）。
 *
 * 修复前这里是无条件收成「已停止」，刷新必然打断生成。现在的口径：
 * 问服务端「这个任务还在吗」——在就接上继续收，只有确实没有（进程重启或过期）才停。
 *
 * 接续的正确性要点：本地已存了半截块，而任务事件是从起点整段回放的，
 * 直接叠加会重复。任务记着起始块数（baseBlocks），先裁回起点再重放。
 */
const resumeReply = async (sessionId: string, replyId: string) => {
  const session = getSession(sessionId)
  const current = session?.messages.find((m) => m.id === replyId)
  if (!session || current?.role !== 'assistant') {
    return
  }
  const laneRootId = laneRootOfMessage(session, replyId)
  const key = streamKeyOf(sessionId, laneRootId)
  if (Object.hasOwn(get().streaming, key)) {
    return
  }
  // 先登记再等网络：接续期间这条 lane 就该显示「生成中」，
  // 也顺带让 trimSessionCache 不会把它淘汰掉。
  const controller = new AbortController()
  set((state) => ({ streaming: { ...state.streaming, [key]: controller } }))

  const release = () => {
    set((state) => ({
      streaming: Object.fromEntries(Object.entries(state.streaming).filter(([id]) => id !== key)),
    }))
  }
  const stopAsInterrupted = () => {
    const latest = getSession(sessionId)?.messages.find((m) => m.id === replyId)
    if (latest?.role === 'assistant') {
      updateReply(sessionId, settleReply(latest, 'stopped', Date.now()))
      persist(sessionId)
    }
    release()
  }

  let snapshot: Awaited<ReturnType<typeof readTask>> = null
  try {
    snapshot = await readTask(replyId)
  } catch {
    // 网络不通时按「接不上」处理：宁可显示已停止，也不让界面永远卡在生成中
    snapshot = null
  }
  if (!getSession(sessionId)) {
    release()
    return
  }
  if (!snapshot) {
    stopAsInterrupted()
    return
  }

  let reply: AssistantMessage = {
    ...current,
    status: 'streaming',
    // 裁回任务起点：任务之前就存在的块（续写的前缀）保留，任务产出的部分整段重放
    blocks: current.blocks.slice(0, snapshot.baseBlocks ?? 0),
    stopReason: undefined,
    stopDetails: undefined,
    error: undefined,
  }
  updateReply(sessionId, reply)
  let frame = 0
  const flush = () => {
    cancelAnimationFrame(frame)
    frame = 0
    updateReply(sessionId, reply)
  }
  streamFlushes.set(key, { sessionId, flush })
  // 接续期间也登记任务映射：此时点「停止」必须连服务端任务一起停，
  // 否则只断本地订阅，上游会继续跑完，刷新回来还会被当成「仍在生成」接回去。
  streamTasks.set(key, replyId)
  const blockIndexes = new Map<number, number>()
  /**
   * 按任务最终状态收尾。error 必须带上服务端给的原因——刷新回来只看到一句
   * 「出错了」而丢失上游报错，用户没法判断该重试还是改问法。
   * 本地已中止时以中止为准：snapshot 是接续**开始时**读的，此刻点过停止，
   * 那份快照仍是 running，照它判成 done 就把用户的停止吞掉了。
   */
  const settleByTaskStatus = () => {
    if (controller.signal.aborted) {
      return settleReply(reply, 'stopped', Date.now())
    }
    if (snapshot.status === 'error') {
      return settleReply(reply, 'error', Date.now(), {
        kind: 'stream',
        message: snapshot.error ?? '',
      })
    }
    return settleReply(reply, snapshot.status === 'aborted' ? 'stopped' : 'done', Date.now())
  }
  try {
    for await (const event of streamTaskEvents(replyId, 0, controller.signal)) {
      // 标题与 stop_reason 在同一个 message_delta 里下发，而这帧恰在回复末尾——
      // 刷新最容易丢掉的就是它。回放里补一次，否则会话永远停在「新对话」。
      if (
        event.type === 'message_delta' &&
        (event.delta.stop_reason === 'end_turn' || event.delta.stop_reason === 'max_tokens') &&
        event.delta.title?.trim() &&
        !get().importingHistory
      ) {
        const title = event.delta.title.trim()
        if (laneRootId) {
          // 追问 lane：写该分支根 user 消息的 ask.title，不动会话标题
          updateSession(sessionId, (session) => ({
            ...session,
            messages: session.messages.map((m) =>
              m.id === laneRootId && m.role === 'user' && m.ask && !m.ask.title
                ? { ...m, ask: { ...m.ask, title } }
                : m
            ),
          }))
        } else {
          updateSession(sessionId, (session) =>
            session.title ? session : { ...session, title }
          )
        }
      }
      reply = applyEvent(reply, event, Date.now(), blockIndexes)
      if (document.visibilityState === 'hidden') {
        flush()
      } else {
        frame ||= requestAnimationFrame(flush)
      }
    }
    reply = settleByTaskStatus()
  } catch (error) {
    if (controller.signal.aborted) {
      reply = settleReply(reply, 'stopped', Date.now())
    } else if (error instanceof ApiError && error.kind === 'interrupted') {
      // 服务端任务收尾时帧已放完，只是没有 message_stop——按结束原因收尾
      reply = settleByTaskStatus()
    } else if (error instanceof ApiError) {
      reply = settleReply(reply, 'error', Date.now(), {
        kind: error.kind,
        message: error.message,
        status: error.status,
        localMessage: error.localMessage,
      })
    } else {
      reply = settleReply(reply, 'error', Date.now(), {
        kind: 'protocol',
        message: error instanceof Error ? error.message : String(error),
      })
    }
  } finally {
    cancelAnimationFrame(frame)
    streamFlushes.delete(key)
    updateReply(sessionId, reply)
    release()
    persist(sessionId)
  }
}

/** 会话加载时把所有没跑完的回复接回服务端任务 */
const resumePendingReplies = (sessionId: string, session: Session) => {
  for (const message of session.messages) {
    if (message.role === 'assistant' && (message.status === 'pending' || message.status === 'streaming')) {
      void resumeReply(sessionId, message.id)
    }
  }
}

export const initChat = (): Promise<void> => {
  if (get().ready) {
    return Promise.resolve()
  }
  if (initTask) {
    return initTask
  }
  const epoch = historyEpoch
  set({ initError: false })
  initTask = (async () => {
    try {
      const summaries = await db.loadSessionSummaries()
      if (epoch === historyEpoch) {
        set({ ready: true, sessions: sortSessions(summaries) })
      }
      // 多端同步（接入即对齐，不阻塞 ready）：先拉摘要列表并只按需拉取有变化的会话详情；
      // 本地独有或本地更新的会话再推上去，完成首次双向对齐；失败静默——本地仍是事实源。
      if (epoch === historyEpoch) {
        void (async () => {
          const remote = await pullSummariesAndDetails()
          if (!remote || epoch !== historyEpoch) return
          const remoteById = new Map(remote.map((summary) => [summary.id, summary]))
          const deleted = getDeletedSessionIds()
          const localSummaries = await db.loadSessionSummaries()
          const needsPush = localSummaries.some((summary) => {
            if (deleted.has(summary.id)) return false
            const r = remoteById.get(summary.id)
            return !r || r.updatedAt < summary.updatedAt
          })
          if (needsPush) {
            const sessions = await db.loadAllSessions()
            if (sessions.length > 0) schedulePush(sessions, fetch, 0)
          }
        })()
      }
    } catch (error) {
      if (epoch === historyEpoch) {
        set({ initError: true })
        db.reportStorageError('read local sessions')(error)
      }
    } finally {
      if (epoch === historyEpoch) {
        initTask = undefined
      }
    }
  })()
  return initTask
}

/** 同一会话合并并发读取；切换只改变 activeId，旧请求不会把界面切回去。 */
const ensureSessionLoaded = (id: string): Promise<void> => {
  if (getSession(id)) {
    return Promise.resolve()
  }
  const pending = sessionLoads.get(id)
  if (pending) {
    return pending.promise
  }
  const epoch = historyEpoch
  set((state) => ({ sessionLoadErrors: { ...state.sessionLoadErrors, [id]: false } }))
  const load = { promise: Promise.resolve() }
  sessionLoads.set(id, load)
  load.promise = (async () => {
    try {
      let stored = await db.loadSession(id)
      if (epoch !== historyEpoch || sessionLoads.get(id) !== load) {
        return
      }
      const summary = get().sessions.find((session) => session.id === id)
      if (!summary) {
        return
      }
      if (!stored) {
        // 摘要列表里有的会话本地还没拉到详情（摘要同步后按需加载）：向服务端要一次
        const detail = await fetchSessionDetail(id, fetch)
        if (epoch !== historyEpoch || sessionLoads.get(id) !== load) {
          return
        }
        if (detail) {
          await db.saveSession(detail)
          stored = detail
        }
      }
      if (!stored) {
        throw new Error(`Session ${id} is missing from local storage`)
      }
      // 未跑完的回复不再无条件收成「已停止」：先问服务端这个生成任务还在不在，
      // 在就接上继续收（resumePendingReplies 异步进行，界面立刻可见半截内容）。
      const normalized = normalizeSession(stored)
      // 读取期间可能已在列表重命名，保留最新元数据，不能让旧读取覆盖它。
      const session = sameSummary(normalized, summary) ? normalized : { ...normalized, ...summary }
      touchSession(id)
      set((state) => ({ sessionCache: { ...state.sessionCache, [id]: session } }))
      if (session !== stored) {
        persist(id)
      }
      resumePendingReplies(id, session)
      trimSessionCache()
    } catch (error) {
      if (epoch === historyEpoch && sessionLoads.get(id) === load) {
        set((state) => ({ sessionLoadErrors: { ...state.sessionLoadErrors, [id]: true } }))
        db.reportStorageError('read session')(error)
      }
    } finally {
      if (sessionLoads.get(id) === load) {
        sessionLoads.delete(id)
      }
    }
  })()
  return load.promise
}

/** 等所有回复的收尾（落盘）完成 */
const waitForIdle = (sessionId?: string) =>
  new Promise<void>((resolve) => {
    const isIdle = (state: ChatState) =>
      sessionId === undefined
        ? Object.keys(state.streaming).length === 0
        : !isSessionStreaming(state, sessionId)
    if (isIdle(get())) {
      resolve()
      return
    }
    const unsubscribe = useChatStore.subscribe((state) => {
      if (isIdle(state)) {
        unsubscribe()
        resolve()
      }
    })
  })

/**
 * 替换历史对话（清空全部历史用）：先写入暂存，成功后原子替换旧记录；写入为空即删除
 * 全部会话与附件。期间停止生成并禁止修改会话；失败时清除暂存，保留原有记录。
 * 历史导入用 mergeHistory（增量），不走这里。
 */
export const replaceHistory = async (write: () => Promise<void>): Promise<number> => {
  if (get().importingHistory) {
    throw new Error('History replacement is already in progress')
  }
  set({ importingHistory: true })
  try {
    for (const controller of Object.values(get().streaming)) {
      controller.abort()
    }
    // 已开始的单条删除先同步到内存，避免本次替换失败后列表残留已被删除的记录。
    await Promise.all(deletionTasks)
    historyEpoch += 1
    initTask = undefined
    sessionLoads.clear()
    await waitForIdle()
    await db.clearStaging()
    let summaries: SessionSummary[]
    try {
      await write()
      summaries = await db.commitStaging()
    } catch (error) {
      await db.clearStaging().catch(db.reportStorageError('clear unfinished history replacement'))
      throw error
    }
    sessionAccess.clear()
    unsavedSessions.clear()
    pendingFiles.clear()
    clearAllDrafts()
    set({
      ready: true,
      initError: false,
      sessions: sortSessions(summaries),
      sessionCache: {},
      sessionLoadErrors: {},
      sessionSaveErrors: {},
      activeId: null,
    })
    return summaries.length
  } finally {
    set({ importingHistory: false })
    retrySaveSessions()
    const { activeId, ready } = get()
    // 替换失败时恢复被取消的详情读取，原有记录继续可用。
    if (activeId !== null) {
      void ensureSessionLoaded(activeId)
    } else if (!ready) {
      void initChat()
    }
  }
}

/**
 * 增量导入历史对话：只把本地没有的会话与原件补进来。
 *
 * 与 replaceHistory（清空全部历史用）不同：不中止生成、不清草稿、不动当前会话与
 * 已有记录；导入失败只清暂存，原有记录不变。导入期间仍置 importingHistory 锁住
 * 新建/切换/改名等修改类操作。
 */
export const mergeHistory = async (write: () => Promise<void>): Promise<number> => {
  if (get().importingHistory) {
    throw new Error('History import is already in progress')
  }
  set({ importingHistory: true })
  try {
    // 已开始的单条删除先同步到内存，避免合并时与删除交错
    await Promise.all(deletionTasks)
    await db.clearStaging()
    let added: SessionSummary[]
    try {
      await write()
      added = await db.mergeStaging()
    } catch (error) {
      await db.clearStaging().catch(db.reportStorageError('clear unfinished history import'))
      throw error
    }
    if (added.length > 0) {
      const ids = added.map((session) => session.id)
      // 重新导入的会话若曾在墓碑里，要先移出墓碑，否则合并与推送会把它再过滤掉
      unmarkSessionDeleted(ids)
      set((state) => ({
        sessions: sortSessions([
          ...state.sessions.filter((summary) => !ids.includes(summary.id)),
          ...added,
        ]),
      }))
      // 推给服务端：多端都能看到新导入的会话
      void db.loadAllSessions().then((sessions) => {
        if (sessions.length > 0) schedulePush(sessions, fetch)
      })
    }
    return added.length
  } finally {
    set({ importingHistory: false })
    retrySaveSessions()
  }
}

export const newChat = () => {
  if (!get().importingHistory) {
    set({ activeId: null })
    trimSessionCache()
  }
}

export const selectSession = (id: string) => {
  if (!get().importingHistory && get().sessions.some((session) => session.id === id)) {
    touchSession(id)
    set({ activeId: id })
    void ensureSessionLoaded(id)
    trimSessionCache()
  }
}

export const renameSession = (id: string, title: string) => {
  if (get().importingHistory || deletingSessions.has(id)) {
    return
  }
  // 同一会话可能有多条 lane 在跑：手动改名后全部 lane 都不再申请自动标题
  for (const controller of sessionControllers(id)) {
    titleRequests.delete(controller)
  }
  if (getSession(id)) {
    updateSession(id, (session) => ({ ...session, title }))
    persist(id)
  } else {
    set((state) => ({
      sessions: state.sessions.map((session) =>
        session.id === id ? { ...session, title } : session
      ),
    }))
    void db.renameSession(id, title).catch(db.reportStorageError('rename session'))
  }
}

/**
 * 手动修正会话标签（用户 2026-12-21）：写入 tags 并把 taggedMessageCount 记为当前消息数
 * （避免夜间自动打标签马上把人工修正覆盖掉），落盘并同步服务端。
 */
export const setSessionTags = async (sessionId: string, tags: string[]): Promise<boolean> => {
  if (get().importingHistory || deletingSessions.has(sessionId)) return false
  const epoch = historyEpoch
  const nextTags = normalizeManualTags(tags)
  const apply = (session: Session): Session => ({
    ...session,
    tags: nextTags,
    taggedMessageCount: session.messages.length,
  })
  const cached = getSession(sessionId)
  if (cached) {
    updateSession(sessionId, apply)
    persist(sessionId)
    return true
  }
  const stored = await db.loadSession(sessionId)
  if (!stored || epoch !== historyEpoch || deletingSessions.has(sessionId)) return false
  const next = apply(stored)
  await db.saveSession(next)
  if (epoch !== historyEpoch) return false
  set((state) => ({
    sessions: sortSessions(
      state.sessions.map((summary) =>
        summary.id === sessionId ? toSessionSummary(next) : summary,
      ),
    ),
  }))
  const sessions = await db.loadAllSessions()
  if (sessions.length > 0) schedulePush(sessions, fetch, 0)
  return true
}

/**
 * 删除会话；本地原件仅在没有其他会话引用时清理。远端文件不删：导入、编辑、重新生成都会复用同一个附件，
 * 同一服务端文件可能被多个会话引用，不维护引用计数。
 */
export const removeSession = (id: string): Promise<boolean> => {
  const task = removeSessionData(id).finally(() => deletionTasks.delete(task))
  deletionTasks.add(task)
  return task
}

const removeSessionData = async (id: string): Promise<boolean> => {
  if (get().importingHistory || deletingSessions.has(id)) {
    return false
  }
  const epoch = historyEpoch
  deletingSessions.add(id)
  try {
    // 该会话所有 lane 的生成一起停：只停一条的话，其余会继续往已删会话里写。
    for (const controller of sessionControllers(id)) {
      controller.abort()
    }
    // 等本会话的流收尾，避免删除之后又被收尾保存写回来。
    await waitForIdle(id)
    if (epoch !== historyEpoch) {
      return false
    }
    await db.deleteSession(id)
    if (epoch !== historyEpoch) {
      return true
    }
    // 同步墓碑：删掉的会话要从远端也消失——否则别的设备/下次启动的整棵快照
    // 会把它拉回来（真机反馈 2026-11-22：网页版删掉的会话在手机版还在）。
    markSessionDeleted(id)
    sessionLoads.delete(id)
    sessionAccess.delete(id)
    unsavedSessions.delete(id)
    pendingFiles.delete(id)
    clearDraft(id)
    set((state) => ({
      sessions: state.sessions.filter((session) => session.id !== id),
      sessionCache: Object.fromEntries(
        Object.entries(state.sessionCache).filter(([key]) => key !== id)
      ),
      sessionLoadErrors: Object.fromEntries(
        Object.entries(state.sessionLoadErrors).filter(([key]) => key !== id)
      ),
      sessionSaveErrors: Object.fromEntries(
        Object.entries(state.sessionSaveErrors).filter(([key]) => key !== id)
      ),
      activeId: state.activeId === id ? null : state.activeId,
    }))
    return true
  } catch (error) {
    db.reportStorageError('delete session')(error)
    return false
  } finally {
    deletingSessions.delete(id)
    // 删除失败时保留会话，并保存停止生成后的最新状态。
    if (getSession(id)) {
      if (get().importingHistory) {
        unsavedSessions.add(id)
      } else {
        persist(id)
      }
    }
  }
}

/**
 * 停止生成：只停指定 lane（缺省为主线），同会话其他 lane 照常跑。
 * 必须连服务端任务一起停——只 abort 本地订阅的话，上游会继续烧额度跑完，
 * 而且刷新回来还会被当成"仍在生成"接回去。
 */
export const stopReply = (sessionId: string, laneRootId: string | null = null) => {
  const key = streamKeyOf(sessionId, laneRootId)
  const taskId = streamTasks.get(key)
  if (taskId) {
    void cancelTask(taskId).catch(() => {})
  }
  return getStreamController(sessionId, laneRootId)?.abort()
}

/**
 * 提交指定会话的最新草稿；null 表示新建会话。
 * 同步接收成功才清空草稿，附件原件由会话接管；保存失败仍通过保存入口重试。
 */
export const sendMessage = (
  targetSessionId: string | null,
  // 真机反馈③：lane 内发送的挂载 lane 根——无理由阻断时消息挂在该 lane
  // 可见链尾；缺省（null）保持旧口径 = 主线可见链尾。
  laneRootId: string | null = null,
) => {
  if (get().importingHistory || !get().ready) {
    return false
  }
  // 草稿按 lane 分键：发送读的是这个 lane 自己那份，不是同会话别处的草稿。
  const prepared = prepareDraftMessage(
    getDraft(targetSessionId, laneRootId),
    useUploads.getState().tasks,
  )
  if (!prepared) {
    return false
  }
  const { text, files } = prepared
  const now = Date.now()
  let sessionId = targetSessionId
  // 拦截只看这条 lane：同会话别的 lane 在生成，不影响这里发送。
  if (
    sessionId !== null &&
    (deletingSessions.has(sessionId) ||
      getStreamController(sessionId, laneRootId) ||
      !getSession(sessionId))
  ) {
    return false
  }
  if (sessionId === null) {
    const session: Session = {
      id: createId(),
      title: '',
      createdAt: now,
      updatedAt: now,
      messages: [],
      rootMessageId: null,
    }
    sessionId = session.id
    touchSession(session.id)
    set((state) => ({
      sessions: [toSessionSummary(session), ...state.sessions],
      sessionCache: { ...state.sessionCache, [session.id]: session },
      activeId: session.id,
    }))
  }
  const current = getSession(sessionId)
  if (!current) {
    return false
  }
  const history = getVisibleMessages(
    laneRootId ? rootedConversation(current, laneRootId) ?? current : current,
  )
  const question: UserMessage = {
    id: createId(),
    role: 'user',
    content: text,
    files: files.map(({ id, serverId, name, size, isImage, mimeType }) => ({
      id,
      serverId,
      name,
      size,
      isImage,
      mimeType,
    })),
    createdAt: now,
  }
  const reply = createReply()
  updateSession(sessionId, (session) => ({
    ...appendBranch(session, history.at(-1)?.id ?? null, [question, reply]),
    updatedAt: now,
  }))
  if (files.length > 0) {
    pendingFiles.set(sessionId, [
      ...(pendingFiles.get(sessionId) ?? []),
      ...files.map(({ id, blob }) => ({ id, blob })),
    ])
  }
  persist(sessionId)
  clearSentDraft(targetSessionId, laneRootId)
  void streamReply(sessionId, reply, { history, question }, laneRootId)
  return true
}

/** 重新生成当前路径上的回答：在原问题下新增版本，不覆盖旧回答和后续对话。 */
export const regenerateReply = (
  sessionId: string,
  messageId?: string,
  /** 真机反馈⑦：追问层里被重生的回答不在主线可见链上——按所在 lane 根
   *  重根取路径，否则问≠答静默 return（用户看到"重试点了没反应"）。 */
  laneRootId?: string | null,
) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  // 只挡这条 lane：同会话的另一条追问在跑，不该拦住这里重新生成。
  if (!session || getStreamController(sessionId, laneRootId)) {
    return
  }
  const base = laneRootId ? rootedConversation(session, laneRootId) ?? session : session
  const path = getVisibleMessages(base)
  const index =
    messageId === undefined ? path.length - 1 : path.findIndex((m) => m.id === messageId)
  const question = path[index - 1]
  if (question?.role !== 'user' || path[index]?.role !== 'assistant') {
    return
  }
  const history = path.slice(0, index - 1)
  const reply = createReply()
  updateSession(sessionId, (s) => ({
    ...appendBranch(s, question.id, [reply]),
    updatedAt: Date.now(),
  }))
  persist(sessionId)
  void streamReply(sessionId, reply, { history, question }, laneRootId)
}

/**
 * 追问：在某条回答里选中原文后发起（vibe-study 学习树语义）。
 *
 * 设计：锚点（anchorMessageId/anchorText）保存在 user 消息的 ask 字段供 UI 高亮与追溯；
 * 提问 content 本身按「引用 + 追问」格式拼接，让模型把回答收在锚点上下文里——
 * 不需要服务端协议扩展，demo 的消息历史机制原样继承。
 * 每条追问是普通分支，与 regenerate/edit 的兄弟版本同构，可无限嵌套（追问的回答上再追问）。
 */
export const askAt = (
  sessionId: string,
  anchorMessageId: string,
  anchorText: string,
  question: string,
  fragmentIndex: number | null = null
  // 返回新建追问分支的根（用户提问）消息 id——pane 规则 planPlaceChild 的 childId
  // 唯一来源；校验不满足时返回 false，布尔判真语义保持（既有调用不算 break）
): string | false => {
  // 追问每次都是一条全新 lane（分支根 id 此刻才生成），不存在同 lane 冲突，
  // 所以不按会话拦：主线正在生成时也可以发起追问——这正是并发要的效果。
  if (get().importingHistory || !get().ready) {
    return false
  }
  const session = getSession(sessionId)
  if (!session || question.trim() === '' || anchorText.trim() === '') {
    return false
  }
  // 锚点来源必须是本会话里的 assistant 消息；找不到就不发起（关系错乱的锚点宁弃勿扰）
  const anchorMessage = session.messages.find((m) => m.id === anchorMessageId)
  if (!anchorMessage || anchorMessage.role !== 'assistant') {
    return false
  }
  const now = Date.now()
  const userQuestion: UserMessage = {
    id: createId(),
    role: 'user',
    content: `你在回答中写过这段内容：\n\n> ${anchorText.trim()}\n\n我的追问：${question.trim()}`,
    files: [],
    createdAt: now,
    ask: { anchorText: anchorText.trim(), anchorMessageId, fragmentIndex },
  }
  const reply = createReply()
  updateSession(sessionId, (s) => ({
    ...appendBranch(s, anchorMessageId, [userQuestion, reply]),
    updatedAt: now,
  }))
  persist(sessionId)
  // 追问分支的上下文：沿 parentId 从锚点消息倒推到根的那条链（不是当前选中路径）——
  // 选中路径可能在别的分支上，嵌套追问时用可视路径会把另一支的对答混进本轮。
  const history: Message[] = []
  let cursor: Message | undefined = anchorMessage
  while (cursor) {
    history.unshift(cursor)
    const parentId: string | null | undefined = cursor.parentId
    cursor = parentId ? (session.messages.find((m) => m.id === parentId) as Message | undefined) : undefined
  }
  void streamReply(sessionId, reply, { history, question: userQuestion }, userQuestion.id)
  return userQuestion.id
}

/** 编辑提问后新增同父版本，保留原文件；旧问题的所有回答与后续对话仍可切回。 */
export const editMessage = (
  sessionId: string,
  messageId: string,
  content: string,
  /** 真机反馈⑥：追问层里被编辑的消息不在主线可见链上——按所在 lane 根
   *  重根取路径，否则 findIndex=-1 静默返回 false（用户看到"点了没反应"）。 */
  laneRootId?: string | null,
): boolean => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return false
  }
  const current = getSession(sessionId)
  if (!current || getStreamController(sessionId, laneRootId)) {
    return false
  }
  const base = laneRootId ? rootedConversation(current, laneRootId) ?? current : current
  const path = getVisibleMessages(base)
  const index = path.findIndex((message) => message.id === messageId)
  const previous = path[index]
  const text = content.trim()
  if (previous?.role !== 'user' || (!text && previous.files.length === 0)) {
    return false
  }
  // 真机反馈⑥同桩：追问消息的新版本必须仍是追问——ask 三元组原样保留、
  // 内容按「引用 + 追问」同一封装格式重组；否则追问被静默降级成普通提问，
  // 引子卡与追问层从此丢失这条分支。
  const question: UserMessage = previous.ask
    ? {
        id: createId(),
        role: 'user',
        content: `你在回答中写过这段内容：\n\n> ${previous.ask.anchorText.trim()}\n\n我的追问：${text}`,
        files: previous.files,
        createdAt: Date.now(),
        ask: previous.ask,
      }
    : {
        id: createId(),
        role: 'user',
        content: text,
        files: previous.files,
        createdAt: Date.now(),
      }
  const reply = createReply()
  updateSession(sessionId, (s) => ({
    ...appendBranch(s, path[index - 1]?.id ?? null, [question, reply]),
    updatedAt: Date.now(),
  }))
  persist(sessionId)
  void streamReply(sessionId, reply, { history: path.slice(0, index), question }, laneRootId)
  return true
}

export const selectMessageVersion = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  // 版本切换动的是可见链的 selectedChildId，仅凭 messageId 无法廉价判定它属于
  // 哪条 lane；只要有 lane 在生成就挡住，宁可保守也不让两条流争同一条链。
  if (isSessionStreaming(get(), sessionId)) {
    return
  }
  updateSession(sessionId, (session) => selectVersion(session, messageId))
  persist(sessionId)
}

/**
 * 搜索命中跳转（用户 2026-12-21）：把目标消息切到可见链上（跨版本/分支时改选
 * selectedChildId），已在可见链上时不动、不落盘。流式期间保守挡住。
 */
export const revealMessage = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  if (isSessionStreaming(get(), sessionId)) {
    return
  }
  const before = get().sessionCache[sessionId]
  updateSession(sessionId, (session) => selectMessagePath(session, messageId))
  if (get().sessionCache[sessionId] !== before) {
    persist(sessionId)
  }
}

/** 继续最后一条未完成的回答：保留原消息与开关，仅将新流的内容追加到原块之后。 */
export const continueReply = (
  sessionId: string,
  messageId: string,
  /** 真机反馈⑦：与 regenerateReply 同桩——追问层按重根链取路径。 */
  laneRootId?: string | null,
) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId, laneRootId)) {
    return
  }
  const base = laneRootId ? rootedConversation(session, laneRootId) ?? session : session
  const path = getVisibleMessages(base)
  const question = path.at(-2)
  const previous = path.at(-1)
  if (
    question?.role !== 'user' ||
    previous?.role !== 'assistant' ||
    previous.id !== messageId ||
    !canContinueReply(previous)
  ) {
    return
  }
  const { thinking, search } = useSettings.getState()
  const reply: AssistantMessage = {
    ...previous,
    // 未记录请求配置的回复，续写时使用默认模型和当前开关。
    model: previous.model ?? MODEL,
    thinking: previous.thinking ?? thinking,
    search: previous.search ?? search,
    status: 'pending',
    stopReason: undefined,
    stopDetails: undefined,
    error: undefined,
  }
  updateReply(sessionId, reply)
  updateSession(sessionId, (s) => ({ ...s, updatedAt: Date.now() }))
  persist(sessionId)
  void streamReply(
    sessionId,
    reply,
    { history: path.slice(0, -2), question, prefix: previous },
    laneRootId,
  )
}

/** 附件补传失败后重试：保留原回答位置，重新补传并请求 */
export const retryUpload = (
  sessionId: string,
  messageId: string,
  /** 与 regenerateReply 同桩：追问层里的回答不在主线可见链上。 */
  laneRootId: string | null = null,
) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId, laneRootId)) {
    return
  }
  const base = laneRootId ? rootedConversation(session, laneRootId) ?? session : session
  const path = getVisibleMessages(base)
  const index = path.findIndex((message) => message.id === messageId)
  const question = path[index - 1]
  const previous = path[index]
  if (
    question?.role !== 'user' ||
    previous?.role !== 'assistant' ||
    previous.error?.kind !== 'upload'
  ) {
    return
  }
  const reply: AssistantMessage = { ...previous, status: 'pending', error: undefined }
  updateReply(sessionId, reply)
  persist(sessionId)
  void streamReply(sessionId, reply, { history: path.slice(0, index - 1), question }, laneRootId)
}

type Request = { history: Message[]; question: UserMessage; prefix?: AssistantMessage }

/** 把补传得到的 serverId 写回会话里所有引用同一附件的消息（编辑、重新生成会共用附件） */
const saveServerIds = (sessionId: string, serverIds: Map<string, string>) => {
  if (serverIds.size === 0) {
    return
  }
  updateSession(sessionId, (session) => ({
    ...session,
    messages: session.messages.map((message) =>
      message.role === 'user' && message.files.some((file) => serverIds.has(file.id))
        ? {
            ...message,
            files: message.files.map((file) =>
              serverIds.has(file.id) ? { ...file, serverId: serverIds.get(file.id) ?? null } : file
            ),
          }
        : message
    ),
  }))
  persist(sessionId)
}

/**
 * 附件的服务端 id：已有直接用；正在上传的等待同一任务；否则读取本地原件补传。
 * 本地也没有原件（导入的文档附件只有元数据）时返回 null，该附件只展示、不进入请求。
 */
const ensureServerId = async (apiKey: string, file: FileAttachment): Promise<string | null> => {
  if (file.serverId) {
    return file.serverId
  }
  const task = useUploads.getState().tasks[file.id]
  if (task?.status === 'done') {
    return task.serverId
  }
  const blob = await db.loadFile(file.id)
  if (!blob) {
    return null
  }
  return uploadAttachment(apiKey, file.id, blob, file.name, file.isImage)
}

/** 用会话里的最新消息替换请求快照：重传前会重置附件的 serverId，快照必须跟着更新 */
const refreshRequest = (sessionId: string, request: Request): Request => {
  const session = getSession(sessionId)
  if (!session) {
    return request
  }
  const byId = new Map(session.messages.map((message) => [message.id, message]))
  const pick = <T extends Message>(message: T): T =>
    (byId.get(message.id) as T | undefined) ?? message
  return {
    history: request.history.map(pick),
    question: pick(request.question),
    prefix: request.prefix,
  }
}

/**
 * 发送前补齐附件的 serverId。
 * - 本轮提问的附件并行补齐，任一失败则整体失败，已成功的照常写回，重试时复用成功结果；
 * - 历史轮次（仅进入上下文的）中没有 serverId 的附件，多为导入的图片：从最新的消息往前逐张补传，
 *   失败静默跳过，该附件不进入本次请求，下次发送时再试。
 */
const prepareFiles = async (sessionId: string, request: Request, signal: AbortSignal) => {
  const epoch = historyEpoch
  // 服务端判定 file_id 失效时会清掉会话里的 serverId，先用最新消息替换请求快照，
  // 否则快照里仍是旧 id，补传会直接复用它。
  request = refreshRequest(sessionId, request)
  const apiKey = useSettings.getState().apiKey ?? ''
  const serverIds = new Map<string, string>()
  // 停止生成立即生效；上传本身不取消（输入框与其他消息可能共用同一任务），完成后照常写回 serverId
  const aborted = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  })
  const uploads = Promise.allSettled(
    request.question.files.map(async (file) => {
      const serverId = await ensureServerId(apiKey, file)
      if (serverId) {
        serverIds.set(file.id, serverId)
      }
    })
  )
  void uploads.then(() => {
    if (epoch === historyEpoch) {
      saveServerIds(sessionId, serverIds)
    }
  })
  const results = await Promise.race([uploads, aborted])
  const failed = results.find((result) => result.status === 'rejected')
  if (failed) {
    throw failed.reason
  }

  const pending = new Map<string, FileAttachment>()
  for (const [user] of [...getContextRounds(request.history)].reverse()) {
    for (const file of user.files) {
      if (!file.serverId && !serverIds.has(file.id) && !pending.has(file.id)) {
        pending.set(file.id, file)
      }
    }
  }
  for (const file of pending.values()) {
    signal.throwIfAborted()
    try {
      const serverId = await Promise.race([ensureServerId(apiKey, file), aborted])
      if (serverId) {
        serverIds.set(file.id, serverId)
        saveServerIds(sessionId, new Map([[file.id, serverId]]))
      }
    } catch {
      signal.throwIfAborted()
    }
  }

  // 用补齐后的会话重新取历史与提问，保证请求里都是 serverId
  const session = getSession(sessionId)
  const resolve = <T extends Message>(message: T): T =>
    (session?.messages.find((m) => m.id === message.id) as T | undefined) ?? message
  return {
    history: request.history.map(resolve),
    question: resolve(request.question),
    prefix: request.prefix,
  }
}

/** 本次请求实际会用到的服务端 file_id */
const collectServerFileIds = (request: Request): Set<string> => {
  const ids = new Set<string>()
  const add = (files: FileAttachment[]) => {
    for (const file of files) {
      if (file.serverId) {
        ids.add(file.serverId)
      }
    }
  }
  add(request.question.files)
  for (const [user] of getContextRounds(request.history)) {
    add(user.files)
  }
  return ids
}

/**
 * 服务端判定 file_id 失效时，清掉对应附件的 serverId 并丢弃旧的上传任务，
 * 下一次补齐会重新读取本地原件上传。报错里点名了 file_id 就只重置这些，
 * 没点名（如 invalid file_id）则重置本次请求用到的全部附件。
 */
const reuploadInvalidatedFiles = (sessionId: string, request: Request, error: unknown): boolean => {
  if (!(error instanceof ApiError) || !getFileErrorCode(error)) {
    return false
  }
  const mentioned = extractFileIds(error.message)
  // 重试时原始快照里还是上一轮已被清掉的 serverId，先换成会话里的最新消息
  const targets =
    mentioned.length > 0
      ? new Set(mentioned)
      : collectServerFileIds(refreshRequest(sessionId, request))
  const session = getSession(sessionId)
  if (targets.size === 0 || !session) {
    return false
  }
  const localIds: string[] = []
  const messages = session.messages.map((message) => {
    if (message.role !== 'user') {
      return message
    }
    let changed = false
    const files = message.files.map((file) => {
      if (!file.serverId || !targets.has(file.serverId)) {
        return file
      }
      localIds.push(file.id)
      changed = true
      return { ...file, serverId: null }
    })
    return changed ? { ...message, files } : message
  })
  if (localIds.length === 0) {
    return false
  }
  updateSession(sessionId, (current) => ({ ...current, messages }))
  // 上传任务里可能还留着同一个失效的 serverId，清掉后 ensureServerId 才会重新上传
  localIds.forEach(cancelUpload)
  persist(sessionId)
  return true
}

/** 重传前的退避等待；停止生成时立即返回，由调用方按已停止收尾 */
const waitForRetry = (attempt: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    function onAbort() {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(
      () => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      },
      FILE_RETRY_BASE_DELAY * 2 ** attempt
    )
    signal.addEventListener('abort', onAbort, { once: true })
  })

/**
 * 请求并消费流：先补齐附件的 serverId，再发请求；流式增量按动画帧刷新内存，完成、失败或停止后落盘。
 * 补传失败时回复记为 upload 错误，可重试。
 * 服务端判定 file_id 失效时重新补传后重发，退避重试且次数有上限，超过则按原始报错收尾。
 */
const streamReply = async (
  sessionId: string,
  initial: AssistantMessage,
  request: Request,
  laneRootId: string | null = null,
) => {
  const controller = new AbortController()
  // 生成任务按 lane 建键：同会话的多条追问各自跑，互不覆盖也不互相阻塞。
  const key = streamKeyOf(sessionId, laneRootId)
  // 真机反馈③：追问分支（question 带 ask）即使会话已有标题也申请——
  // 生成的 title 落该轮追问的 ask.title，引子卡展示与标题行同源。
  const askTitleFor = request.question.ask ? request.question.id : null
  if (!getSession(sessionId)?.title || askTitleFor !== null) {
    titleRequests.set(controller, askTitleFor)
  }
  set((state) => ({ streaming: { ...state.streaming, [key]: controller } }))
  let reply = initial
  let frame = 0
  const flush = () => {
    cancelAnimationFrame(frame)
    frame = 0
    updateReply(sessionId, reply)
  }
  streamFlushes.set(key, { sessionId, flush })
  // 任务 id 就是这条回复的消息 id（服务端据此记账），停止生成时按 lane 取回
  streamTasks.set(key, reply.id)

  try {
    for (let attempt = 0; ; attempt += 1) {
      /** 附件补齐前出错属于上传失败，请求还没有发出 */
      let preparing = true
      let receivedContent = false
      try {
        const prepared = await prepareFiles(sessionId, request, controller.signal)
        preparing = false
        // 附件就绪后获取本轮信息；续写沿用原回答快照，重新生成的快照独立保存。
        const latestReminder = prepared.prefix
          ? prepared.prefix.latestReminder
          : createLatestReminder(useSettings.getState())
        reply = { ...reply, latestReminder }
        updateReply(sessionId, reply)
        persist(sessionId)
        const messages = toRequestMessages(
          prepared.history,
          prepared.question,
          prepared.prefix,
          initial.thinking ?? false,
          latestReminder
        )
        const events = streamMessage(
          useSettings.getState().apiKey ?? '',
          {
            model: initial.model ?? MODEL,
            system: SYSTEM_PROMPT,
            messages,
            thinking: { type: initial.thinking ? 'enabled' : 'disabled' },
            safety_check: SAFETY_CHECK,
            tools: serverTools(initial.search ?? false),
            ...(titleRequests.has(controller) ? { title: { enabled: true } } : {}),
          },
          controller.signal,
          // 任务 id 就是回复消息 id：它随会话落盘，刷新后凭它重新订阅
          reply.id,
          // 任务开始前的块数（续写时是已有答案的块数），刷新重连据此刻回起点
          reply.blocks.length
        )
        const blockIndexes = new Map<number, number>()
        for await (const event of events) {
          receivedContent ||= event.type === 'content_block_start'
          if (
            event.type === 'message_delta' &&
            (event.delta.stop_reason === 'end_turn' || event.delta.stop_reason === 'max_tokens') &&
            event.delta.title?.trim() &&
            titleRequests.has(controller) &&
            !controller.signal.aborted &&
            !get().importingHistory
          ) {
            const title = event.delta.title.trim()
            const askTitleFor = titleRequests.get(controller)
            if (askTitleFor) {
              // 追问标题：写分支根 user 消息的 ask.title（不动会话标题）
              updateSession(sessionId, (session) => ({
                ...session,
                messages: session.messages.map((m) =>
                  m.id === askTitleFor && m.role === 'user' && m.ask && !m.ask.title
                    ? { ...m, ask: { ...m.ask, title } }
                    : m
                ),
              }))
            } else {
              updateSession(sessionId, (session) => (session.title ? session : { ...session, title }))
            }
            titleRequests.delete(controller)
          }
          reply = applyEvent(reply, event, Date.now(), blockIndexes)
          if (document.visibilityState === 'hidden') {
            flush()
          } else {
            frame ||= requestAnimationFrame(flush)
          }
        }
        reply = settleReply(reply, 'done', Date.now())
        break
      } catch (error) {
        if (controller.signal.aborted) {
          reply = settleReply(reply, 'stopped', Date.now())
          break
        }
        if (preparing) {
          reply = settleReply(reply, 'error', Date.now(), {
            kind: 'upload',
            message: '',
            localMessage: describeUploadError(error),
            retryable: isRetryableApiError(error),
          })
          break
        }
        // 附件失效：重新补传后重发。收到过内容块（含丢弃的客户端工具）后不自动重发。
        if (
          attempt < FILE_RETRY_LIMIT &&
          !receivedContent &&
          reuploadInvalidatedFiles(sessionId, request, error)
        ) {
          await waitForRetry(attempt, controller.signal)
          if (controller.signal.aborted) {
            reply = settleReply(reply, 'stopped', Date.now())
            break
          }
          continue
        }
        if (error instanceof ApiError && error.kind === 'interrupted' && reply.stopReason) {
          // 已收到 message_delta 的结束原因，只是缺了结尾的 message_stop
          reply = settleReply(reply, 'done', Date.now())
        } else if (error instanceof ApiError) {
          reply = settleReply(reply, 'error', Date.now(), {
            kind: error.kind,
            message: error.message,
            status: error.status,
            localMessage: error.localMessage,
          })
        } else {
          reply = settleReply(reply, 'error', Date.now(), {
            kind: 'protocol',
            message: error instanceof Error ? error.message : String(error),
          })
        }
        break
      }
    }
  } finally {
    titleRequests.delete(controller)
    streamFlushes.delete(key)
    streamTasks.delete(key)
    cancelAnimationFrame(frame)
    updateReply(sessionId, reply)
    set((state) => ({
      streaming: Object.fromEntries(
        Object.entries(state.streaming).filter(([id]) => id !== key)
      ),
    }))
    persist(sessionId)
  }
}
