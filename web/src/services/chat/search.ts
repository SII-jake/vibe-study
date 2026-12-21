/**
 * 聊天搜索（用户 2026-12-21）：侧栏内嵌搜索框，范围 = 会话标题 + 提问/回答正文。
 *
 * 正文只取用户看到的文字：追问取提问本体（不含给模型的协议前缀），回答取
 * text 文本块（思考块与工具结果不算正文）。未加载的会话从 IndexedDB 读一次；
 * 已加载的会话优先用内存里的最新版本（流式/刚改名的内容不会落后）。
 */
import * as db from './db.js'
import { askQuestionText } from './laneTitle.js'
import { useChatStore } from './store.js'
import type { Message, Session, SessionSummary } from './types.js'

export type ChatSearchHit = {
  session: SessionSummary
  /** 会话标题命中 */
  titleMatch: boolean
  /** 命中的第一条消息；标题命中但正文未命中时为 null */
  messageId: string | null
  role: 'user' | 'assistant' | null
  /** 命中消息里命中词附近的片段（无正文命中时为空串） */
  snippet: string
}

const SNIPPET_BEFORE = 24
const SNIPPET_AFTER = 56

/** 空白折叠：多行正文压成一行，片段与查询按同一口径比较 */
const collapse = (text: string): string => text.replace(/\s+/g, ' ')

const normalizedQuery = (query: string): string => collapse(query).trim().toLowerCase()

/** 消息的可见文本；同一消息对象缓存结果，搜索每次按键不重复拼块。 */
const textCache = new WeakMap<Message, string>()
export const messageSearchText = (message: Message): string => {
  const cached = textCache.get(message)
  if (cached !== undefined) return cached
  const text =
    message.role === 'user'
      ? askQuestionText(message)
      : message.blocks
          .filter((block) => block.type === 'text')
          .map((block) => (block as { text: string }).text)
          .join('\n')
  textCache.set(message, text)
  return text
}

/** 命中词附近的片段；命中在两端之外时补省略号 */
const buildSnippet = (text: string, needle: string): string => {
  const index = text.toLowerCase().indexOf(needle)
  if (index < 0) return ''
  const start = Math.max(0, index - SNIPPET_BEFORE)
  const end = Math.min(text.length, index + needle.length + SNIPPET_AFTER)
  const head = start > 0 ? '…' : ''
  const tail = end < text.length ? '…' : ''
  return `${head}${text.slice(start, end).trim()}${tail}`
}

/**
 * 单个会话上的匹配（纯函数）。
 * 标题命中优先登记；正文按消息存储顺序取第一条命中的消息。
 */
export const matchSession = (
  session: Session,
  query: string,
): Omit<ChatSearchHit, 'session'> | null => {
  const needle = normalizedQuery(query)
  if (needle === '') return null
  const titleMatch = collapse(session.title).toLowerCase().includes(needle)
  for (const message of session.messages) {
    const text = collapse(messageSearchText(message))
    if (!text) continue
    if (text.toLowerCase().includes(needle)) {
      return {
        titleMatch,
        messageId: message.id,
        role: message.role,
        snippet: buildSnippet(text, needle),
      }
    }
  }
  return titleMatch ? { titleMatch: true, messageId: null, role: null, snippet: '' } : null
}

/** 在当前全部会话里搜；结果顺序与侧栏会话列表一致（按 updatedAt 降序）。 */
export const searchChatSessions = async (query: string): Promise<ChatSearchHit[]> => {
  if (normalizedQuery(query) === '') return []
  const { sessions, sessionCache } = useChatStore.getState()
  const stored = await db.loadAllSessions()
  const storedById = new Map(stored.map((session) => [session.id, session]))
  const hits: ChatSearchHit[] = []
  for (const summary of sessions) {
    const session = sessionCache[summary.id] ?? storedById.get(summary.id)
    if (!session) continue
    const match = matchSession(session, query)
    if (!match) continue
    hits.push({ session: summary, ...match })
  }
  return hits
}
