// @vitest-environment jsdom
/**
 * 正文里的 Markdown 文件链接要能点开预览（用户 2026-12-03）。
 *
 * 现象：agent 发来「下载更新后的 Markdown 文档」，链接是 `asset://<id>.md`，
 * 点上去毫无反应，既不能看也不能存。
 *
 * 根因：图片分支（ImageAsLink）专门把 `asset://` 换成了读取路径，普通链接分支
 * 没有——sanitizeUrl 只放行 http/https/mailto，`asset://` 被清成 undefined，
 * 于是渲染出一个 href 为空的 <a>，点了当然没反应。
 *
 * 期望（用户要求）：像图片那样点开进全屏预览、能返回、预览里有下载按钮。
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
let fetched: string[]

beforeEach(async () => {
  const { setLocale } = await import('../web/src/services/settings')
  setLocale('zh-CN')
  usePreviewState.getState().close()
  fetched = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      fetched.push(String(input))
      return {
        ok: true,
        text: async () => '# 重构建议\n\n正文内容',
      } as Response
    }),
  )
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  usePreviewState.getState().close()
  vi.unstubAllGlobals()
})

const render = (content: string) => {
  act(() => {
    root.render(<Markdown content={content} loading={false} cacheKey="k" disableLink={false} />)
  })
}

describe('asset:// 的 Markdown 文件链接', () => {
  it('不是渲染成空 href 的 <a>，而是可点的入口', () => {
    render('[下载更新后的 Markdown 文档](asset://3de1199a71e59880.md)')

    const anchor = container.querySelector('a[href]')
    expect(anchor, '不能渲染出 href 为空的链接（点了没反应）').toBeNull()
    const entry = container.querySelector('button, [role="button"]')
    expect(entry, '要有一个可点的入口').not.toBeNull()
  })

  it('点开进预览：读回正文，文件名带着 .md，并且带下载按钮', async () => {
    render('[下载更新后的 Markdown 文档](asset://3de1199a71e59880.md)')

    const entry = container.querySelector('button, [role="button"]') as HTMLElement
    await act(async () => {
      entry.click()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(fetched, '要按资产读取路径取正文').toContain('/api/agent/assets/3de1199a71e59880.md')
    const target = usePreviewState.getState().current
    expect(target, '要点开预览').not.toBeNull()
    expect(target?.kind).toBe('text')
    if (target?.kind === 'text') {
      expect(target.text).toContain('重构建议')
      expect(target.filename, '文件名要用链接文字，不是资产哈希').toBe('下载更新后的 Markdown 文档.md')
      expect(target.download, '预览里要有下载入口').toBeTypeOf('function')
    }
  })

  it('图片扩展名的 asset 链接按图片预览，不是当文本读', async () => {
    render('[看图](asset://abc123.png)')

    const entry = container.querySelector('button, [role="button"]') as HTMLElement
    await act(async () => {
      entry.click()
      await Promise.resolve()
    })

    const target = usePreviewState.getState().current
    expect(target?.kind).toBe('image')
    if (target?.kind === 'image') {
      expect(target.src).toBe('/api/agent/assets/abc123.png')
      expect(target.download).toBeTypeOf('function')
    }
  })
})