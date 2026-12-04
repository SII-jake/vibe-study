// @vitest-environment jsdom
/**
 * 消息引用的纯逻辑（用户 2026-12-04）。
 *
 * 不重发全文：同会话里之前消息本来就在模型上下文，只给首尾锚点让它自己对上号。
 * 用户明确不要「往上第几条」，也明确不要为此引入工具。
 */
import { describe, expect, it } from 'vitest'

import {
  QUOTE_FULL_THRESHOLD,
  QUOTE_HEAD,
  QUOTE_TAIL,
  composeOutgoing,
  quoteAnchor,
  quoteBlockOf,
  quoteTextOf,
  type AgentQuote,
} from '../web/src/agent/quote.js'

// 必须明显超过全文阈值：正好等于 300 会走「短文直接全文」那条分支
const long = 'A'.repeat(QUOTE_HEAD) + 'B'.repeat(320) + 'C'.repeat(QUOTE_TAIL)

describe('quoteAnchor：长文给首尾锚点，短文给全文', () => {
  it('超过阈值只留首 60 + 尾 40，中间省略', () => {
    const anchor = quoteAnchor(long, false)
    expect(anchor.startsWith('A'.repeat(QUOTE_HEAD))).toBe(true)
    expect(anchor.endsWith('C'.repeat(QUOTE_TAIL))).toBe(true)
    expect(anchor).toContain('……')
    expect(anchor.length).toBeLessThan(long.length)
  })

  it(`不到 ${QUOTE_FULL_THRESHOLD} 字直接全文`, () => {
    const short = '把第 2 条改成异步'
    expect(quoteAnchor(short, false)).toBe(short)
  })

  it('显式要全文时不做截断', () => {
    expect(quoteAnchor(long, true)).toBe(long)
  })

  it('压缩空白：多行原文不应把一条引用撑成十几行', () => {
    expect(quoteAnchor('第一行\n\n第二行   第三行', false)).toBe('第一行 第二行 第三行')
  })
})

describe('quoteBlockOf：拼成 Markdown 引用块', () => {
  it('带角色，用户与助手分得清', () => {
    const quotes: AgentQuote[] = [
      { messageID: 'm1', role: 'user', text: '把第 2 条改成异步' },
      { messageID: 'm2', role: 'assistant', text: '建议把流水线拆成四段' },
    ]
    expect(quoteBlockOf(quotes, false)).toBe(
      '> 你：把第 2 条改成异步\n>\n> 助手：建议把流水线拆成四段',
    )
  })

  it('长文在里面走锚点', () => {
    const block = quoteBlockOf([{ messageID: 'm1', role: 'assistant', text: long }], false)
    expect(block).toContain('……')
    expect(block.startsWith('> 助手：')).toBe(true)
  })
})

describe('composeOutgoing：引用块在前，自己的话在后', () => {
  const quote: AgentQuote = { messageID: 'm1', role: 'assistant', text: '拆成四段' }

  it('没有引用时原样返回', () => {
    expect(composeOutgoing('就按这个来', [], false)).toBe('就按这个来')
  })

  it('有引用时拼在正文前，空一行', () => {
    expect(composeOutgoing('第 2 条改成异步', [quote], false)).toBe(
      '> 助手：拆成四段\n\n第 2 条改成异步',
    )
  })

  it('只引用不写字也能发', () => {
    expect(composeOutgoing('   ', [quote], false)).toBe('> 助手：拆成四段')
  })
})

describe('quoteTextOf：只取正文', () => {
  it('跳过思考与工具，只拼 text', () => {
    const parts = [
      { type: 'reasoning', text: '我该想想' },
      { type: 'text', text: '第一段' },
      { type: 'tool', text: 'bash' },
      { type: 'text', text: '  ' },
      { type: 'text', text: '第二段' },
    ]
    expect(quoteTextOf(parts)).toBe('第一段\n\n第二段')
  })

  it('没有正文时是空串，引用入口据此禁用', () => {
    expect(quoteTextOf([{ type: 'tool', text: 'bash' }])).toBe('')
  })
})