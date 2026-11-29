// @vitest-environment jsdom
/**
 * 视图切换：聊天与实验是两个独立引擎，切换只换渲染树。
 * 这里只锁状态层与文案 key 的存在性，不渲染整棵树（App 依赖 IndexedDB）。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { setAppView, useAppView } from '../web/src/app/viewState'
import { zh } from '../web/src/i18n/zh'
import { en } from '../web/src/i18n/en'

beforeEach(() => setAppView('chat'))
afterEach(() => setAppView('chat'))

describe('视图切换状态', () => {
  it('默认停在聊天视图', () => {
    expect(useAppView.getState().view).toBe('chat')
  })

  it('可切到实验视图再切回', () => {
    setAppView('agent')
    expect(useAppView.getState().view).toBe('agent')
    setAppView('chat')
    expect(useAppView.getState().view).toBe('chat')
  })

  it('切换器文案中英都齐', () => {
    for (const key of ['viewChat', 'viewAgent'] as const) {
      expect(zh[key]).toBeTruthy()
      expect(en[key]).toBeTruthy()
    }
  })
})

describe('实验区文案完整性', () => {
  it('中英 key 集合一致，不留单语遗漏', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort())
  })
})
