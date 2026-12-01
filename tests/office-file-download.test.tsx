// @vitest-environment jsdom
/**
 * PDF、Word、Excel 这类办公文件也要能下载（用户 2026-12-01）。
 *
 * 之前它们是"按钮在、点下去什么都不发生"：/workspace/files/read 对二进制只回
 * 元数据（kind: binary，不带字节），下载逻辑拿到这种结果直接 return。
 *
 * 现在原件走 /api/agent/files/raw（转发层已接）；预览层要说明"看不了但能下载"，
 * 且下载必须真的产出文件，不是又一次静默失败。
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
const { openPreviewFromContent, openPreviewFromUrl } = await import(
  '../web/src/components/preview/fromFile.js'
)
const { buildRawFileUrl } = await import('../web/src/agent/files')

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
  vi.unstubAllGlobals()
})

const mount = () => {
  act(() => {
    root.render(<PreviewLayer />)
  })
}

const layer = () => document.querySelector('[data-file-preview]')
const layerButtons = () => [
  ...document.querySelectorAll<HTMLButtonElement>('[data-file-preview] button'),
]

/** 拦下真实下载：记录文件名与要取的地址。 */
const captureDownload = () => {
  const seen: { name: string; href: string }[] = []
  const realClick = HTMLAnchorElement.prototype.click
  const realCreate = URL.createObjectURL
  const realRevoke = URL.revokeObjectURL
  URL.createObjectURL = () => 'blob:stub'
  URL.revokeObjectURL = () => {}
  HTMLAnchorElement.prototype.click = function () {
    seen.push({ name: this.download, href: this.href })
  }
  return {
    seen,
    restore: () => {
      HTMLAnchorElement.prototype.click = realClick
      URL.createObjectURL = realCreate
      URL.revokeObjectURL = realRevoke
    },
  }
}

/** 上游对 PDF/docx/xlsx 的 read 返回：只有元数据，没有字节。 */
const binaryContent = (reason = 'Binary files do not have a text preview') =>
  ({ kind: 'unsupported' as const, reason })

describe('原件下载地址', () => {
  const workspace = { id: 'wsp_1', generation: 3 }

  it('指向 raw 路由，四个参数齐全', () => {
    expect(buildRawFileUrl(workspace, 'docs/报表.pdf', 'proj1')).toBe(
      '/api/agent/files/raw?scopeID=proj1&workspaceID=wsp_1&workspaceGeneration=3&path=docs%2F%E6%8A%A5%E8%A1%A8.pdf',
    )
  })

  it('没有工作区时返回 null，不拼一个注定失败的地址', () => {
    expect(buildRawFileUrl(null, 'a.pdf', 'proj1')).toBeNull()
  })
})

describe('看不了的办公文件：说明 + 能下载', () => {
  it('说明是人话，不是上游的英文原因或 MIME', () => {
    mount()
    act(() =>
      openPreviewFromContent(
        binaryContent(),
        '报表.pdf',
        '/api/agent/files/raw?scopeID=proj1&path=x',
      ),
    )
    const text = layer()?.textContent ?? ''
    expect(text).toContain('报表.pdf')
    expect(text).toMatch(/没法在应用内查看/)
    expect(text, '不该把上游英文原因原样甩给用户').not.toContain('Binary files do not have')
  })

  it('点下载真的产出文件，文件名是原文件名', () => {
    const capture = captureDownload()
    try {
      mount()
      act(() =>
        openPreviewFromContent(
          binaryContent(),
          '季度报表.xlsx',
          '/api/agent/files/raw?scopeID=proj1&path=x',
        ),
      )
      const download = layerButtons().find((b) =>
        /下载/.test(b.getAttribute('aria-label') ?? ''),
      )
      expect(download, '办公文件也要有下载入口').toBeTruthy()
      act(() => download!.click())
      expect(capture.seen.map((s) => s.name)).toContain('季度报表.xlsx')
    } finally {
      capture.restore()
    }
  })

  it('下载取的是 raw 原件，不是读取接口', () => {
    const capture = captureDownload()
    try {
      mount()
      const raw = '/api/agent/files/raw?scopeID=proj1&workspaceID=wsp_1&workspaceGeneration=1&path=a.pdf'
      act(() => openPreviewFromContent(binaryContent(), 'a.pdf', raw))
      act(() => layerButtons().find((b) => /下载/.test(b.getAttribute('aria-label') ?? ''))!.click())
      expect(capture.seen[0]?.href).toContain('/api/agent/files/raw')
      expect(capture.seen[0]?.href).not.toContain('/api/agent/files?')
    } finally {
      capture.restore()
    }
  })

  it('上传的附件看不了时也给同样的说明', async () => {
    mount()
    await act(async () => {
      await openPreviewFromUrl('blob:abc', '合同.docx', 'application/vnd.openxmlformats')
    })
    const text = layer()?.textContent ?? ''
    expect(text).toContain('合同.docx')
    expect(text).toMatch(/没法在应用内查看/)
    expect(text, '不该把 MIME 原文甩给用户').not.toContain('application/vnd.openxmlformats')
  })
})

/**
 * 大文本被截断时，下载不能只存前半截。
 *
 * 读取接口按行数上限截断（实测 icon-nodes.json：42594 行只回 26808 字符），
 * 预览里已经注明"只显示了开头"。下载若还拿这份截断内容编码，用户存下来的
 * 就是一个静默残缺的文件——比看不到更坏，因为他会以为拿到了全部。
 */
describe('截断的文本：预览可以短，下载必须全', () => {
  const truncatedText = {
    kind: 'text' as const,
    text: '# 开头\n...',
    mimeType: 'application/json',
    filename: 'big.json',
    truncated: true,
  }

  it('截断时下载指向原件，不是已读回的那半段', () => {
    const capture = captureDownload()
    try {
      mount()
      const raw = '/api/agent/files/raw?scopeID=proj1&workspaceID=wsp_1&workspaceGeneration=1&path=big.json'
      act(() => openPreviewFromContent(truncatedText, 'big.json', raw))
      act(() => layerButtons().find((b) => /下载/.test(b.getAttribute('aria-label') ?? ''))!.click())
      expect(capture.seen[0]?.href).toContain('/api/agent/files/raw')
      expect(capture.seen[0]?.name).toBe('big.json')
    } finally {
      capture.restore()
    }
  })

  it('没截断时仍用已读回的字节，不重复请求原件', () => {
    const capture = captureDownload()
    try {
      mount()
      // 内容自带真实文件名：这正是没截断时该用的那份字节
      act(() =>
        openPreviewFromContent(
          { ...truncatedText, filename: 'small.json', truncated: false },
          'small.json',
          '/api/agent/files/raw?scopeID=proj1&path=small.json',
        ),
      )
      act(() => layerButtons().find((b) => /下载/.test(b.getAttribute('aria-label') ?? ''))!.click())
      expect(capture.seen[0]?.name).toBe('small.json')
      expect(capture.seen[0]?.href).toContain('blob:')
    } finally {
      capture.restore()
    }
  })

  it('看不了又拿不到原件时不给下载按钮，而不是给个死按钮', () => {
    mount()
    act(() => openPreviewFromContent(binaryContent(), 'x.pdf'))
    const download = layerButtons().find((b) => /下载/.test(b.getAttribute('aria-label') ?? ''))
    expect(download, '没有可下载的东西就不该出现下载按钮').toBeUndefined()
  })
})
