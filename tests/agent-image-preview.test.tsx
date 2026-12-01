// @vitest-environment jsdom
/**
 * 上传的图片要能点开看大图（用户 2026-11-30）。
 *
 * 现状：图片只是一张缩略图（消息里 320px 封顶、草稿区 56×56），点了没反应。
 * 截屏发出去以后自己都看不清写了什么。
 *
 * 期望：点缩略图 → 全屏预览；点遮罩或按 Esc 关闭。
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

const { PartAttachment } = await import('../web/src/agent/components/parts')
const { useBackGestureSider } = await import('../web/src/app/backGesture.js')
const { useMobileSider, closeMobileSider } = await import(
  '../web/src/components/sider/mobileSiderState.js'
)

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  const { setLocale } = await import('../web/src/services/settings')
  setLocale('zh-CN')
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const attachment = {
  id: 'prt_a',
  sessionID: 'ses_a',
  messageID: 'msg_a',
  type: 'attachment' as const,
  mime: 'image/png',
  url: 'asset://shot.png',
  filename: 'shot.png',
}

/**
 * 预览层里的图。
 *
 * 不能用 `body > div img` 找：正文容器本身就是 body 的直接子节点，
 * 那样会把缩略图一起匹配进来，断言永远为 1，测不出"有没有真的弹预览"。
 * 所以预览层自带 data-image-preview 标记，只认它里面的图。
 */
const previewImages = () =>
  [...document.querySelectorAll('[data-image-preview] img')] as HTMLImageElement[]

describe('图片可点开预览', () => {
  it('点缩略图后出现全屏预览，且用的是同一张图', () => {
    act(() => {
      root.render(<PartAttachment part={attachment} />)
    })
    expect(previewImages(), '还没点就不该有预览层').toHaveLength(0)

    const thumb = container.querySelector('img') as HTMLImageElement
    expect(thumb, '缩略图自身要渲染出来').toBeTruthy()
    act(() => thumb.click())

    const previews = previewImages()
    expect(previews, '点了之后要出现预览层').toHaveLength(1)
    expect(previews[0]?.getAttribute('src')).toBe(thumb.getAttribute('src'))
  })

  it('按 Esc 关闭预览，缩略图还在', () => {
    act(() => {
      root.render(<PartAttachment part={attachment} />)
    })
    act(() => (container.querySelector('img') as HTMLImageElement).click())
    expect(previewImages()).toHaveLength(1)

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(previewImages(), 'Esc 之后预览层要收起').toHaveLength(0)
    expect(container.querySelector('img'), '正文里的缩略图不该被一起干掉').toBeTruthy()
  })

  it('点预览的遮罩关闭', () => {
    act(() => {
      root.render(<PartAttachment part={attachment} />)
    })
    act(() => (container.querySelector('img') as HTMLImageElement).click())
    const overlay = document.querySelector('[data-image-preview]') as HTMLElement
    expect(overlay).toBeTruthy()

    act(() => {
      overlay.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(previewImages()).toHaveLength(0)
  })

  it('非图片附件不受影响（没有可点的预览）', () => {
    act(() => {
      root.render(<PartAttachment part={{ ...attachment, mime: 'application/pdf', filename: 'a.pdf' }} />)
    })
    expect(container.querySelector('img')).toBeNull()
    expect(previewImages()).toHaveLength(0)
  })
})

/**
 * 在 390 宽的手机上，"全屏"并不比正文缩略图大多少（缩略图已铺满整行）。
 * 截图里的字要看清，必须能给到 1:1 原尺寸，并且放得下就能拖动查看。
 */
describe('预览可以放到原尺寸', () => {
  it('默认适应屏幕；点图切到原尺寸，再点回到适应', () => {
    act(() => {
      root.render(<PartAttachment part={attachment} />)
    })
    act(() => (container.querySelector('img') as HTMLImageElement).click())

    const overlay = document.querySelector('[data-image-preview]') as HTMLElement
    expect(overlay.getAttribute('data-actual'), '默认应是适应屏幕').toBeNull()

    const preview = previewImages()[0] as HTMLImageElement
    act(() => preview.click())
    expect(overlay.getAttribute('data-actual'), '点一下要切到原尺寸').toBe('true')

    act(() => preview.click())
    expect(overlay.getAttribute('data-actual'), '再点一下回到适应屏幕').toBeNull()
  })

  it('点图不会把预览关掉（否则放大就白点了）', () => {
    act(() => {
      root.render(<PartAttachment part={attachment} />)
    })
    act(() => (container.querySelector('img') as HTMLImageElement).click())
    const preview = previewImages()[0] as HTMLImageElement

    act(() => preview.click())
    expect(previewImages()).toHaveLength(1)
  })

  it('切到原尺寸后按 Esc 仍能关闭', () => {
    act(() => {
      root.render(<PartAttachment part={attachment} />)
    })
    act(() => (container.querySelector('img') as HTMLImageElement).click())
    act(() => (previewImages()[0] as HTMLImageElement).click())
    expect(document.querySelector('[data-image-preview]')).toBeTruthy()

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(previewImages()).toHaveLength(0)
  })
})

/**
 * 接线用例：预览组件必须真的登记进浮层栈。
 *
 * 单测只验模块本身不够——抽屉层级 800、预览 1000，若预览没登记，
 * 手势会在预览背后把抽屉打开，用户看到的还是"划了没反应"（用户 2026-12-01）。
 */
const WithBackGesture = () => {
  useBackGestureSider(true)
  return <PartAttachment part={attachment} />
}

describe('返回手势先收预览，不在它背后开抽屉', () => {
  it('预览开着时按返回：预览关掉，抽屉不弹；再按一次抽屉才开', () => {
    act(() => {
      closeMobileSider()
      root.render(<WithBackGesture />)
    })
    act(() => (container.querySelector('img') as HTMLImageElement).click())
    expect(previewImages(), '前提：预览已经开着').toHaveLength(1)

    act(() => {
      document.dispatchEvent(new Event('vite-back', { cancelable: true }))
    })
    expect(previewImages(), '那一次手势应该收掉预览').toHaveLength(0)
    expect(useMobileSider.getState().open, '抽屉不该在预览背后打开').toBe(false)

    act(() => {
      document.dispatchEvent(new Event('vite-back', { cancelable: true }))
    })
    expect(useMobileSider.getState().open, '预览收完之后手势回到开侧栏').toBe(true)
    act(() => closeMobileSider())
  })
})
