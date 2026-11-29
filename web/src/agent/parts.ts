/**
 * 实验区的事件归约层：把 Synergy 的 SSE 事件折叠成可渲染的会话状态。
 *
 * 为什么单独一层：事件是增量的、乱序且有重复（流式 part 反复更新同一 id），
 * 直接喂给 React 会漏更新或重复渲染。这里保持纯函数，便于单测覆盖全部事件分支，
 * 组件只负责画。
 */
import type {
  AgentEvent,
  AgentPart,
  AgentToolState,
  PermissionRequest,
  QuestionInfo,
  QuestionRequest,
} from './types.js'

/** 会话状态机：idle 才有意义地"停"，其余都在动。 */
export type AgentStatus = 'idle' | 'busy' | 'retry' | 'paused'

export type AgentSessionState = {
  sessionID: string
  /** part 的渲染顺序：首次出现即定位，后续更新只替换内容。 */
  order: string[]
  parts: Record<string, AgentPart>
  status: AgentStatus
  /** 待处理提问，按 requestID 索引。 */
  questions: Record<string, QuestionRequest>
  /** 待处理权限申请。 */
  permissions: Record<string, PermissionRequest>
  /** 会话级错误（session.error），重连清空。 */
  error: string | null
}

export function createAgentSessionState(sessionID: string): AgentSessionState {
  return {
    sessionID,
    order: [],
    parts: {},
    status: 'idle',
    questions: {},
    permissions: {},
    error: null,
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
