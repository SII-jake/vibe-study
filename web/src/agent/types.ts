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
  /**
   * 「跑完了但还没看」：由上游在每轮正常结束时累加，打开会话时清掉。
   * 只有 /global/recent 的条目带这个字段（/global/session 不带）。
   */
  completionNotice?: { unread?: boolean; unreadCount?: number; silent?: boolean }
}

/** 跨项目最近会话列表（/global/recent）：条目之外还有整表未读总数。 */
export type AgentRecentResult = {
  items: AgentSessionSummary[]
  unreadCompletionCount: number
}

/**
 * 会话运行状态（/global/session/status）。
 *
 * 只回非空闲的会话，所以「键不存在」就等于空闲——不需要额外的 idle 形态。
 */
export type AgentSessionStatus =
  | { type: 'idle' }
  | { type: 'busy'; description?: string; activity?: { phase?: string; tool?: { id?: string; count?: number } } }
  | { type: 'retry'; phase?: string; attempt?: number; message?: string }
  | { type: 'paused'; reason?: string; description?: string; since?: number }

/** 会话 id → 状态；缺失即空闲。 */
export type AgentSessionStatusMap = Record<string, AgentSessionStatus>

/**
 * 排队中的消息（/session/{id}/inbox 的一项）。
 *
 * 会话忙的时候发出去的消息不会立刻变成消息，而是先进这里排队。
 * `mode` 决定它怎么进：task 排成新任务、steer/context 是往当前回合里插。
 */
export type AgentInboxItem = {
  id: string
  sessionID: string
  mode?: 'task' | 'steer' | 'context'
  /** 只有失败时才出现；失败的项会一直留在队列里等人处理 */
  status?: 'failed'
  failReason?: string
  /** 能直接显示的标题与预览，缺了要回落到 detail */
  summary?: { title?: string; preview?: string }
  detail?: { text?: string; attachments?: string[] }
  source?: { type?: string; label?: string }
  time?: { created?: number; updated?: number }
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

/** 一个可切换的 Synergy 后端（由服务端 connections.json 定义）。 */
export type AgentConnection = {
  id: string
  name: string
  online: boolean
  latencyMs: number
}
