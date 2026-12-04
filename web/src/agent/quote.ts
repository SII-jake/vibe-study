/**
 * 消息引用（用户 2026-12-04）。
 *
 * 场景：几十轮之后想说「就按你刚才那版第 2 条来」，用语言描述太费劲。
 *
 * 关键取舍：不重发全文。同一条会话里，之前所有消息本来就在模型上下文里，
 * 所以只给它一个**定位锚点**——被引原文的首 60 字 + 尾 40 字，模型能凭这段
 * 精确子串在自己上下文里对上号。内容本身不到 300 字就直接全文，不做锚点。
 *
 * 不引入新工具、不带「往上第几条」，用户明确不要这两样。
 */

/** 一条引用：挂在哪条消息上、谁说的、原文是什么。 */
export type AgentQuote = {
  messageID: string
  /** 'user' | 'assistant' */
  role: string
  /** 被引原文（未截断），发送时按需截成锚点 */
  text: string
}

export const QUOTE_HEAD = 60
export const QUOTE_TAIL = 40
/** 短于这个长度就没必要做锚点，直接给全文 */
export const QUOTE_FULL_THRESHOLD = 300

/** 引用块里的角色称呼。这是给模型看的正文，不参与界面文案。 */
const roleLabel = (role: string): string => (role === 'user' ? '你' : '助手')

/**
 * 取锚点：长文给首尾片段，短文或显式要全文时给完整内容。
 *
 * 压缩空白是必要的：助手回复里常有成段的换行与缩进，原样塞进引用块会把
 * 一条引用撑成十几行，反而更难读。
 */
export const quoteAnchor = (text: string, full: boolean): string => {
  const clean = text.trim().replace(/\s+/g, ' ')
  if (full || clean.length <= QUOTE_FULL_THRESHOLD) return clean
  return `${clean.slice(0, QUOTE_HEAD)}……${clean.slice(-QUOTE_TAIL)}`
}

/** 多条引用各占一段，段间用空引用行隔开，保持 Markdown 引用块结构。 */
export const quoteBlockOf = (quotes: readonly AgentQuote[], full: boolean): string =>
  quotes.map((quote) => `> ${roleLabel(quote.role)}：${quoteAnchor(quote.text, full)}`).join('\n>\n')

/** 最终发出去的正文：引用块在前，自己的话在后。 */
export const composeOutgoing = (
  text: string,
  quotes: readonly AgentQuote[],
  full: boolean,
): string => {
  if (quotes.length === 0) return text
  const block = quoteBlockOf(quotes, full)
  const body = text.trim()
  return body === '' ? block : `${block}\n\n${body}`
}

/**
 * 从消息的 parts 里取可引用的正文。
 *
 * 只取 text：reasoning 是思考过程、tool 是工具调用，引用它们对「回到某个结论」
 * 没有帮助，还会把引用块撑长。
 */
export const quoteTextOf = (
  parts: readonly { type: string; text?: string }[],
): string =>
  parts
    .filter((part) => part.type === 'text' && typeof part.text === 'string')
    .map((part) => (part.text ?? '').trim())
    .filter((text) => text !== '')
    .join('\n\n')