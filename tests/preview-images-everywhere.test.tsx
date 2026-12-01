// @vitest-environment jsdom
/**
 * 所有图片都要能点开看（用户 2026-12-01）。
 *
 * 原先只有本服务自己的资产图（asset://）在实验区能点开；Markdown 里的
 * http/https 图片被渲染成一个指向图片地址的链接，点了跳出应用。
 * 用户要求：所有的图片都能预览。
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }),
  })
})

const { Markdown } = await import('../web/src/components/markdown/Markdown.js')
const { usePreviewState } = await import('../web/src/components/preview/previewState.js')

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  const { setLocale } = await import('../web/src/services/settings')
  setLocale('zh-CN')
  usePreviewState.getState().close()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  usePreviewState.getState().close()
})

const render = (content: string) => {
  act(() => {
    root.render(<Markdown content={content} loading={false} cacheKey="k" disableLink={false} />)
  })
}

const images = () => [...container.querySelectorAll('img')] as HTMLImageElement[]

describe('Markdown 里的图片一律渲染成图片', () => {
  it('外部 https 图片也内联显示，不再是链接', () => {
    render('![远图](https://example.com/a.png)')

    expect(images(), 'http 图片也要真的显示出来').toHaveLength(1)
    expect(images()[0]?.getAttribute('src')).toBe('https://example.com/a.png')
    expect(images()[0]?.getAttribute('alt')).toBe('远图')
  })

  it('资产图片走本服务的读取路径', () => {
    render('![橘猫](asset://e8653771375b59aa.png)')
    expect(images()[0]?.getAttribute('src')).toBe('/api/agent/assets/e8653771375b59aa.png')
  })

  it('同一段里的多张图各自显示', () => {
    render('![一](https://a.com/1.png)\n\n![二](asset://b.png)')
    expect(images().map((img) => img.getAttribute('src'))).toEqual([
      'https://a.com/1.png',
      '/api/agent/assets/b.png',
    ])
  })
})

describe('点图片打开应用内预览', () => {
  it('外部图片点开交给预览层', () => {
    render('![远图](https://example.com/a.png)')
    act(() => {
      images()[0]?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(usePreviewState.getState().current).toEqual({
      kind: 'image',
      src: 'https://example.com/a.png',
      alt: '远图',
    })
  })

  it('资产图片点开同样走预览层', () => {
    render('![橘猫](asset://abc.png)')
    act(() => {
      images()[0]?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(usePreviewState.getState().current).toMatchObject({
      kind: 'image',
      src: '/api/agent/assets/abc.png',
    })
  })

  it('图片列表里每一项都能点开（不是只有第一张）', () => {
    render('![一](https://a.com/1.png)\n\n![二](https://a.com/2.png)')
    act(() => {
      images()[1]?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(usePreviewState.getState().current).toMatchObject({ src: 'https://a.com/2.png' })
  })
})
