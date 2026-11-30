/**
 * Synergy 实验视图的类型。
 *
 * 与聊天视图（Anthropic Messages）无关：这里的形状直接照抄 Synergy 的 REST/SSE
 * 契约（packages/sdk/openapi.json），不做语义翻译。所有字段名保持 snake/camel
 * 原样，避免出现一层"同义改写"。
 */

/** SSE 帧：Synergy 的每条事件都是 { type, properties } 信封。 */
export type AgentEvent = {
  type: string
  properties: Record<string, unknown>
}

/** 项目（/scope 的一项）：实验区的顶层分类。 */
export type AgentProject = {
  id: string
  name?: string
  type?: string
  local?: { directory?: string } | null
  icon?: { color?: string } | null
}

/** 会话列表项（/global/session 与 /session 的 data 元素）。 */
export type AgentSessionSummary = {
  id: string
  title?: string
  scope?: { id?: string; type?: string; local?: { directory?: string } | null }
  time?: { created?: number; updated?: number }
  controlProfile?: string
  interaction?: { mode?: string; source?: string }
  /** 工作区身份：读会话里的文件必须带 id + generation */
  workspace?: { id?: string; generation?: number } | null
  /** 会话当前模型：selected.model 才是生效值 */
  modelSelection?: {
    revision?: number
    selected?: { model?: { providerID?: string; modelID?: string } }
  }
}

// ---------- Part：消息内容的联合 ----------

export type AgentTextPart = {
  id: string
  sessionID: string
  messageID: string
  type: 'text'
  text: string
  synthetic?: boolean
}

export type AgentReasoningPart = {
  id: string
  sessionID: string
  messageID: string
  type: 'reasoning'
  text: string
  /** 判断是否已想完的唯一依据：有 end 才是结束 */
  time?: { start?: number; end?: number }
}

export type AgentToolState =
  | { status: 'pending' | 'generating'; input?: unknown; title?: string }
  | { status: 'running'; input?: unknown; title?: string }
  | { status: 'completed'; input?: unknown; output?: string; outputTruncated?: boolean; title?: string }
  | { status: 'error'; input?: unknown; error?: string; reason?: string }

export type AgentToolPart = {
  id: string
  sessionID: string
  messageID: string
  type: 'tool'
  tool: string
  callID?: string
  workBrief?: string
  state: AgentToolState
}

export type AgentStepFinishPart = {
  id: string
  sessionID: string
  messageID: string
  type: 'step-finish'
  cost?: number
  tokens?: { input?: number; output?: number; reasoning?: number }
  reason?: string
}

/** 附件：用户发出的图片/文件，或 agent 交回的产物。 */
export type AgentAttachmentPart = {
  id: string
  sessionID: string
  messageID: string
  type: 'attachment'
  mime: string
  url: string
  filename?: string
}

/** 其它 part（patch / snapshot / retry / step-start…）暂不呈现。 */
export type AgentOtherPart = {
  id: string
  sessionID: string
  messageID: string
  type: string
}

export type AgentPart =
  | AgentTextPart
  | AgentReasoningPart
  | AgentToolPart
  | AgentStepFinishPart
  | AgentAttachmentPart
  | AgentOtherPart

// ---------- 提问与权限 ----------

export type QuestionOption = { label: string; description?: string }

export type QuestionInfo = {
  question: string
  header: string
  options: QuestionOption[]
  multiple?: boolean
  allow_custom?: boolean
  input_type?: 'text' | 'password'
}

export type QuestionRequest = {
  id: string
  sessionID: string
  questions: QuestionInfo[]
  timeout?: number
  createdAt?: number
}

export type PermissionRequest = {
  id: string
  sessionID: string
  permission: string
  patterns: string[]
  metadata?: Record<string, unknown>
  tool?: { messageID?: string; callID?: string }
}
