// @vitest-environment jsdom
/**
 * 手机端图片预览要能两指捏合放大（用户 2026-12-14）。
 *
 * 原来只有"点一下切 1:1"，手指没法连续缩放。现在两指捏合走 transform，
 * 松开后保持当前倍数；捏合过程不能被当成"点一下"跳到原尺寸。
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
})

const overlay = () => document.querySelector('[data-image-preview]') as HTMLElement | null
const previewImg = () =>
  document.querySelector('[data-image-preview] img') as HTMLImageElement | null

/** jsdom 没有 PointerEvent 构造器：用普通 Event 补上指针字段 */
const pointer = (type: string, id: number, x: number, y: number) => {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.assign(event, { pointerId: id, clientX: x, clientY: y, pointerType: 'touch' })
  return event
}

const openImage = () => {
  act(() => {
    usePreviewState.getState().open({ kind: 'image', src: '/api/agent/assets/shot.png', alt: '截屏' })
  })
  act(() => root.render(<PreviewLayer />))
  const img = previewImg()!
  // jsdom 不解码图片，自然尺寸恒为 0；这里给一个真实尺寸，好让边界计算有依据
  Object.defineProperty(img, 'naturalWidth', { value: 1170, configurable: true })
  Object.defineProperty(img, 'naturalHeight', { value: 2532, configurable: true })
  return { box: overlay()!, img }
}

describe('图片预览两指缩放', () => {
  it('两指张开后图片按倍数放大', () => {
    const { box } = openImage()
    act(() => {
      box.dispatchEvent(pointer('pointerdown', 1, 100, 400))
      box.dispatchEvent(pointer('pointerdown', 2, 300, 400))
      // 距离 200 → 400，应为 2 倍
      box.dispatchEvent(pointer('pointermove', 2, 500, 400))
    })

    expect(overlay()?.getAttribute('data-zoom')).toBe('2.00')
    expect(previewImg()?.style.transform).toContain('scale(2)')
  })

  it('捏合回原距离就回到适应屏幕，不留偏移', () => {
    const { box } = openImage()
    act(() => {
      box.dispatchEvent(pointer('pointerdown', 1, 100, 400))
      box.dispatchEvent(pointer('pointerdown', 2, 300, 400))
      box.dispatchEvent(pointer('pointermove', 2, 500, 400))
    })
    act(() => {
      box.dispatchEvent(pointer('pointermove', 2, 300, 400))
    })

    expect(overlay()?.getAttribute('data-zoom')).toBeNull()
    expect(previewImg()?.style.transform).toBe('')
  })

  it('捏合之后的那次 click 不当成"切原尺寸"', () => {
    const { box, img } = openImage()
    act(() => {
      box.dispatchEvent(pointer('pointerdown', 1, 100, 400))
      box.dispatchEvent(pointer('pointerdown', 2, 300, 400))
      box.dispatchEvent(pointer('pointermove', 2, 500, 400))
      box.dispatchEvent(pointer('pointerup', 1, 100, 400))
      box.dispatchEvent(pointer('pointerup', 2, 500, 400))
    })
    act(() => {
      img.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    expect(overlay()?.getAttribute('data-actual')).toBeNull()
  })

  it('放大后点一下先归位（不直接跳 1:1）', () => {
    const { box, img } = openImage()
    act(() => {
      box.dispatchEvent(pointer('pointerdown', 1, 100, 400))
      box.dispatchEvent(pointer('pointerdown', 2, 300, 400))
      box.dispatchEvent(pointer('pointermove', 2, 500, 400))
      box.dispatchEvent(pointer('pointerup', 1, 100, 400))
      box.dispatchEvent(pointer('pointerup', 2, 500, 400))
    })
    // 消费掉手势那次 click 的抑制标记
    act(() => {
      img.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    act(() => {
      img.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    expect(overlay()?.getAttribute('data-zoom'), '归位后不再是放大态').toBeNull()
    expect(overlay()?.getAttribute('data-actual'), '归位这一下不切原尺寸').toBeNull()
  })
})

/**
 * 点一下放大到 1:1 之后，捏合仍要能缩小（用户 2026-12-20 真机反馈）。
 *
 * 原来点图切的是另一套 CSS 布局（max-width:none + 滚动容器），捏合起点却按
 * 适应屏幕的 1 倍算——只能放大、缩不回去，而且刚一捏就跳回适应屏幕。
 * 现在点一下只是把缩放设成「1:1 原尺寸」那个倍数（自然宽 / 适应屏幕后的宽），
 * 与捏合共用同一套缩放手势。
 */
describe('点一下放大到原尺寸后，捏合仍能缩放', () => {
  /** 让容器有真实可视区：原尺寸倍数 = 自然宽 / 适应屏幕后的宽 */
  const giveViewport = (box: HTMLElement) => {
    Object.defineProperty(box, 'clientWidth', { value: 390, configurable: true })
    Object.defineProperty(box, 'clientHeight', { value: 800, configurable: true })
  }

  it('点开后是「原尺寸」那个倍数（1170 宽在 390 宽视口上 = 2532/800 ≈ 3.165 倍）', () => {
    const { box, img } = openImage()
    giveViewport(box)
    act(() => img.click())

    expect(overlay()?.getAttribute('data-actual')).toBe('true')
    expect(Number(overlay()?.getAttribute('data-zoom'))).toBeCloseTo(2532 / 800, 2)
  })

  it('原尺寸下两指合拢，倍数跟着变小', () => {
    const { box, img } = openImage()
    giveViewport(box)
    act(() => img.click())
    const before = Number(overlay()?.getAttribute('data-zoom'))
    expect(before, '前提：点开后确实是放大态').toBeGreaterThan(1)

    act(() => {
      box.dispatchEvent(pointer('pointerdown', 1, 100, 400))
      box.dispatchEvent(pointer('pointerdown', 2, 300, 400))
      // 两指距离 200 → 100：倍数减半
      box.dispatchEvent(pointer('pointermove', 2, 200, 400))
    })

    expect(Number(overlay()?.getAttribute('data-zoom'))).toBeCloseTo(before / 2, 2)
    expect(overlay()?.getAttribute('data-actual'), '捏合接管后不再是原尺寸预设').toBeNull()
  })

  it('一路合拢能缩回适应屏幕', () => {
    const { box, img } = openImage()
    giveViewport(box)
    act(() => img.click())

    act(() => {
      box.dispatchEvent(pointer('pointerdown', 1, 100, 400))
      box.dispatchEvent(pointer('pointerdown', 2, 300, 400))
      // 200 → 50：缩到四分之一，低于 1 被夹回适应屏幕
      box.dispatchEvent(pointer('pointermove', 2, 150, 400))
    })

    expect(overlay()?.getAttribute('data-zoom')).toBeNull()
    expect(overlay()?.getAttribute('data-actual')).toBeNull()
    expect(previewImg()?.style.transform).toBe('')
  })
})
