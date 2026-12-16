/**
 * 选区翻译的状态与语言判定（用户 2026-12-16：操作条加「翻译」）。
 *
 * 译完之后原文上要留一个可点开的标记，所以标记（anchors）与译文（results）
 * 分开存：译文流式增长时 anchors 的引用不变，渲染层才不会每个字重排一遍。
 */
import { beforeEach, describe, expect, it } from 'vitest'

import {
  targetLanguageOf,
  useTranslateStore,
} from '../web/src/components/messages/translateState.js'

const reset = () =>
  useTranslateStore.setState({ anchors: [], results: {}, activeId: null, activeRect: null })

beforeEach(reset)

describe('targetLanguageOf：译成界面语言；原文已经是界面语言就译成另一种', () => {
  it('中文界面 + 英文原文 → 中文', () => {
    expect(targetLanguageOf('Compound interest grows fast', 'zh-CN').label).toBe('中文')
  })

  it('中文界面 + 中文原文 → 英文', () => {
    expect(targetLanguageOf('复利增长得很快', 'zh-CN').label).toBe('English')
  })

  it('英文界面 + 中文原文 → 英文', () => {
    expect(targetLanguageOf('复利增长得很快', 'en-US').label).toBe('English')
  })

  it('英文界面 + 英文原文 → 中文', () => {
    expect(targetLanguageOf('Compound interest grows fast', 'en-US').label).toBe('中文')
  })

  it('空原文按界面语言', () => {
    expect(targetLanguageOf('', 'zh-CN').label).toBe('中文')
    expect(targetLanguageOf('', 'en-US').label).toBe('English')
  })
})

describe('翻译标记与译文', () => {
  it('流式增长只动 results，anchors 引用不变（渲染层不跟着重排）', () => {
    const store = useTranslateStore.getState()
    store.add({ id: 'tr1', messageId: 'm1', anchorText: '原文', target: '中文' })
    store.begin('tr1')
    const anchorsBefore = useTranslateStore.getState().anchors

    store.append('tr1', '译')
    store.append('tr1', '文')

    const state = useTranslateStore.getState()
    expect(state.results.tr1?.translation).toBe('译文')
    expect(state.results.tr1?.status).toBe('loading')
    expect(state.anchors).toBe(anchorsBefore)
  })

  it('结束与失败各有终态', () => {
    const store = useTranslateStore.getState()
    store.add({ id: 'tr1', messageId: 'm1', anchorText: '原文', target: '中文' })
    store.begin('tr1')
    store.append('tr1', '译文')
    store.finish('tr1')
    expect(useTranslateStore.getState().results.tr1?.status).toBe('done')

    store.begin('tr2')
    store.fail('tr2', '网络异常')
    expect(useTranslateStore.getState().results.tr2).toEqual({
      translation: '',
      status: 'error',
      error: '网络异常',
    })
  })

  it('打开与关闭只影响浮层，不丢标记（标记是重开浮层的入口）', () => {
    const store = useTranslateStore.getState()
    store.add({ id: 'tr1', messageId: 'm1', anchorText: '原文', target: '中文' })
    const rect = { top: 10, left: 20, width: 30, height: 40, bottom: 50, right: 50 } as DOMRect

    store.open('tr1', rect)
    expect(useTranslateStore.getState().activeId).toBe('tr1')
    expect(useTranslateStore.getState().activeRect).toBe(rect)

    store.close()
    const state = useTranslateStore.getState()
    expect(state.activeId).toBeNull()
    expect(state.anchors, '关掉浮层后原文上的标记还在').toHaveLength(1)
  })
})
