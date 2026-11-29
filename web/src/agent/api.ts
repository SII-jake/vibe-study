/**
 * 实验区的 HTTP 客户端：全部打本服务的 /api/agent/*。
 *
 * 手机不直连 Synergy：4091 只绑回环，公网唯一入口是 8787 的白名单转发。
 * 这里因此只认相对路径，不引入第二套上游地址配置。
 */
import type {
  AgentProject,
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

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init)
  if (!response.ok) throw new Error(await readError(response))
  return (await response.json()) as T
}

/** 项目列表（上游 /scope）。 */
export const listProjects = (): Promise<AgentProject[]> =>
  requestJson<AgentProject[]>('/api/agent/projects')

/** 跨项目最近会话，条数由服务端夹取上限。 */
export const listRecent = async (limit = 10): Promise<AgentSessionSummary[]> => {
  const body = await requestJson<{ data?: AgentSessionSummary[] }>(
    `/api/agent/recent?limit=${limit}`,
  )
  return body.data ?? []
}

/** 某项目下的会话列表。 */
export const listSessions = async (scopeID: string): Promise<AgentSessionSummary[]> => {
  const body = await requestJson<{ data?: AgentSessionSummary[] }>(
    `/api/agent/sessions?scopeID=${encodeURIComponent(scopeID)}`,
  )
  return body.data ?? []
}

/** 新建会话：档位由服务端固定为 full_access，客户端不传。 */
export const createSession = (scopeID: string, title?: string): Promise<{ id: string }> =>
  requestJson<{ id: string }>(`/api/agent/sessions?scopeID=${encodeURIComponent(scopeID)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(title ? { title } : {}),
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

/** 发消息：走 /input，立即返回 started 或 queued。 */
export const sendMessage = (
  sessionID: string,
  scopeID: string,
  text: string,
): Promise<{ status: string; messageID?: string }> =>
  requestJson(`/api/agent/sessions/${encodeURIComponent(sessionID)}/messages?scopeID=${encodeURIComponent(scopeID)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ parts: [{ type: 'text', text }] }),
  })

/** 停止生成。 */
export const abortSession = (sessionID: string, scopeID: string): Promise<unknown> =>
  requestJson(
    `/api/agent/sessions/${encodeURIComponent(sessionID)}/abort?scopeID=${encodeURIComponent(scopeID)}`,
    { method: 'POST' },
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
