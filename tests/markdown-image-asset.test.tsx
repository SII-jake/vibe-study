// @vitest-environment jsdom
/**
 * 正文里的图片要真的显示成图片，并且点开能看大图（用户 2026-12-01）。
 *
 * 起因：agent 生成了一张图，会话里连一行字都没有。根因是渲染层把所有图片
 * 降级成链接，而 sanitizeUrl 只放行 http/https/mailto——`asset://` 被清洗成
 * undefined，于是渲染出一个既无文字也无地址的空壳。
 *
 * 用户随后把要求说全了：所有图片都要能预览。所以这里钉住两件事——
 * 资产图换成读取路径、外部图照原址，两者都渲染成 <img> 且都能点开。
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

describe('正文里的图片', () => {
  it('资产图按本服务的读取路径渲染成 <img>', () => {
    render('![橘猫](asset://e8653771375b59aa.png)')

    const found = images()
    expect(found, 'asset:// 图片必须真的渲染出来').toHaveLength(1)
    expect(found[0]?.getAttribute('src')).toBe('/api/agent/assets/e8653771375b59aa.png')
    expect(found[0]?.getAttribute('alt')).toBe('橘猫')
  })

  it('外部图片也渲染成 <img>，不再降级成链接', () => {
    render('![远图](https://example.com/a.png)')

    expect(images()).toHaveLength(1)
    expect(images()[0]?.getAttribute('src')).toBe('https://example.com/a.png')
  })

  it('不留指向上游资产的失效链接', () => {
    render('![橘猫](asset://e8653771375b59aa.png)')
    const hrefs = [...container.querySelectorAll('a')].map((a) => a.getAttribute('href'))
    expect(hrefs.some((href) => href === null || href === '')).toBe(false)
  })

  it('点图把显示中的地址交给预览层', () => {
    render('![橘猫](asset://e8653771375b59aa.png)')
    act(() => {
      images()[0]?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(usePreviewState.getState().current).toEqual({
      kind: 'image',
      src: '/api/agent/assets/e8653771375b59aa.png',
      alt: '橘猫',
    })
  })

  it('正文里的多张图各自独立渲染', () => {
    render('![一](asset://a.png)\n\n![二](asset://b.png)')
    const srcs = images().map((img) => img.getAttribute('src'))
    expect(srcs).toEqual(['/api/agent/assets/a.png', '/api/agent/assets/b.png'])
  })
})
