// @vitest-environment jsdom
/**
 * 文本文件要能预览（用户 2026-12-01：Markdown / TXT 文件还是打不开）。
 *
 * 现状：点正文里的相对路径，读回内容后直接触发下载，没有预览这条路。
 * 期望：文本在应用内摊开给看，同时保留下载；读不了的类型如实说明。
 *
 * 预览层已统一到 components/preview 并由 App 挂一份，这里按新架构验：
 * 内容是"塞进全局预览状态"，再由 PreviewLayer 渲染出来。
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

const { PreviewLayer } = await import('../web/src/components/preview/PreviewLayer')
const { usePreviewState } = await import('../web/src/components/preview/previewState.js')
const { openPreviewFromContent, isTextLike } = await import(
  '../web/src/components/preview/fromFile.js'
)
const { toPreview, decodeFileResponse } = await import('../web/src/agent/files')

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
  document.querySelectorAll('[data-file-preview]').forEach((node) => node.remove())
})

const layer = () => document.querySelector('[data-file-preview]')
const layerButtons = () =>
  [...document.querySelectorAll<HTMLButtonElement>('[data-file-preview] button')]

const textFile = {
  kind: 'text' as const,
  text: '第一行\n第二行',
  mimeType: 'text/plain',
  filename: 'note.txt',
  truncated: false,
}

/** 真实应用里 App 就挂这一层。 */
const mountLayer = () => {
  act(() => {
    root.render(<PreviewLayer />)
  })
}

describe('读取结果转成可预览的内容', () => {
  it('文本文件给出正文与文件名', () => {
    const preview = toPreview({
      kind: 'text',
      text: '# 标题',
      mimeType: 'text/markdown',
      filename: 'a.md',
      truncated: false,
    })
    expect(preview).toEqual({ kind: 'text', filename: 'a.md', text: '# 标题', truncated: false })
  })

  it('图片文件给出可直接渲染的 data URL', () => {
    const preview = toPreview({
      kind: 'image',
      base64: 'aGk=',
      mimeType: 'image/png',
      filename: 'y.png',
    })
    expect(preview).toMatchObject({ kind: 'image', filename: 'y.png' })
    if (preview.kind === 'image') expect(preview.src).toBe('data:image/png;base64,aGk=')
  })

  it('读不了的类型仍落到 unsupported，不假装能看', () => {
    expect(toPreview({ kind: 'unsupported', reason: 'binary' })).toEqual({
      kind: 'unsupported',
      reason: 'binary',
    })
  })
})

describe('文本文件预览', () => {
  it('把正文完整显示出来（换行不能塌成一行）', () => {
    mountLayer()
    act(() => openPreviewFromContent(textFile, 'note.txt'))

    const body = layer()?.querySelector('pre')
    expect(body, '预览层里要有正文区').toBeTruthy()
    expect(body?.textContent).toBe('第一行\n第二行')
  })

  it('标题显示文件名，便于确认打开的是哪个', () => {
    mountLayer()
    act(() => openPreviewFromContent(textFile, 'note.txt'))
    expect(layer()?.textContent).toContain('note.txt')
  })

  it('给了下载入口，不预览也能拿到原文件', () => {
    mountLayer()
    act(() => openPreviewFromContent(textFile, 'note.txt'))
    const download = layerButtons().find((b) => /下载/.test(b.getAttribute('aria-label') ?? ''))
    expect(download, '预览层里要有下载按钮').toBeTruthy()
  })

  it('点下载真的产出文件（不是只有个按钮）', () => {
    const clicks: string[] = []
    const realClick = HTMLAnchorElement.prototype.click
    // jsdom 没有 createObjectURL；不桩的话 triggerDownload 在点下去那一刻就抛错
    const realCreate = URL.createObjectURL
    const realRevoke = URL.revokeObjectURL
    URL.createObjectURL = () => 'blob:stub'
    URL.revokeObjectURL = () => {}
    HTMLAnchorElement.prototype.click = function () {
      clicks.push(this.download)
    }
    try {
      mountLayer()
      act(() => openPreviewFromContent(textFile, 'note.txt'))
      const download = layerButtons().find((b) => /下载/.test(b.getAttribute('aria-label') ?? ''))
      act(() => download!.click())
    } finally {
      HTMLAnchorElement.prototype.click = realClick
      URL.createObjectURL = realCreate
      URL.revokeObjectURL = realRevoke
    }
    expect(clicks, '点下载要以原文件名产出').toContain('note.txt')
  })

  it('被截断的文件要说明只显示了开头，不让人以为文件就这么短', () => {
    mountLayer()
    act(() => openPreviewFromContent({ ...textFile, truncated: true }, 'note.txt'))
    expect(layer()?.textContent).toMatch(/截断|只显示|开头/)
  })

  it('点关闭按钮收起预览', () => {
    mountLayer()
    act(() => openPreviewFromContent(textFile, 'note.txt'))
    const close = layerButtons().find((b) => /关闭/.test(b.getAttribute('aria-label') ?? ''))
    expect(close).toBeTruthy()
    act(() => close!.click())
    expect(usePreviewState.getState().current).toBeNull()
  })

  it('按 Esc 也能收起', () => {
    mountLayer()
    act(() => openPreviewFromContent(textFile, 'note.txt'))
    expect(layer()).toBeTruthy()
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(usePreviewState.getState().current).toBeNull()
  })

  it('图片内容按图片显示，不塞进文本框', () => {
    mountLayer()
    act(() =>
      openPreviewFromContent(
        { kind: 'image', base64: 'aGk=', mimeType: 'image/png', filename: 'y.png' },
        'y.png',
      ),
    )
    const img = document.querySelector('[data-image-preview] img') as HTMLImageElement | null
    expect(img, '图片要渲染成 img').toBeTruthy()
    expect(img?.getAttribute('src')).toBe('data:image/png;base64,aGk=')
  })
})

/**
 * 上传的附件只有地址、没有结构化内容，要按 mime 与扩展名判断能不能当文本摊开。
 */
describe('只有地址时判断能否当文本看', () => {
  it('text/* 与常见代码/配置文件都算文本', () => {
    expect(isTextLike('text/markdown', 'a.md')).toBe(true)
    expect(isTextLike('text/plain', 'a.txt')).toBe(true)
    expect(isTextLike('', 'a.md')).toBe(true)
    expect(isTextLike('', 'a.py')).toBe(true)
    expect(isTextLike('application/octet-stream', 'a.json')).toBe(true)
  })

  it('PDF、压缩包、无扩展名的二进制不算文本', () => {
    expect(isTextLike('application/pdf', 'a.pdf')).toBe(false)
    expect(isTextLike('application/zip', 'a.zip')).toBe(false)
    expect(isTextLike('application/octet-stream', 'blob')).toBe(false)
  })
})

/**
 * 解码这一层要把上游的截断标记带出来，否则预览层无从提示。
 */
describe('截断标记', () => {
  it('上游说 truncated 就照实带出来', () => {
    const decoded = decodeFileResponse(
      { kind: 'text', content: 'x', truncated: true, path: 'big.md' },
      'big.md',
    )
    expect(decoded.kind === 'text' && decoded.truncated).toBe(true)
  })

  it('没给 truncated 时按未截断处理', () => {
    const decoded = decodeFileResponse({ kind: 'text', content: 'x' }, 'a.md')
    expect(decoded.kind === 'text' && decoded.truncated).toBe(false)
  })
})
