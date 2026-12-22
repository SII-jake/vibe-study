/**
 * 会话多端同步（vibe-study：chat-demo 基座接入 /api/nodes 协议）。
 *
 * 映射策略：demo 的 Session 本身是 JSON 可序列化，直接作为 nodes 数组的元素
 * 进出同步——不强套旧 LearnNode 的 title/pathMessages 概念（那已经退役）。
 * 协议不变：baseVersion 乐观锁；远端版本更高采纳、同 id 按 updatedAt 取新。
 * 附件原件（Session.files 的 Blob）不进此通道——那是 demo 始终本地的边界，
 * 多设备的附件同步需要单独的 blob 通道，本次不做。
 *
 * 三处多端一致性缺陷修复（真机反馈 2026-11-22：网页版与手机版没完全同步）：
 * 1) 409 冲突后 baseVersion 不前进，之后每次推送都撞同一个冲突且静默失败 →
 *    冲突时前进基准、并入远端、立即重推一次（自愈）。
 * 2) 删除只删本地，远端还在 → 下次启动又复活。用 deletedIds 集合做墓碑，
 *    合并与启动对齐都按它过滤；推送时存活列表已不含被删项，远端随之清理。
 * 3) 只在启动拉一次，另一端改了看不到 → pullSummaries() 供运行期（切回标签页/
 *    窗口聚焦）增量拉取，本地较新的同名会话不被覆盖。
 */
import type { Session, SessionSummary } from './types.js'
import {
  markPendingDetails,
  markPendingPush,
  markPushFailure,
  markPushing,
  markSynced,
} from './syncStatus.js'

/** 允许测试注入签名与 Node fetch 对齐的实现。 */
export type SyncFetch = (input: string, init?: RequestInit) => Promise<Response>

/** 同步乐观锁的本地基准（启动时与远端对齐后维护在这里）。 */
let baseVersion = 0
let pushTimer: ReturnType<typeof setTimeout> | null = null
let uploadChain: Promise<unknown> = Promise.resolve()
/** 尚未触发的防抖任务（flushPush 可直接提前执行它，让测试与切页前冲刷可控）。 */
let pendingTask: { sessions: Session[]; fetchImpl: SyncFetch } | null = null
/**
 * 拉取并发守卫：同一时刻只允许一个整棵拉取在飞，重复触发复用同一个 Promise。
 * 2026-11-22 实测：整库快照 2.24 MB、公网约 180 KB/s，一次拉取要 10.9~12.3 秒；
 * 切回标签页与窗口聚焦都会调用 pullSummaries，没有守卫时来回切几次就堆起多个
 * 2.24 MB 传输，主线程被占满，新的 css/js 请求只能排在后面等——观感就是
 * "这个 css 一直卡死"。守卫不缓存结果：完成后清空，下次触发照常重新请求。
 */
let pullInFlight: Promise<{ summaries: RemoteSummary[]; version: number } | null> | null = null

/**
 * 本地已删除会话的墓碑集合：远端若还留着这些 id，合并时一律忽略，
 * 避免「删掉的会话被别的设备/下次启动的整棵快照又拉回来」。
 * 必须落盘：只在内存里的话，离线删除后刷新页面墓碑就丢了，远端那份会复活。
 */
const DELETED_IDS_KEY = 'chat-demo:deleted-sessions'
/** 墓碑上限：个人自用规模远小于此，超出按插入序丢最旧的，防止无限增长。 */
const DELETED_IDS_LIMIT = 500

const readDeletedIds = (): string[] => {
  try {
    const raw = localStorage.getItem(DELETED_IDS_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

const persistDeletedIds = (ids: Set<string>) => {
  try {
    localStorage.setItem(DELETED_IDS_KEY, JSON.stringify([...ids].slice(-DELETED_IDS_LIMIT)))
  } catch {
    // 存储不可用时只在内存中生效（本次会话内仍然有效）
  }
}

const deletedIds = new Set<string>(readDeletedIds())

export const getSyncBaseVersion = () => baseVersion

/** 标记本地删除：后续合并/对齐都跳过这些 id。 */
export const markSessionDeleted = (id: string) => {
  deletedIds.add(id)
  persistDeletedIds(deletedIds)
}

/** 测试与「清空历史」用：清掉墓碑（全量替换后旧 id 不再有意义）。 */
export const clearDeletedSessions = () => {
  deletedIds.clear()
  persistDeletedIds(deletedIds)
}

/**
 * 增量导入补回来的会话：从墓碑里移除这些 id。
 * 不删的话，合并与推送会把它们当「已删除」再过滤掉——本地看得到、别的设备永远看不到。
 */
export const unmarkSessionDeleted = (ids: Iterable<string>) => {
  let changed = false
  for (const id of ids) {
    if (deletedIds.delete(id)) changed = true
  }
  if (changed) persistDeletedIds(deletedIds)
}

/** 当前墓碑快照（只读副本，供合并调用方传入）。 */
export const getDeletedSessionIds = (): ReadonlySet<string> => deletedIds

const isSessionShape = (value: unknown): value is Session => {
  const s = value as Partial<Session> | null
  return (
    typeof s === 'object' &&
    s !== null &&
    typeof s.id === 'string' &&
    typeof s.title === 'string' &&
    typeof s.updatedAt === 'number' &&
    Array.isArray(s.messages)
  )
}

/** 服务端列表同步返回的摘要：会话列表元数据 + 标签计数（无消息正文）。 */
export type RemoteSummary = SessionSummary & { taggedMessageCount?: number }

const isSummaryShape = (value: unknown): value is RemoteSummary => {
  const s = value as Partial<RemoteSummary> | null
  return (
    typeof s === 'object' &&
    s !== null &&
    typeof s.id === 'string' &&
    s.id !== '' &&
    typeof s.title === 'string' &&
    typeof s.createdAt === 'number' &&
    typeof s.updatedAt === 'number' &&
    (s.tags === undefined ||
      (Array.isArray(s.tags) && s.tags.every((tag) => typeof tag === 'string'))) &&
    (s.taggedMessageCount === undefined || Number.isInteger(s.taggedMessageCount))
  )
}

/** Session[] → /api/nodes 通用 JSON 数组：每个会话是数组里的独立元素。 */
export const sessionsToNodes = (sessions: Session[]): unknown[] => sessions

/** /api/nodes 数组 → Session[]：过滤出健康会话形状，其他元素丢弃。 */
export const nodesToSessions = (nodes: unknown[]): Session[] =>
  Array.isArray(nodes) ? nodes.filter(isSessionShape) : []

/** 最近一次推送失败的原因（B：失败不再静默）。成功推送后清空。 */
export type SyncFailure = {
  /** too-large = 服务端 413；network = 连接层失败；http = 其它非 2xx */
  reason: 'too-large' | 'network' | 'http' | 'malformed'
  status?: number
  size?: number
  limit?: number
}

let lastSyncFailure: SyncFailure | null = null

export const getLastSyncFailure = (): SyncFailure | null => lastSyncFailure

/** 失败状态变化通知（store 注册后接到界面横幅；纯浏览器环境无副作用） */
let failureListener: ((failure: SyncFailure | null) => void) | null = null

export const setSyncFailureListener = (
  listener: ((failure: SyncFailure | null) => void) | null,
) => {
  failureListener = listener
}

/**
 * 记录并暴露推送失败：修复前一律 `return null` 静默吞掉，远端 "H3多模态推理优化"
 * 会话写入撞 1MB 上限后没有任何痕迹，两端因此长期不一致（真机反馈 2026-11-22）。
 */
function failPush(failure: SyncFailure): null {
  lastSyncFailure = failure
  markPushFailure(failure.reason)
  console.warn('[sync] 会话推送失败', failure)
  failureListener?.(failure)
  return null
}

/**
 * 本地变更 → 全量推送到服务端。失败（网络/非 2xx）不抛，返回 null；
 * 409 冲突返回最新版本号与远端会话，由调用方合并后重推。
 */
/** 超过该体积的推送体用 gzip 上传：导入大量历史后整棵快照会超出服务端 32MB 上限。 */
const GZIP_PUSH_MIN_BYTES = 512 * 1024

/** 大 payload 用 gzip 压缩（带 Content-Encoding: gzip）；不支持压缩或失败时退回明文。 */
const encodePushBody = async (
  payload: string,
): Promise<{ body: string | ArrayBuffer; headers: Record<string, string> }> => {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (payload.length < GZIP_PUSH_MIN_BYTES || typeof CompressionStream === 'undefined') {
    return { body: payload, headers }
  }
  try {
    const stream = new Blob([payload]).stream().pipeThrough(new CompressionStream('gzip'))
    const compressed = await new Response(stream).arrayBuffer()
    return { body: compressed, headers: { ...headers, 'Content-Encoding': 'gzip' } }
  } catch {
    return { body: payload, headers }
  }
}

export async function pushSessions(
  { baseVersion: base, sessions }: { baseVersion: number; sessions: Session[] },
  fetchImpl: SyncFetch,
): Promise<{ ok: true; version: number } | { ok: false; version: number; sessions: Session[] } | null> {
  let response: Response
  const payload = JSON.stringify({ baseVersion: base, nodes: sessionsToNodes(sessions) })
  const encoded = await encodePushBody(payload)
  try {
    response = await fetchImpl('/api/nodes', {
      method: 'PUT',
      headers: encoded.headers,
      body: encoded.body,
    })
  } catch {
    return failPush({ reason: 'network', size: payload.length })
  }
  if (response.status === 413) {
    const body = (await response.json().catch(() => null)) as
      | { limit?: number; size?: number }
      | null
    return failPush({
      reason: 'too-large',
      status: 413,
      size: body?.size ?? payload.length,
      limit: body?.limit,
    })
  }
  if (response.status === 409) {
    const body = (await response.json().catch(() => null)) as { version?: number; nodes?: unknown[] } | null
    if (!body || typeof body.version !== 'number') return failPush({ reason: 'malformed', status: 409 })
    return { ok: false, version: body.version, sessions: nodesToSessions(body.nodes ?? []) }
  }
  if (!response.ok) return failPush({ reason: 'http', status: response.status })
  const body = (await response.json().catch(() => null)) as { version?: number } | null
  if (!body || typeof body.version !== 'number') return failPush({ reason: 'malformed', status: response.status })
  lastSyncFailure = null
  markPushFailure(null)
  markSynced()
  failureListener?.(null)
  return { ok: true, version: body.version }
}

/**
 * 列表同步：拉服务端会话摘要（轻量字段，不含消息正文）。
 * 同一时刻只允许一个拉取在飞，重复触发复用同一个 Promise（切回标签页/聚焦会连发）。
 */
export async function pullSummaries(
  { deletedIds: deletedIdsOverride = deletedIds }: { deletedIds?: ReadonlySet<string> } = {},
  fetchImpl: SyncFetch = fetch,
): Promise<{ summaries: RemoteSummary[]; version: number } | null> {
  if (pullInFlight) return pullInFlight
  pullInFlight = (async () => {
    let response: Response
    try {
      response = await fetchImpl('/api/nodes')
    } catch {
      return null
    }
    if (!response.ok) return null
    const body = (await response.json().catch(() => null)) as
      | { version?: number; summaries?: unknown[] }
      | null
    if (!body || typeof body.version !== 'number') return null
    const summaries = (Array.isArray(body.summaries) ? body.summaries : [])
      .filter(isSummaryShape)
      .filter((summary) => !deletedIdsOverride.has(summary.id))
    baseVersion = body.version
    return { summaries, version: body.version }
  })()
  try {
    return await pullInFlight
  } finally {
    // 失败也要清空：否则一次网络抖动会把后续拉取永久锁死。
    pullInFlight = null
  }
}

/** 会话详情：按 id 拉单个会话完整内容（摘要显示远端更新或本地缺失时调用）。 */
export async function fetchSessionDetail(
  id: string,
  fetchImpl: SyncFetch = fetch,
): Promise<Session | null> {
  let response: Response
  try {
    response = await fetchImpl(`/api/nodes/${encodeURIComponent(id)}`)
  } catch {
    return null
  }
  if (!response.ok) return null
  const body = (await response.json().catch(() => null)) as { node?: unknown } | null
  return isSessionShape(body?.node) ? body.node : null
}

/**
 * 同一会话合并：内容按 updatedAt 取新（同刻远端优先）；标签独立于消息内容，
 * 较新一侧没有标签而另一侧有时沿用另一侧的（服务端夜间打标签不会被本地旧推送抹掉）。
 */
const mergeSession = (local: Session, remote: Session): Session => {
  const newer = remote.updatedAt >= local.updatedAt ? remote : local
  const older = newer === remote ? local : remote
  const newerHasTags = Array.isArray(newer.tags) && newer.tags.length > 0
  const olderHasTags = Array.isArray(older.tags) && older.tags.length > 0
  if (newerHasTags || !olderHasTags) return newer
  return { ...newer, tags: older.tags, taggedMessageCount: older.taggedMessageCount }
}

/**
 * 会话合并：同 id 按 updatedAt 取新（标签按 mergeSession 规则保留）；一方独有直接保留。
 * deletedIds 里的 id 一律丢弃（墓碑优先于远端快照）。
 */
export function mergeSessions(
  local: Session[],
  remote: Session[],
  deletedIds: ReadonlySet<string> = new Set(),
): Session[] {
  const merged = new Map<string, Session>()
  for (const s of local) merged.set(s.id, s)
  for (const s of remote) {
    if (deletedIds.has(s.id)) continue
    const existing = merged.get(s.id)
    merged.set(s.id, existing ? mergeSession(existing, s) : s)
  }
  for (const id of deletedIds) merged.delete(id)
  return [...merged.values()]
}

/**
 * 摘要同步后本地仍缺详情（按需拉取中）的数量：>0 时暂缓整棵推送，
 * 否则本地还不全的快照会把服务端已有而本地未拉到的会话抹掉。
 */
let pendingRemoteDetailCount = 0
let pushDeferred = false

export const setPendingRemoteDetailCount = (count: number) => {
  pendingRemoteDetailCount = Math.max(0, count)
  markPendingDetails(pendingRemoteDetailCount)
}

/** 取走「期间有推送被暂缓」的标记（补齐后调用方据此补推一次） */
export const consumeDeferredPush = (): boolean => {
  const deferred = pushDeferred
  pushDeferred = false
  return deferred
}

/** 执行一次推送（含 409 自愈重推）；返回是否最终成功。 */
async function runPush(sessions: Session[], fetchImpl: SyncFetch): Promise<boolean> {
  if (pendingRemoteDetailCount > 0) {
    pushDeferred = true
    markPendingPush(true)
    return false
  }
  markPendingPush(false)
  markPushing(true)
  try {
    const pending = mergeSessions(sessions, [], deletedIds)
    const first = await pushSessions({ baseVersion, sessions: pending }, fetchImpl)
    if (!first) return false
    if (first.ok) {
      baseVersion = first.version
      return true
    }
    // 冲突自愈：基准前移到远端版本，把远端会话并入（本地较新者胜），再推一次。
    baseVersion = first.version
    const healed = mergeSessions(pending, first.sessions, deletedIds)
    const retry = await pushSessions({ baseVersion, sessions: healed }, fetchImpl)
    if (retry?.ok) {
      baseVersion = retry.version
      return true
    }
    return false
  } finally {
    markPushing(false)
  }
}

/**
 * 变更防抖推送（store.persist 挂点）：合并短时间内的多次修改成一次全量上传。
 * 同一时刻只保留一条上传链；409 冲突时前进基准、并入远端、立即重推一次
 * （修复前：冲突被丢弃，baseVersion 不前进，之后每次推送都撞同一冲突）。
 */
export function schedulePush(sessions: Session[], fetchImpl: SyncFetch, debounceMs = 1500) {
  if (pushTimer) clearTimeout(pushTimer)
  pendingTask = { sessions, fetchImpl }
  markPendingPush(true)
  pushTimer = setTimeout(() => {
    pushTimer = null
    const task = pendingTask
    pendingTask = null
    if (!task) return
    uploadChain = uploadChain.then(() => runPush(task.sessions, task.fetchImpl))
  }, debounceMs)
}

/** 立即把本地整棵快照推给服务端（不等防抖；手动打标签前确保服务端拿到最新会话）。 */
export const pushSessionsNow = (sessions: Session[], fetchImpl: SyncFetch = fetch): Promise<boolean> =>
  runPush(sessions, fetchImpl)

/** 立即执行尚未触发的防抖推送，并等待所有在飞的推送上链完成（测试/切页前冲刷）。 */
export const flushPush = async (): Promise<void> => {
  if (pendingTask) {
    if (pushTimer) {
      clearTimeout(pushTimer)
      pushTimer = null
    }
    const task = pendingTask
    pendingTask = null
    uploadChain = uploadChain.then(() => runPush(task.sessions, task.fetchImpl))
  }
  await uploadChain
}
