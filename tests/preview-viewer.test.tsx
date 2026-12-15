// @vitest-environment jsdom
/**
 * 「在应用内打开」（用户 2026-12-15）。
 *
 * 原来预览层只有下载：手机上要先下载、再去文件管理器里找、再挑 App 打开，
 * 才能看到 HTML 的实际效果、PDF 的内容。现在多一个入口：
 * - HTML/图片/音视频 → 全屏 iframe（sandbox，不给 same-origin）；
 * - PDF → pdf.js 自己画（Android WebView 没有内置 PDF 阅读器，iframe 只会空白）。
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  // jsdom 没有 IntersectionObserver：PdfView 的按需渲染靠它
  ;(globalThis as Record<string, unknown>).IntersectionObserver =
    (globalThis as Record<string, unknown>).IntersectionObserver ??
    class {
      private callback: IntersectionObserverCallback
      constructor(callback: IntersectionObserverCallback) {
        this.callback = callback
      }
      observe() {
        this.callback([{ isIntersecting: true } as IntersectionObserverEntry], this as never)
      }
      unobserve() {}
      disconnect() {}
    }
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

// 查看地址要现换令牌：jsdom 里不能真发请求
vi.mock('../web/src/agent/api.js', () => ({
  mintViewToken: async () => 'tok',
  getActiveConn: () => '',
  activeConnHeaders: () => ({}),
}))

// pdf.js 真身要 worker 与 canvas，jsdom 里都跑不起来：只验接线
vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: vi.fn(() => ({
    promise: Promise.resolve({
      numPages: 2,
      getPage: async () => ({
        getViewport: () => ({ width: 600, height: 800 }),
        render: () => ({ promise: Promise.resolve() }),
      }),
      destroy: async () => {},
    }),
  })),
}))

const { PreviewLayer } = await import('../web/src/components/preview/PreviewLayer')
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
  document.querySelectorAll('[data-file-preview], [data-file-viewer]').forEach((node) => node.remove())
})

const openInAppButton = () =>
  document.querySelector('[aria-label="在应用内打开"]') as HTMLButtonElement | null

const open = (target: Parameters<ReturnType<typeof usePreviewState.getState>['open']>[0]) => {
  act(() => {
    usePreviewState.getState().open(target)
  })
  act(() => root.render(<PreviewLayer />))
}

describe('在应用内打开', () => {
  it('HTML 文件给出来源切换：点开走 iframe，且带 sandbox', async () => {
    open({
      kind: 'text',
      filename: 'report.html',
      text: '<h1>hello</h1>',
      viewUrl: '/api/agent/files/view/_/proj1/wsp_1/3/report.html',
    })

    expect(openInAppButton(), 'HTML 应该能按网页打开，而不只是看源码').not.toBeNull()
    await act(async () => {
      openInAppButton()!.click()
      await Promise.resolve()
    })

    const frame = document.querySelector('[data-viewer-frame]') as HTMLIFrameElement | null
    expect(frame).not.toBeNull()
    // 令牌插在 view 之后：sandbox iframe 带不了 Cookie，只能靠它鉴权
    expect(frame!.getAttribute('src')).toBe('/api/agent/files/view/tok/_/proj1/wsp_1/3/report.html')
    // 不加 allow-same-origin：里面的脚本碰不到应用的 localStorage 与令牌
    expect(frame!.getAttribute('sandbox')).toBe(
      'allow-scripts allow-forms allow-popups allow-modals',
    )
  })

  it('PDF 交给 pdf.js，不走 iframe（WebView 没有 PDF 阅读器）', async () => {
    open({
      kind: 'unsupported',
      filename: '报表.pdf',
      note: '二进制文件',
      viewUrl: '/api/agent/files/view/_/proj1/wsp_1/3/%E6%8A%A5%E8%A1%A8.pdf',
    })

    expect(openInAppButton()).not.toBeNull()
    await act(async () => {
      openInAppButton()!.click()
      await Promise.resolve()
    })

    expect(document.querySelector('[data-pdf-view]'), 'PDF 要用渲染器画').not.toBeNull()
    expect(document.querySelector('[data-viewer-frame]')).toBeNull()
  })


  it('文本正文标了可选区（否则系统复制菜单会被壳立刻关掉）', () => {
    open({ kind: 'text', filename: 'a.txt', text: '正文内容' })
    expect(document.querySelector('[data-file-preview] [data-select-text]')).not.toBeNull()
  })

  it('iframe 落在可选区里：壳才放行里面的长按复制', async () => {
    open({
      kind: 'text',
      filename: 'report.html',
      text: '<h1>hello</h1>',
      viewUrl: '/api/agent/files/view/_/proj1/wsp_1/3/report.html',
    })
    await act(async () => {
      openInAppButton()!.click()
      await Promise.resolve()
    })

    const frame = document.querySelector('[data-viewer-frame]') as HTMLIFrameElement | null
    // iframe 里的 pointerdown 不会冒泡到父文档；壳判 activeElement 时靠祖先上的标记
    expect(frame?.closest('[data-select-text]'), 'iframe 必须在可选区祖先里').not.toBeNull()
  })

  it('不提供查看地址时不给这个按钮（免得点开是空白）', () => {
    open({ kind: 'text', filename: 'a.txt', text: '正文' })
    expect(openInAppButton()).toBeNull()
  })

  it('关掉查看器回到预览，不连带关掉预览', async () => {
    open({
      kind: 'text',
      filename: 'report.html',
      text: '<h1>hello</h1>',
      viewUrl: '/api/agent/files/view/_/proj1/wsp_1/3/report.html',
    })
    await act(async () => {
      openInAppButton()!.click()
      await Promise.resolve()
    })
    expect(document.querySelector('[data-file-viewer]')).not.toBeNull()

    act(() => {
      ;(document.querySelector('[data-file-viewer] [aria-label="关闭"]') as HTMLButtonElement).click()
    })

    expect(document.querySelector('[data-file-viewer]')).toBeNull()
    expect(document.querySelector('[data-file-preview]'), '预览层应仍在').not.toBeNull()
  })
})
