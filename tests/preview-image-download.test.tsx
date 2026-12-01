// @vitest-environment jsdom
/**
 * 图片预览里也要能下载（用户 2026-12-01）。
 *
 * 预览层让图片能看大图、文件能看能下载，但图片那条只做了"看"：全屏里只有
 * 一个关闭按钮。用户要的是"所有图片都能预览"之外，还要能把图拿走。
 *
 * 这里钉住三件事：图片预览一定带下载入口（不依赖调用方记得传）、下载产出的是
 * 图片文件本身、文件名取得合理（优先用调用方给的，否则从地址或 alt 推）。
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
const { imageFileName } = await import('../web/src/components/preview/imageDownload.js')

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
  document.querySelectorAll('[data-image-preview]').forEach((node) => node.remove())
  vi.unstubAllGlobals()
})

const mount = () => {
  act(() => {
    root.render(<PreviewLayer />)
  })
}

/** 预览层里那个下载按钮（图片与文件共用一个 aria-label）。 */
const downloadButton = () =>
  [...document.querySelectorAll<HTMLButtonElement>('[data-image-preview] button')].find((b) =>
    /下载|Download/.test(b.getAttribute('aria-label') ?? ''),
  )

/** 拦下真实下载：记录要存的文件名与字节来源。 */
const captureDownload = () => {
  const seen: string[] = []
  const realClick = HTMLAnchorElement.prototype.click
  const realCreate = URL.createObjectURL
  const realRevoke = URL.revokeObjectURL
  URL.createObjectURL = () => 'blob:stub'
  URL.revokeObjectURL = () => {}
  HTMLAnchorElement.prototype.click = function () {
    seen.push(this.download)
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

describe('文件名怎么取', () => {
  it('地址里有文件名就用它', () => {
    expect(imageFileName('https://a.com/pics/cat.png', '一只猫')).toBe('cat.png')
    expect(imageFileName('/api/agent/assets/e8653771375b59aa.png', '')).toBe(
      'e8653771375b59aa.png',
    )
  })

  it('地址没有可用文件名时退回 alt', () => {
    expect(imageFileName('https://a.com/render?id=9', '窗台上的猫')).toBe('窗台上的猫.png')
  })

  it('都没有时给个不会空着的兜底名', () => {
    expect(imageFileName('https://a.com/', '')).toBe('image.png')
    expect(imageFileName('', '')).toBe('image.png')
  })

  it('带查询串的地址不会把 ?x=1 拼进文件名', () => {
    expect(imageFileName('https://a.com/cat.jpg?w=800', '')).toBe('cat.jpg')
  })

  it('alt 里的路径分隔符不会造出子目录', () => {
    expect(imageFileName('https://a.com/', 'a/b')).toBe('a-b.png')
  })
})

describe('图片预览带下载入口', () => {
  it('调用方没传 download 时也一定有按钮', () => {
    mount()
    act(() => {
      usePreviewState.getState().open({ kind: 'image', src: 'https://a.com/cat.png', alt: '猫' })
    })
    expect(downloadButton(), '图片预览不能只有关闭按钮').toBeTruthy()
  })

  it('给了 download 就用它，不重复取字节', () => {
    mount()
    const explicit = vi.fn()
    act(() => {
      usePreviewState.getState().open({
        kind: 'image',
        src: 'https://a.com/cat.png',
        alt: '猫',
        download: explicit,
      })
    })
    act(() => downloadButton()!.click())
    expect(explicit).toHaveBeenCalled()
  })

  it('没给 download 时自己取字节并产出文件', async () => {
    const capture = captureDownload()
    const fetchMock = vi.fn(async () => ({
      ok: true,
      blob: async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
    }))
    vi.stubGlobal('fetch', fetchMock)
    try {
      mount()
      act(() => {
        usePreviewState.getState().open({ kind: 'image', src: 'https://a.com/cat.png', alt: '猫' })
      })
      await act(async () => {
        downloadButton()!.click()
      })
      expect(fetchMock).toHaveBeenCalledWith('https://a.com/cat.png')
      expect(capture.seen, '要产出以图片名命名的文件').toContain('cat.png')
    } finally {
      capture.restore()
    }
  })

  it('取字节失败也能存下来（退回让浏览器直接取那个地址）', async () => {
    const capture = captureDownload()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('CORS')
      }),
    )
    try {
      mount()
      act(() => {
        usePreviewState.getState().open({ kind: 'image', src: 'https://a.com/cat.png', alt: '猫' })
      })
      await act(async () => {
        downloadButton()!.click()
      })
      expect(capture.seen, '取不到字节也不能什么都不发生').toContain('cat.png')
    } finally {
      capture.restore()
    }
  })

  it('资产图的下载用同一张图，不是别处的地址', async () => {
    const capture = captureDownload()
    const fetchMock = vi.fn(async () => ({
      ok: true,
      blob: async () => new Blob([new Uint8Array([9])], { type: 'image/png' }),
    }))
    vi.stubGlobal('fetch', fetchMock)
    try {
      mount()
      act(() => {
        usePreviewState.getState().open({
          kind: 'image',
          src: '/api/agent/assets/abc.png',
          alt: '',
        })
      })
      await act(async () => {
        downloadButton()!.click()
      })
      expect(fetchMock).toHaveBeenCalledWith('/api/agent/assets/abc.png')
      expect(capture.seen).toContain('abc.png')
    } finally {
      capture.restore()
    }
  })
})
