// @vitest-environment jsdom
/**
 * @ 会话引用的纯逻辑（用户 2026-12-04）。
 *
 * 目的：一条消息里引用另一个会话，让 agent 去读它，方便跨会话沟通。
 * 上游没有「会话引用」part，所以插入 `@标题（ses_xxx）`，id 由 agent 自己带工具去读。
 *
 * 这里钉住三件事：什么时候算在 @ 语境、候选怎么过滤、替换后文本与光标落在哪。
 */
import { describe, expect, it } from 'vitest'

import {
  filterMentions,
  mentionQuery,
  mentionTextOf,
  replaceMention,
  type MentionSession,
} from '../web/src/agent/mention.js'

const items: MentionSession[] = [
  { id: 'ses_a', title: 'Impact Index 重构建议', scopeName: 'impact-index' },
  { id: 'ses_b', title: 'VibeStudy 开发', scopeName: 'vibe-study' },
  { id: 'ses_c', title: '第三方 Claude Provider 排查', scopeName: 'vibe-study' },
]

describe('mentionQuery：什么时候算在 @ 语境', () => {
  it('句首的 @ 给出空查询', () => {
    expect(mentionQuery('@', 1)).toBe('')
    expect(mentionQuery('@imp', 4)).toBe('imp')
  })

  it('句子中间也能 @，取光标前最近的一段', () => {
    const text = '看看 @imp'
    expect(mentionQuery(text, text.length)).toBe('imp')
  })

  it('光标停在 @ 之前不算', () => {
    const text = '看看 @imp'
    expect(mentionQuery(text, 3)).toBeNull()
  })

  it('出现空白后不再算同一个引用', () => {
    const text = '看看 @imp 的结论'
    expect(mentionQuery(text, text.length)).toBeNull()
  })

  it('普通文字不触发', () => {
    expect(mentionQuery('帮我看看这个报错', 8)).toBeNull()
    expect(mentionQuery('', 0)).toBeNull()
  })
})

describe('filterMentions：候选过滤', () => {
  it('空查询给全部', () => {
    expect(filterMentions(items, '')).toHaveLength(3)
  })

  it('按标题匹配，大小写不敏感', () => {
    expect(filterMentions(items, 'impact').map((item) => item.id)).toEqual(['ses_a'])
    // 项目名也算匹配：ses_c 同属 vibe-study
expect(filterMentions(items, 'VIBE').map((item) => item.id)).toEqual(['ses_b', 'ses_c'])
  })

  it('也能按项目名匹配', () => {
    expect(filterMentions(items, 'vibe-study').map((item) => item.id)).toEqual(['ses_b', 'ses_c'])
  })

  it('命不中给空列表', () => {
    expect(filterMentions(items, 'zzz')).toEqual([])
  })
})

describe('mentionTextOf / replaceMention：插入什么、插在哪', () => {
  it('引用文本带会话 id，agent 才有办法定位', () => {
    expect(mentionTextOf(items[0]!)).toBe('@Impact Index 重构建议（ses_a）')
  })

  it('标题为空时退回 id，不留一个空的 @', () => {
    expect(mentionTextOf({ id: 'ses_x', title: '   ' })).toBe('@ses_x（ses_x）')
  })

  it('句子中间替换：后半句原样保留，光标落在插入内容之后', () => {
    const text = '看看 @imp 的结论'
    const caret = '看看 @imp'.length
    const result = replaceMention(text, caret, items[0]!)
    expect(result.text, '不能留下两个空格').toBe('看看 @Impact Index 重构建议（ses_a） 的结论')
    // 光标落在插入内容之后、原有空格之前
expect(result.caret).toBe('看看 @Impact Index 重构建议（ses_a）'.length)
  })

  it('句首替换同样保留后面的内容', () => {
    const text = '@ 然后继续'
    const result = replaceMention(text, 1, items[1]!)
    expect(result.text).toBe('@VibeStudy 开发（ses_b） 然后继续')
  })
})