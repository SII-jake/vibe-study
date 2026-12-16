// @vitest-environment jsdom
/**
 * 译文要在原文上留记号，点记号能重开浮层（用户 2026-12-16）。
 *
 * 记号走渲染层按原文定位（与追问下划线同一条路）：正文重排、流式刷新后记号
 * 还在；译文每落一个字时记号数组的引用不变，整棵正文树不必跟着重排。
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    onchange: null,
    dispatchEvent: () => false,
  }),
})

const { Markdown } = await import('../web/src/components/markdown/Markdown.js')
const { useTranslateStore } = await import('../web/src/components/messages/translateState.js')

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  useTranslateStore.setState({ anchors: [], results: {}, activeId: null, activeRect: null })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const mark = (id: string, anchorText: string) => ({ id, messageId: 'm1', anchorText, target: '中文' })

const render = (content: string, translateMarks: ReturnType<typeof mark>[]) =>
  act(() => {
    root.render(
      <Markdown
        content={content}
        loading={false}
        cacheKey="t1"
        disableLink={false}
        translateMarks={translateMarks}
      />,
    )
  })

describe('原文上的翻译记号', () => {
  it('被翻译的那段带上 data-translate-id，只包住那撮文字', () => {
    render('第一段正文，这里有一段被翻译过的文字。', [mark('tr1', '被翻译过的文字')])
    const marked = container.querySelector('[data-translate-id="tr1"]') as HTMLElement
    expect(marked).toBeTruthy()
    expect(marked.textContent).toBe('被翻译过的文字')
    expect(container.querySelectorAll('[data-translate-id]')).toHaveLength(1)
  })

  it('点记号重开浮层（带记号自身的位置）', () => {
    render('这里有一段被翻译过的文字。', [mark('tr1', '被翻译过的文字')])
    const marked = container.querySelector('[data-translate-id="tr1"]') as HTMLElement
    act(() => {
      marked.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    const state = useTranslateStore.getState()
    expect(state.activeId).toBe('tr1')
    expect(state.activeRect, '浮层要贴着记号').not.toBeNull()
  })

  it('跨段落选区按换行拆段，逐段都留下记号', () => {
    render('第一段里有句话。\n\n第二段里也有句话。', [mark('tr1', '第一段里有句话\n第二段里也有句话')])
    const marked = [...container.querySelectorAll('[data-translate-id="tr1"]')]
    expect(marked).toHaveLength(2)
    expect(marked.map((node) => node.textContent)).toEqual(['第一段里有句话', '第二段里也有句话'])
  })

  it('正文里找不到的原文不留记号（宁可没有，也不钉到不相干的位置）', () => {
    render('正文里没有这句话。', [mark('tr1', '别处才有的文字')])
    expect(container.querySelector('[data-translate-id]')).toBeNull()
  })

  it('没有翻译过时正文不带任何记号', () => {
    render('普通正文。', [])
    expect(container.querySelector('[data-translate-id]')).toBeNull()
  })
})
