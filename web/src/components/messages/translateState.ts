/**
 * 选区翻译的标记与译文（用户 2026-12-16：操作条加「翻译」，译完在原文上留记号）。
 *
 * 标记（anchors）与译文（results）分开放：译文是流式增长的，标记决定原文上哪一段
 * 要画可点开的记号——分开存，译文每落一个字时 anchors 的引用都不变，
 * 渲染层不必跟着重排整棵正文树。
 *
 * 这里只存状态，不发请求：发起翻译在 services/chat/translate.ts。
 */
import { create } from 'zustand'

/** 原文上的一个翻译标记：点它能重开译文浮层 */
export type TranslateAnchor = {
  id: string
  messageId: string
  /** 被翻译的原文（渲染层按它在块文本内定位） */
  anchorText: string
  /** 译文语言的可读名（中文 / English），浮层标题用 */
  target: string
}

export type TranslateResult = {
  translation: string
  status: 'loading' | 'done' | 'error'
  error?: string
}

type TranslateState = {
  anchors: TranslateAnchor[]
  results: Record<string, TranslateResult>
  /** 当前打开的译文浮层；null = 没开 */
  activeId: string | null
  /** 浮层锚定的矩形（选区矩形，或点标记时标记自身的矩形） */
  activeRect: DOMRect | null
  add: (anchor: TranslateAnchor) => void
  begin: (id: string) => void
  append: (id: string, chunk: string) => void
  finish: (id: string) => void
  fail: (id: string, message: string) => void
  open: (id: string, rect: DOMRect) => void
  close: () => void
}

export const useTranslateStore = create<TranslateState>((set) => ({
  anchors: [],
  results: {},
  activeId: null,
  activeRect: null,
  add: (anchor) => set((state) => ({ anchors: [...state.anchors, anchor] })),
  begin: (id) =>
    set((state) => ({ results: { ...state.results, [id]: { translation: '', status: 'loading' } } })),
  append: (id, chunk) =>
    set((state) => {
      const current = state.results[id]
      return {
        results: {
          ...state.results,
          [id]: {
            translation: (current?.translation ?? '') + chunk,
            status: 'loading',
          },
        },
      }
    }),
  finish: (id) =>
    set((state) => ({
      results: {
        ...state.results,
        [id]: { ...(state.results[id] ?? { translation: '' }), status: 'done' },
      },
    })),
  fail: (id, message) =>
    set((state) => ({
      results: {
        ...state.results,
        [id]: { translation: state.results[id]?.translation ?? '', status: 'error', error: message },
      },
    })),
  open: (id, rect) => set({ activeId: id, activeRect: rect }),
  close: () => set({ activeId: null, activeRect: null }),
}))

/**
 * 译成哪种语言（用户 2026-12-16）：主要是字母就英译中，否则中译英。
 *
 * 只数汉字与拉丁字母：字母比汉字多算「字母为主」；一样多、或一个字母都没有
 * （纯数字、符号、空串）都算「不是字母为主」，走中译英。不看界面语言。
 */
export const targetLanguageOf = (text: string): { code: 'zh' | 'en'; label: string } => {
  const cjk = (text.match(/[\u4e00-\u9fff]/g) ?? []).length
  const latin = (text.match(/[A-Za-z]/g) ?? []).length
  return latin > cjk ? { code: 'zh', label: '中文' } : { code: 'en', label: 'English' }
}
