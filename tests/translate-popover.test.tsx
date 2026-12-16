// @vitest-environment jsdom
/**
 * 译文浮层（用户 2026-12-16）：结果显示在浮层里，点别处关闭。
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const { TranslatePopover } = await import('../web/src/components/messages/TranslatePopover.js')
const { useTranslateStore } = await import('../web/src/components/messages/translateState.js')

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

const rect = { top: 200, left: 100, width: 88, height: 24, bottom: 224, right: 188 } as DOMRect

beforeEach(() => {
  useTranslateStore.setState({
    anchors: [{ id: 'tr1', messageId: 'm1', anchorText: 'The bank pays interest', target: '中文' }],
    results: { tr1: { translation: '银行支付利息', status: 'done' } },
    activeId: 'tr1',
    activeRect: rect,
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const render = () => act(() => root.render(<TranslatePopover />))
const popover = () => container.querySelector('[data-translate-popover]') as HTMLElement | null

describe('译文浮层', () => {
  it('显示译文语言、原文与译文', () => {
    render()
    const text = popover()!.textContent ?? ''
    expect(text).toContain('中文')
    expect(text).toContain('The bank pays interest')
    expect(text).toContain('银行支付利息')
  })

  it('没开的时候什么都不渲染', () => {
    useTranslateStore.setState({ activeId: null, activeRect: null })
    render()
    expect(popover()).toBeNull()
  })

  it('还在生成时给等待提示', () => {
    useTranslateStore.setState({ results: { tr1: { translation: '', status: 'loading' } } })
    render()
    expect(popover()!.textContent).toContain('翻译中')
  })

  it('失败时如实说明原因', () => {
    useTranslateStore.setState({
      results: { tr1: { translation: '', status: 'error', error: '网络异常' } },
    })
    render()
    expect(popover()!.textContent).toContain('网络异常')
  })

  it('点浮层外面关闭；点浮层里面不关', () => {
    render()
    act(() => {
      popover()!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(useTranslateStore.getState().activeId, '点里面不该关').toBe('tr1')

    act(() => {
      ;(container.querySelector('[data-translate-layer]') as HTMLElement).dispatchEvent(
        new MouseEvent('click', { bubbles: true }),
      )
    })
    expect(useTranslateStore.getState().activeId, '点外面要关').toBeNull()
  })
})
