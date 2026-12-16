// @vitest-environment jsdom
/**
 * 发起翻译（用户 2026-12-16）：流式取译文、落库、失败如实报错；
 * 同一段原文只问模型一次，之后重开浮层不再请求。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mock = vi.hoisted(() => ({
  mode: 'ok' as 'ok' | 'error',
  calls: [] as unknown[],
}))

vi.mock('../web/src/services/api/client.js', () => ({
  streamMessage: (_key: string, body: unknown) => {
    mock.calls.push(body)
    return (async function* () {
      if (mock.mode === 'error') throw new Error('上游超时')
      yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '银行' } }
      yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '支付利息' } }
      yield { type: 'message_stop' }
    })()
  },
}))

const { startTranslate } = await import('../web/src/services/chat/translate.js')
const { useTranslateStore } = await import('../web/src/components/messages/translateState.js')

const rect = { top: 10, left: 20, width: 30, height: 40, bottom: 50, right: 50 } as DOMRect
const input = {
  messageId: 'm1',
  anchorText: 'The bank pays interest',
  context: 'The bank pays interest on deposits every month.',
  rect,
}

// 两层异步生成器逐段吐出，微任务要排很多轮：等一个宏任务一次排空
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  mock.mode = 'ok'
  mock.calls = []
  useTranslateStore.setState({ anchors: [], results: {}, activeId: null, activeRect: null })
})

describe('译文语言按原文语种定（用户 2026-12-16）', () => {
  it('字母为主英译中，否则中译英——不看界面语言', async () => {
    const targetOf = (id: string) =>
      useTranslateStore.getState().anchors.find((anchor) => anchor.id === id)?.target

    const english = startTranslate({ ...input, anchorText: 'Compound interest grows fast' })
    const chinese = startTranslate({ ...input, anchorText: '复利增长得很快' })
    const tie = startTranslate({ ...input, anchorText: 'AI 复利' })
    const numbers = startTranslate({ ...input, anchorText: '2026-12-16' })
    await flush()

    expect(targetOf(english)).toBe('中文')
    expect(targetOf(chinese)).toBe('English')
    expect(targetOf(tie), '一样多不算字母为主').toBe('English')
    expect(targetOf(numbers), '一个字母都没有按中译英').toBe('English')
  })
})

describe('startTranslate', () => {
  it('译文流式落库并收尾，请求里带着上下文', async () => {
    const id = startTranslate(input)
    expect(useTranslateStore.getState().activeId).toBe(id)
    expect(useTranslateStore.getState().results[id]?.status).toBe('loading')

    await flush()

    const state = useTranslateStore.getState()
    expect(state.results[id]).toEqual({ translation: '银行支付利息', status: 'done' })
    expect(state.anchors).toEqual([
      { id, messageId: 'm1', anchorText: 'The bank pays interest', target: '中文' },
    ])
    expect(JSON.stringify(mock.calls[0])).toContain('pays interest on deposits every month')
  })

  it('同一段原文再点翻译：只重开浮层，不重复请求', async () => {
    const first = startTranslate(input)
    await flush()
    const second = startTranslate(input)
    await flush()

    expect(second).toBe(first)
    expect(mock.calls).toHaveLength(1)
    expect(useTranslateStore.getState().activeId).toBe(first)
  })

  it('失败时记下原因，之后可以重试', async () => {
    mock.mode = 'error'
    const id = startTranslate(input)
    await flush()
    expect(useTranslateStore.getState().results[id]?.status).toBe('error')
    expect(useTranslateStore.getState().results[id]?.error).toContain('上游超时')

    mock.mode = 'ok'
    const retry = startTranslate(input)
    await flush()
    expect(retry).toBe(id)
    expect(useTranslateStore.getState().results[id]?.status).toBe('done')
    expect(mock.calls).toHaveLength(2)
  })
})
