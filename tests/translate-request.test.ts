// @vitest-environment jsdom
/**
 * 翻译请求的拼法（用户 2026-12-16：「带着正确的上下文」让模型翻译）。
 *
 * 选中的词单独看常常有歧义（bank、interest），所以请求里必须带上它所在段落的
 * 上下文，并明确告诉模型：上下文只用来判断词义，不要翻译。
 */
import { describe, expect, it } from 'vitest'

// client.ts 顶层读构建期注入的 __API_ORIGIN__——测试环境没有这个全局
;(globalThis as Record<string, unknown>).__API_ORIGIN__ = 'http://test.local'

const { buildTranslateRequest, clip } = await import('../web/src/services/chat/translate.js')

describe('buildTranslateRequest', () => {
  const request = buildTranslateRequest({
    text: 'interest',
    context: 'The bank pays interest on deposits every month.',
    target: '中文',
  })

  it('带上下文与待翻译原文，并点明只输出译文', () => {
    const content = request.messages[0]!.content
    const prompt = typeof content === 'string' ? content : content.map((block) => ('text' in block ? block.text : '')).join('\n')
    expect(prompt).toContain('The bank pays interest on deposits every month.')
    expect(prompt).toContain('interest')
    expect(prompt).toContain('中文')
    expect(request.system).toContain('只输出译文')
  })

  it('不联网、不思考：翻译不需要搜索工具与思考模式', () => {
    expect(request.thinking).toEqual({ type: 'disabled' })
    expect(request.tools).toEqual([])
  })
})

describe('clip：上下文不无限长', () => {
  it('超长截断并留标记', () => {
    const clipped = clip('字'.repeat(20), 10)
    expect(clipped.length).toBeLessThanOrEqual(11)
    expect(clipped.endsWith('…')).toBe(true)
  })

  it('不超长原样返回', () => {
    expect(clip('短文本', 10)).toBe('短文本')
  })
})
