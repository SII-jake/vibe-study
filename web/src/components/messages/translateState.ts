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

import type { Locale } from '../../services/settings.js'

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
 * 译成哪种语言。
 *
 * 口径：译成界面语言；原文本身已经是界面语言时，译成另一种（中文界面读英文原文
 * → 中文；读中文原文 → 英文；英文界面反之）。只数汉字与拉丁字母的占比，不做语种
 * 识别；两种一样多（或一个都没有）判不出语种，就按界面语言走。
 */
export const targetLanguageOf = (text: string, locale: Locale): { code: 'zh' | 'en'; label: string } => {
  const zh = { code: 'zh', label: '中文' } as const
  const en = { code: 'en', label: 'English' } as const
  const cjk = (text.match(/[\u4e00-\u9fff]/g) ?? []).length
  const latin = (text.match(/[A-Za-z]/g) ?? []).length
  if (cjk === latin) return locale === 'zh-CN' ? zh : en
  return cjk > latin ? en : zh
}
