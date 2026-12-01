/**
 * 实验区的事件归约层：把 Synergy 的 SSE 事件折叠成可渲染的会话状态。
 *
 * 为什么单独一层：事件是增量的、乱序且有重复（流式 part 反复更新同一 id），
 * 直接喂给 React 会漏更新或重复渲染。这里保持纯函数，便于单测覆盖全部事件分支，
 * 组件只负责画。
 */
import type {
  AgentEvent,
  AgentInboxItem,
  AgentPart,
  AgentToolState,
  PermissionRequest,
  QuestionInfo,
  QuestionRequest,
} from './types.js'

/** 会话状态机：idle 才有意义地"停"，其余都在动。 */
export type AgentStatus = 'idle' | 'busy' | 'retry' | 'paused'

export type MessageRole = 'user' | 'assistant' | 'unknown'

export type AgentSessionState = {
  sessionID: string
  /** part 的渲染顺序：首次出现即定位，后续更新只替换内容。 */
  order: string[]
  parts: Record<string, AgentPart>
  /** 每条消息的角色：靠 message.updated 补齐，缺省 unknown（不猜成 assistant）。 */
  roles: Record<string, MessageRole>
  /**
   * 最近一条消息实际用的 agent。
   *
   * 选择器要显示"这个会话在用什么"，不能拿清单首项顶替——历史会话可能跑的是
   * atlas，显示成 pico 会让下一条消息悄悄换人。空串表示还不知道。
   */
  lastAgent: string
  status: AgentStatus
  /** 待处理提问，按 requestID 索引。 */
  questions: Record<string, QuestionRequest>
  /** 待处理权限申请。 */
  permissions: Record<string, PermissionRequest>
  /** 会话级错误（session.error），重连清空。 */
  error: string | null
  /**
   * 排队中的消息：会话忙时发出的那些。
   *
   * 不显示出来的话，用户会以为消息丢了——它其实一直在队列里等当前回合结束。
   */
  inbox: AgentInboxItem[]
}

export function createAgentSessionState(sessionID: string): AgentSessionState {
  return {
    sessionID,
    order: [],
    parts: {},
    roles: {},
    lastAgent: '',
    status: 'idle',
    questions: {},
    permissions: {},
    error: null,
    inbox: [],
  }
}

/** 事件里的 properties 一律是 unknown，取字段前先窄化。 */
const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}

const asString = (value: unknown): string => (typeof value === 'string' ? value : '')

/**
 * 应用一条事件。返回新状态；不属于当前会话的事件原样返回同一个对象
 * （引用相等，便于上层用 === 跳过重渲染）。
 */
export function applyAgentEvent(state: AgentSessionState, event: AgentEvent): AgentSessionState {
  const properties = asRecord(event.properties)

  switch (event.type) {
    case 'message.part.updated': {
      const part = properties.part as AgentPart | undefined
      if (!part || part.sessionID !== state.sessionID || typeof part.id !== 'string') return state
      // 首次出现即占位，之后原地替换：流式只改内容，顺序稳定
      const order = Object.hasOwn(state.parts, part.id) ? state.order : [...state.order, part.id]
      return { ...state, order, parts: { ...state.parts, [part.id]: part } }
    }
    case 'message.updated': {
      // 角色只从消息本体取：part 上没有 role，硬猜会让用户消息被画成回答
      const info = asRecord(properties.info)
      if (asString(info.sessionID) !== state.sessionID) return state
      const id = asString(info.id)
      const role = asString(info.role)
      if (id === '' || (role !== 'user' && role !== 'assistant')) return state
      // 实际用的 agent 只由 assistant 消息记录；用户消息不带 agent 字段，
      // 不能因此把已知值清空。
      const agent = asString(info.agent)
      const nextAgent = role === 'assistant' && agent !== '' ? agent : state.lastAgent
      if (state.roles[id] === role && state.lastAgent === nextAgent) return state
      return { ...state, roles: { ...state.roles, [id]: role }, lastAgent: nextAgent }
    }
    case 'message.part.removed': {
      const partID = asString(properties.partID)
      if (partID === '' || !Object.hasOwn(state.parts, partID)) return state
      const parts = { ...state.parts }
      delete parts[partID]
      return { ...state, parts, order: state.order.filter((id) => id !== partID) }
    }
    case 'session.status': {
      if (asString(properties.sessionID) !== state.sessionID) return state
      const status = asRecord(properties.status)
      const type = asString(status.type)
      if (type !== 'idle' && type !== 'busy' && type !== 'retry' && type !== 'paused') return state
      return { ...state, status: type }
    }
    case 'session.inbox.updated': {
      if (asString(properties.sessionID) !== state.sessionID) return state
      const raw = properties.items
      if (!Array.isArray(raw)) return state
      return { ...state, inbox: raw as AgentInboxItem[] }
    }
    case 'session.error': {
      if (asString(properties.sessionID) !== state.sessionID) return state
      const error = properties.error
      const message =
        typeof error === 'string'
          ? error
          : asString(asRecord(asRecord(error).data).message) ||
            asString(asRecord(error).message) ||
            asString(asRecord(error).name) ||
            '会话出错'
      return { ...state, error: message }
    }
    case 'question.asked': {
      const request = properties as unknown as QuestionRequest
      if (asString(request.sessionID) !== state.sessionID || !request.id) return state
      return { ...state, questions: { ...state.questions, [request.id]: request } }
    }
    case 'question.replied':
    case 'question.rejected':
    case 'question.timed_out': {
      const requestID = asString(properties.requestID)
      if (asString(properties.sessionID) !== state.sessionID || !Object.hasOwn(state.questions, requestID)) {
        return state
      }
      const questions = { ...state.questions }
      delete questions[requestID]
      return { ...state, questions }
    }
    case 'permission.asked': {
      const request = properties as unknown as PermissionRequest
      if (asString(request.sessionID) !== state.sessionID || !request.id) return state
      return { ...state, permissions: { ...state.permissions, [request.id]: request } }
    }
    case 'permission.replied': {
      const requestID = asString(properties.requestID)
      if (asString(properties.sessionID) !== state.sessionID || !Object.hasOwn(state.permissions, requestID)) {
        return state
      }
      const permissions = { ...state.permissions }
      delete permissions[requestID]
      return { ...state, permissions }
    }
    default:
      return state
  }
}

// ---------- 思考块状态 ----------

export type ReasoningView = {
  /** 空思考不渲染 */
  empty: boolean
  /** true = 已经想完（有 time.end）；false = 仍在进行中 */
  settled: boolean
  /** 已生成的字数（不含空白）：思考块收起时用它显示进度 */
  chars: number
}

/**
 * 思考正文的字数。
 *
 * 按 Unicode 码点计，不用 `.length`——后者按 UTF-16 码元，一个 emoji 会数成 2。
 * 去掉空白：换行与缩进是排版，不是"写了多少字"，算进去数字会虚高且跳得莫名。
 * 用字数而不是 token 做进度，是因为字数在客户端本地可数，不依赖上游是否下发用量。
 */
export function countReasoningChars(text: string | null | undefined): number {
  const stripped = (text ?? '').replace(/\s/g, '')
  return [...stripped].length
}

/**
 * 判断一条思考是否已经结束。
 *
 * 必须看 time.end：part 的文本在流式过程中就逐步到齐了，只看 text 非空会让
 * "已经想完"和"正在想"长得一模一样——用户会以为 agent 卡住了。
 */
export function describeReasoningView(part: {
  text?: string | null
  time?: { start?: number; end?: number } | null
}): ReasoningView {
  const empty = (part.text ?? '').trim() === ''
  const end = part.time?.end
  return { empty, settled: typeof end === 'number', chars: countReasoningChars(part.text) }
}

/**
 * 选择器该显示哪个 agent。
 *
 * 用户选过的优先；没选过就跟"这个会话实际在跑的那个"——拿清单首项顶替会让
 * 历史会话（跑的是 atlas）显示成 pico，下一条消息随之悄悄换人。
 * 两边都没有就留空，交给上游用它自己的默认。
 */
export function resolveAgentChoice(userPick: string, lastAgent: string): string {
  if (userPick !== '') return userPick
  return lastAgent
}

// ---------- 消息分组 ----------

export type AgentMessageGroup = {
  messageID: string
  role: MessageRole
  parts: AgentPart[]
}

/**
 * 把平铺的 part 按所属消息折叠成"一轮发言"。
 *
 * 为什么需要：part 是流式的最小单位，直接平铺会把用户提问和 agent 的回答连成
 * 一片，读的人分不清谁在说话。分组顺序沿用 part 首次出现的顺序，保证与流式
 * 到达的次序一致。
 */
export function groupPartsByMessage(state: AgentSessionState): AgentMessageGroup[] {
  const groups: AgentMessageGroup[] = []
  const index = new Map<string, AgentMessageGroup>()

  for (const id of state.order) {
    const part = state.parts[id]
    if (!part) continue
    let group = index.get(part.messageID)
    if (!group) {
      group = { messageID: part.messageID, role: state.roles[part.messageID] ?? 'unknown', parts: [] }
      index.set(part.messageID, group)
      groups.push(group)
    }
    group.parts.push(part)
  }

  return groups
}

// ---------- 工具卡片的呈现 ----------

/** 状态语义键：交给渲染层翻成当前语言，不在这里产出任何一种语言的文案。 */
export type ToolStateKey = 'prepare' | 'running' | 'done' | 'failed' | 'cancelled'

export type ToolView = {
  tone: 'ok' | 'error' | 'muted' | 'active'
  key: ToolStateKey
  truncated: boolean
}

/**
 * 工具状态 → 语义键。取消（reason=cancelled）不是失败，要跟真失败分开：
 * 用户主动停和 agent 做错事是两种体验，混在一起会让人以为出 bug 了。
 */
export function describeToolState(state: AgentToolState | undefined): ToolView {
  if (!state) return { tone: 'muted', key: 'prepare', truncated: false }

  if (state.status === 'completed') {
    return {
      tone: 'ok',
      key: 'done',
      truncated: state.outputTruncated === true,
    }
  }
  if (state.status === 'error') {
    if (state.reason === 'cancelled') return { tone: 'muted', key: 'cancelled', truncated: false }
    return { tone: 'error', key: 'failed', truncated: false }
  }
  if (state.status === 'running') return { tone: 'active', key: 'running', truncated: false }
  return { tone: 'muted', key: 'prepare', truncated: false }
}

// ---------- 提问的答案组装 ----------

/**
 * 把用户选择组装成 Synergy 要的 answers: string[][]。
 *
 * 两条硬约束：
 * - 必须与题目**逐题对齐**，未作答的题也要占位空数组，否则后续题目错位；
 * - 自由输入没有独立的传输字段（服务端不校验标签来源），直接作为该题的一个
 *   标签回传即可，不需要另外的通道。
 */
export function buildQuestionAnswers(
  questions: readonly QuestionInfo[],
  selections: readonly (readonly string[])[],
): string[][] {
  return questions.map((_question, index) => {
    const selected = selections[index] ?? []
    return selected.filter((label) => label.trim() !== '')
  })
}
