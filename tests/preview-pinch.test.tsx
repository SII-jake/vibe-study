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
