/**
 * 输入框的 @ 会话引用（用户 2026-12-04）。
 *
 * 目的：在一条消息里引用另一个会话，让 agent 去读它，方便跨会话沟通。
 * 上游没有「会话引用」这种消息 part，所以走最实在的一条：插入
 * `@标题（ses_xxx）`，agent 拿到 id 就能用 session 工具去读那个会话。
 *
 * 这里只放纯逻辑：什么时候算在 @ 语境、怎么替换文本。UI 与网络各自负责。
 */

/** 一条可被 @ 的会话。 */
export type MentionSession = {
  id: string
  title: string
  /** 所属项目名，菜单里用来区分同名会话 */
  scopeName?: string
}

/**
 * 光标前最后一个 @ 的查询词；不在 @ 语境时返回 null。
 *
 * 与斜杠命令不同，@ 可以出现在句子中间（"看看 @会话甲 的结论"），
 * 所以判据是「光标往前最近的一个 @，与光标之间没有空白」，而不是整串开头。
 */
export const mentionQuery = (text: string, caret: number): string | null => {
  if (caret < 0 || caret > text.length) return null
  const before = text.slice(0, caret)
  const match = /@([^\s@]*)$/.exec(before)
  if (!match) return null
  return match[1] ?? ''
}

/** 按标题与项目名过滤候选，大小写不敏感；空查询给全部。 */
export const filterMentions = <T extends MentionSession>(
  items: readonly T[],
  query: string,
): T[] => {
  const needle = query.trim().toLowerCase()
  if (needle === '') return [...items]
  return items.filter(
    (item) =>
      item.title.toLowerCase().includes(needle) ||
      (item.scopeName ?? '').toLowerCase().includes(needle),
  )
}

/** 插入到正文里的引用形式。带 id，agent 才有办法定位到那个会话。 */
export const mentionTextOf = (item: MentionSession): string =>
  `@${item.title.trim() || item.id}（${item.id}）`

/**
 * 把光标前那段 `@查询词` 替换成引用，返回新文本与新光标位置。
 *
 * 只替换光标前那一段，光标后面已经写好的内容原样保留——用户在句子里
 * 引用会话时，后面通常还在继续打字。
 */
export const replaceMention = (
  text: string,
  caret: number,
  item: MentionSession,
): { text: string; caret: number } => {
  const before = text.slice(0, caret)
  const match = /@([^\s@]*)$/.exec(before)
  const head = match ? before.slice(0, before.length - match[0].length) : before
  const tail = text.slice(caret)
  // 后面已经跟着空白就不要再补一个，否则会留下两个空格
  const inserted = /^[\s]/.test(tail) || tail === '' ? mentionTextOf(item) : `${mentionTextOf(item)} `
  const spacer = tail === '' || /^[\s]/.test(tail) ? '' : ''
  return { text: `${head}${inserted}${spacer}${tail}`, caret: head.length + inserted.length }
}