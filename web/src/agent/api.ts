/**
 * 实验区的 HTTP 客户端：全部打本服务的 /api/agent/*。
 *
 * 手机不直连 Synergy：4091 只绑回环，公网唯一入口是 8787 的白名单转发。
 * 这里因此只认相对路径，不引入第二套上游地址配置。
 */
import type { AgentAsset, MessagePartInput } from './attachments.js'
import type {
  AgentConnection,
  AgentInboxItem,
  AgentProject,
  AgentRecentResult,
  AgentSessionStatusMap,
  AgentSessionSummary,
  PermissionRequest,
  QuestionRequest,
} from './types.js'

/** 统一取错误正文：转发层与 Synergy 都回 { error }。 */
async function readError(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: unknown }
    if (typeof body.error === 'string' && body.error !== '') return body.error
  } catch {
    /* 非 JSON 响应，落回状态码 */
  }
  return `请求失败（${response.status}）`
}

/**
 * 当前连接：请求头里带 X-Study-Conn，服务端据此选后端。
 *
 * 放模块级变量而不是 store：api 是纯函数层，反向依赖 store 会成环。
 * 切换连接时由 store 调 setActiveConn 同步。
 */
let activeConn = ''
export const setActiveConn = (id: string) => {
  activeConn = id
}

/**
 * 绕开 requestJson 的裸 fetch（SSE、命令、摘要）也要带上连接头。
 *
 * 事件流曾经只带 Accept：请求永远打到默认连接，scopeID 却是别的后端的，
 * 上游直接 404（用户 2026-12-05：GPU4090 会话打不开，事件流 404）。
 */
export const activeConnHeaders = (): Record<string, string> =>
  activeConn !== '' ? { 'X-Study-Conn': activeConn } : {}

/** 给 `<img src>` 这类浏览器直接发起的请求用：URL 上带连接，没法带自定义头。 */
export const getActiveConn = (): string => activeConn

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers)
  if (activeConn !== '') headers.set('X-Study-Conn', activeConn)
  const response = await fetch(path, { ...init, headers })
  if (!response.ok) throw new Error(await readError(response))
  return (await response.json()) as T
}

/** 连接列表：前端切换后端用。 */
export const listConnections = (): Promise<AgentConnection[]> =>
  requestJson<AgentConnection[]>('/api/connections')

/** 项目列表（上游 /scope）。 */
export const listProjects = (): Promise<AgentProject[]> =>
  requestJson<AgentProject[]>('/api/agent/projects')

/**
 * 跨项目最近会话，条数由服务端夹取上限。
 *
 * 走 /global/recent（不是 /global/session）：只有它每条带 completionNotice，
 * 侧栏才能标出"哪个会话跑完了"。
 */
export const listRecent = async (limit = 10): Promise<AgentRecentResult> => {
  const body = await requestJson<Partial<AgentRecentResult>>(`/api/agent/recent?limit=${limit}`)
  return { items: body.items ?? [], unreadCompletionCount: body.unreadCompletionCount ?? 0 }
}

/**
 * 跨项目会话状态表。
 *
 * 返回的是 Record，不是数组；缺失键即空闲。
 */
export const listSessionStatus = (): Promise<AgentSessionStatusMap> =>
  requestJson<AgentSessionStatusMap>('/api/agent/status')

/** 清掉某个会话的「跑完了」未读角标（打开会话时的自然动作）。 */
export const clearCompletionNotice = (sessionID: string, scopeID: string): Promise<void> =>
  requestJson<void>(
    `/api/agent/sessions/${encodeURIComponent(sessionID)}?scopeID=${encodeURIComponent(scopeID)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ completionNotice: { unread: false } }),
    },
  )

/** 某项目下的会话列表。 */
export const listSessions = async (scopeID: string): Promise<AgentSessionSummary[]> => {
  const body = await requestJson<{ data?: AgentSessionSummary[] }>(
    `/api/agent/sessions?scopeID=${encodeURIComponent(scopeID)}`,
  )
  return body.data ?? []
}

/**
 * 跨项目搜索会话（输入框 @ 引用用）。
 *
 * 上游按标题模糊匹配；空搜索词时退化成「最近更新的会话」，
 * 正好给 @ 菜单做默认候选。
 */
export const searchSessions = async (
  search: string,
  limit = 10,
): Promise<AgentSessionSummary[]> => {
  const params = new URLSearchParams({ limit: String(limit) })
  const needle = search.trim()
  if (needle !== '') params.set('search', needle)
  const body = await requestJson<{ items?: AgentSessionSummary[] }>(
    `/api/agent/sessions-search?${params.toString()}`,
  )
  return Array.isArray(body.items) ? body.items : []
}


/**
 * 单会话详情。
 *
 * 当前模型只能从这里拿：列表接口（/session、/global/session）要么字段不全，
 * 要么干脆不返回 modelSelection，界面就会一直显示不出用的是哪个模型。
 */
export const getSession = (sessionID: string, scopeID: string): Promise<AgentSessionSummary> =>
  requestJson<AgentSessionSummary>(
    `/api/agent/sessions/${encodeURIComponent(sessionID)}?scopeID=${encodeURIComponent(scopeID)}`,
  )

/** 新建会话：可带权限档位；不带时服务端按 full_access 处理。 */
export const createSession = (
  scopeID: string,
  title?: string,
  controlProfile?: string,
): Promise<{ id: string }> =>
  requestJson<{ id: string }>(`/api/agent/sessions?scopeID=${encodeURIComponent(scopeID)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...(title ? { title } : {}),
      ...(controlProfile ? { controlProfile } : {}),
    }),
  })

/**
 * 历史消息（含 parts）。
 *
 * 必须带 limit：单个会话动辄上百条消息、实测一次可达 2.4 MB，全量拉取会直接
 * 卡住手机。上游按 limit 返回最近的若干条，首屏够看即可。
 */
export const MESSAGE_PAGE_SIZE = 30

export const listMessages = (
  sessionID: string,
  scopeID: string,
  limit = MESSAGE_PAGE_SIZE,
): Promise<{ info?: { id?: string }; parts?: unknown[] }[]> =>
  requestJson(
    `/api/agent/sessions/${encodeURIComponent(sessionID)}/messages?scopeID=${encodeURIComponent(scopeID)}&limit=${limit}`,
  )

/** 发消息：走 /input，立即返回 started 或 queued（queued 时带排队项）。 */
export const sendMessage = (
  sessionID: string,
  scopeID: string,
  parts: MessagePartInput[],
  agent?: string,
): Promise<{ status: string; messageID?: string; item?: AgentInboxItem }> =>
  requestJson(`/api/agent/sessions/${encodeURIComponent(sessionID)}/messages?scopeID=${encodeURIComponent(scopeID)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    // agent 是每条消息级的（上游 /input 的 agent 字段），不是会话级：
    // 同一个会话里换 agent 只影响下一条消息
    body: JSON.stringify({ parts, ...(agent ? { agent } : {}) }),
  })

/**
 * 上传附件，返回上游资产信息。
 *
 * 走 multipart：文件二进制不能塞进 JSON（base64 会膨胀 33% 且上游只收 multipart）。
 */
export const uploadAsset = async (scopeID: string, file: File): Promise<AgentAsset> => {
  const form = new FormData()
  form.append('file', file, file.name)
  const params = new URLSearchParams({ scopeID })
  return requestJson<AgentAsset>(`/api/agent/assets?${params.toString()}`, {
    method: 'POST',
    body: form,
  })
}

/** 停止生成。 */
/**
 * 回退：从 cutMessageID 那条消息开始，把这条及之后从有效历史里摘掉。
 *
 * 上游 rollback 要求会话空闲；只写一条历史事件，不动工作区文件。
 */
export const rollbackSession = (
  sessionID: string,
  scopeID: string,
  body: { cutMessageID?: string; numTurns?: number },
): Promise<unknown> =>
  requestJson(
    `/api/agent/sessions/${encodeURIComponent(sessionID)}/rollback?scopeID=${encodeURIComponent(scopeID)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
  )

export const abortSession = (sessionID: string, scopeID: string): Promise<unknown> =>
  requestJson(
    `/api/agent/sessions/${encodeURIComponent(sessionID)}/abort?scopeID=${encodeURIComponent(scopeID)}`,
    { method: 'POST' },
  )

/** 可选模型：服务端只会返回已连接的 provider（全量目录有 1200 个，没法选）。 */
export type AgentModelOption = {
  providerID: string
  modelID: string
  name: string
}

export const listModels = async (scopeID: string, query = ''): Promise<AgentModelOption[]> => {
  const params = new URLSearchParams({ scopeID })
  if (query !== '') params.set('query', query)
  const body = await requestJson<{
    models?: { providerID?: string; model?: { id?: string; name?: string } }[]
  }>(`/api/agent/models?${params.toString()}`)
  return (body.models ?? [])
    .map((item) => ({
      providerID: item.providerID ?? '',
      modelID: item.model?.id ?? '',
      name: item.model?.name || item.model?.id || '',
    }))
    .filter((item) => item.providerID !== '' && item.modelID !== '')
}

/** 切换当前会话的模型。 */
export const setSessionModel = (
  sessionID: string,
  scopeID: string,
  model: { providerID: string; modelID: string },
): Promise<unknown> =>
  requestJson(
    `/api/agent/sessions/${encodeURIComponent(sessionID)}/model?scopeID=${encodeURIComponent(scopeID)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model }),
    },
  )

/** 一条可用的斜杠命令（上游 /command 的精简结果）。 */
export type AgentCommand = { name: string; description: string }

/**
 * 可用命令清单。
 *
 * 按项目取：上游把内置命令与项目 .synergy/command 合在一起给，
 * 所以清单会随打开的项目变，不能缓存成全局常量。
 */
export const listCommands = async (scopeID: string): Promise<AgentCommand[]> => {
  const payload = await requestJson<unknown>(`/api/agent/commands?scopeID=${encodeURIComponent(scopeID)}`)
  // 上游异常或代理出错可能回 null/对象，不能直接当数组用
  if (!Array.isArray(payload)) return []
  return payload.flatMap((item) => {
    const record = (typeof item === 'object' && item !== null ? item : {}) as {
      name?: unknown
      description?: unknown
    }
    if (typeof record.name !== 'string' || record.name === '') return []
    return [
      {
        name: record.name,
        description: typeof record.description === 'string' ? record.description : '',
      },
    ]
  })
}

/**
 * 压缩会话历史（对应输入框的 /compact）。
 *
 * 它不是注册命令，上游 ACP 层同样是特事特办直接调 summarize，
 * 所以走独立接口，并且必须带会话当前模型——上游靠它跑这次压缩。
 */
export const summarizeSession = async (
  sessionID: string,
  scopeID: string,
  model: { providerID: string; modelID: string },
): Promise<void> => {
  const response = await fetch(
    `/api/agent/sessions/${encodeURIComponent(sessionID)}/summarize?scopeID=${encodeURIComponent(scopeID)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...activeConnHeaders() },
      body: JSON.stringify({ model }),
    },
  )
  if (!response.ok) throw new Error(await readError(response))
}

/**
 * 执行一条命令。
 *
 * 上游回 204 且没有正文（真正执行是异步的，结果走 SSE），所以这里不解析 JSON，
 * 只判状态码——套 requestJson 会在空体上抛"请求失败"。
 */
export const runCommand = async (
  sessionID: string,
  scopeID: string,
  command: string,
  args: string,
): Promise<void> => {
  const response = await fetch(
    `/api/agent/sessions/${encodeURIComponent(sessionID)}/command?scopeID=${encodeURIComponent(scopeID)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...activeConnHeaders() },
      body: JSON.stringify({ command, arguments: args }),
    },
  )
  if (!response.ok) throw new Error(await readError(response))
}

/** 读工作区文件：正文里的相对链接靠它取内容。 */
export const readWorkspaceFile = (
  scopeID: string,
  workspace: { id: string; generation: number },
  path: string,
): Promise<unknown> => {
  const params = new URLSearchParams({
    scopeID,
    workspaceID: workspace.id,
    workspaceGeneration: String(workspace.generation),
    path,
  })
  return requestJson(`/api/agent/files?${params.toString()}`)
}

/** 可选的 agent（只有给人选的那些：上游 54 个里筛出 3 个）。 */
export type AgentOption = { name: string; description: string }

export const listAgents = (scopeID: string): Promise<AgentOption[]> =>
  requestJson<AgentOption[]>(`/api/agent/agents?scopeID=${encodeURIComponent(scopeID)}`)

/**
 * 换一枚查看令牌。
 *
 * sandbox iframe 里的文档是不透明来源，安卓 WebView 上它的请求不带会话 Cookie，
 * 登录门卫会回 401「未登录」（用户 2026-12-15 真机报的错）；pdf.js 拉原件同理。
 * 所以查看地址改按这枚短期令牌鉴权，放进路径段，子资源一并继承。
 */
export const mintViewToken = async (): Promise<string> => {
  const response = await fetch('/api/agent/files/view-token', {
    method: 'POST',
    headers: activeConnHeaders(),
  })
  if (!response.ok) throw new Error(`查看链接获取失败（${response.status}）`)
  const body = (await response.json()) as { token?: string }
  if (typeof body.token !== 'string' || body.token === '') throw new Error('查看链接获取失败')
  return body.token
}

/** 权限档位。label 与 description 由上游维护，客户端不写死文案。 */
export type ControlProfileOption = { id: string; label: string; description: string }

export const listProfiles = (): Promise<ControlProfileOption[]> =>
  requestJson<ControlProfileOption[]>('/api/agent/profiles')

/** 改会话的权限档位。 */
export const setSessionProfile = (
  sessionID: string,
  scopeID: string,
  controlProfile: string,
): Promise<unknown> =>
  requestJson(
    `/api/agent/sessions/${encodeURIComponent(sessionID)}?scopeID=${encodeURIComponent(scopeID)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ controlProfile }),
    },
  )

/** 排队中的消息清单：会话忙时发出去的那些。 */
export const listInbox = (sessionID: string, scopeID: string): Promise<AgentInboxItem[]> =>
  requestJson<AgentInboxItem[]>(
    `/api/agent/sessions/${encodeURIComponent(sessionID)}/inbox?scopeID=${encodeURIComponent(scopeID)}`,
  )

/**
 * 把排队项插到当前回合的下一次模型请求之前。
 *
 * 这就是「等当前 turn 结束就插入」：不打断正在跑的，也不等它整个跑完。
 */
export const guideInboxItem = (
  sessionID: string,
  itemID: string,
  scopeID: string,
): Promise<AgentInboxItem> =>
  requestJson<AgentInboxItem>(
    `/api/agent/sessions/${encodeURIComponent(sessionID)}/inbox/${encodeURIComponent(itemID)}/guide?scopeID=${encodeURIComponent(scopeID)}`,
    { method: 'POST' },
  )

/** 撤回一条还没送出的排队消息。 */
export const removeInboxItem = (sessionID: string, itemID: string, scopeID: string): Promise<void> =>
  requestJson<void>(
    `/api/agent/sessions/${encodeURIComponent(sessionID)}/inbox/${encodeURIComponent(itemID)}?scopeID=${encodeURIComponent(scopeID)}`,
    { method: 'DELETE' },
  )

/** 待处理提问清单：重连时的权威兜底，不依赖事件补发。 */
export const listQuestions = (scopeID: string): Promise<QuestionRequest[]> =>
  requestJson<QuestionRequest[]>(`/api/agent/questions?scopeID=${encodeURIComponent(scopeID)}`)

/** 待处理权限清单。 */
export const listPermissions = (
  scopeID: string,
  sessionID?: string,
): Promise<PermissionRequest[]> => {
  const query = new URLSearchParams({ scopeID })
  if (sessionID) query.set('sessionID', sessionID)
  return requestJson<PermissionRequest[]>(`/api/agent/permissions?${query.toString()}`)
}

/** 回答提问：answers 必须与题序逐题对齐。 */
export const replyQuestion = (
  requestID: string,
  scopeID: string,
  answers: string[][],
): Promise<unknown> =>
  requestJson(`/api/agent/questions/${encodeURIComponent(requestID)}/reply?scopeID=${encodeURIComponent(scopeID)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ answers }),
  })

/** 忽略提问。 */
export const rejectQuestion = (requestID: string, scopeID: string): Promise<unknown> =>
  requestJson(`/api/agent/questions/${encodeURIComponent(requestID)}/reject?scopeID=${encodeURIComponent(scopeID)}`, {
    method: 'POST',
  })

/** 权限答复：once / session / always / reject。 */
export const replyPermission = (
  requestID: string,
  scopeID: string,
  reply: 'once' | 'session' | 'always' | 'reject',
): Promise<unknown> =>
  requestJson(`/api/agent/permissions/${encodeURIComponent(requestID)}/reply?scopeID=${encodeURIComponent(scopeID)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reply }),
  })
