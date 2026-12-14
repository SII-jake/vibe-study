/**
 * 图片预览的缩放数学（用户 2026-12-14：手机端预览不能缩放，希望两指捏合）。
 *
 * 缩放要满足三条：
 * 1. 两指捏合时，手指中点下的那块内容不动（否则放大后目标会跑出屏幕）；
 * 2. 放大后可以拖动，但边缘不能被拖出可视区（不留大片黑边、也拖不丢）；
 * 3. 适应屏幕（scale=1）时不许拖动，缩回 1 就自动归位。
 */
import { describe, expect, it } from 'vitest'

import {
  clampScale,
  clampZoom,
  containSize,
  IDENTITY_ZOOM,
  MAX_SCALE,
  MIN_SCALE,
  panBy,
  pinchScale,
  zoomAt,
} from '../web/src/components/preview/zoom.js'

const viewport = { width: 390, height: 800 }

/** 内容在 scale=1 时的显示尺寸：landscape 图按宽度铺满 */
const content = { width: 390, height: 260 }

describe('缩放系数边界', () => {
  it('不能小于适应屏幕，也不能无限放大', () => {
    expect(clampScale(0.3)).toBe(MIN_SCALE)
    expect(clampScale(99)).toBe(MAX_SCALE)
    expect(clampScale(2)).toBe(2)
  })

  it('捏合比例按起始距离换算', () => {
    expect(pinchScale(1, 100, 200)).toBe(2)
    expect(pinchScale(2, 100, 50)).toBe(1)
    // 捏到极小也不会低于 1
    expect(pinchScale(1, 100, 10)).toBe(MIN_SCALE)
  })
})

describe('contain 尺寸', () => {
  it('宽图按宽度适配（手机宽度 390）', () => {
    expect(containSize({ width: 1560, height: 1040 }, viewport)).toEqual({ width: 390, height: 260 })
  })

  it('高图按高度适配', () => {
    expect(containSize({ width: 800, height: 3200 }, viewport)).toEqual({ width: 200, height: 800 })
  })
})

describe('以手指中点为锚缩放', () => {
  // 竖图：放大后纵向也超出可视区，纵向偏移才不会被边界夹成 0（夹住时锚点必然移动）
  const tall = { width: 390, height: 800 }

  it('锚点下的内容位置不变', () => {
    const anchor = { x: 50, y: -30 }
    const next = zoomAt(IDENTITY_ZOOM, 2, anchor, viewport, tall)
    // 锚点在内容坐标系里的位置，缩放前后应一致
    const before = { x: (anchor.x - 0) / 1, y: (anchor.y - 0) / 1 }
    const after = { x: (anchor.x - next.x) / next.scale, y: (anchor.y - next.y) / next.scale }
    expect(after.x).toBeCloseTo(before.x, 5)
    expect(after.y).toBeCloseTo(before.y, 5)
  })

  it('缩到适应屏幕时偏移归零', () => {
    const zoomed = zoomAt(IDENTITY_ZOOM, 3, { x: 80, y: 0 }, viewport, tall)
    const back = zoomAt(zoomed, 1, { x: 80, y: 0 }, viewport, tall)
    expect(back).toEqual(IDENTITY_ZOOM)
  })
})

describe('拖动与边界', () => {
  it('适应屏幕时不许拖动', () => {
    expect(panBy(IDENTITY_ZOOM, 40, 40, viewport, content)).toEqual(IDENTITY_ZOOM)
  })

  it('放大后按手指位移平移', () => {
    // 竖图放大后两维都超出可视区，两个方向的位移才都能生效
    const zoomed = { scale: 2, x: 0, y: 0 }
    expect(panBy(zoomed, 10, -8, viewport, { width: 390, height: 800 })).toEqual({
      scale: 2,
      x: 10,
      y: -8,
    })
  })

  it('拖到边缘就停住，不把图拖出可视区', () => {
    const zoomed = { scale: 2, x: 0, y: 0 }
    // 2 倍后内容 780×520，横向可拖 (780-390)/2 = 195，纵向可拖 (520-800)/2 → 0
    const clamped = panBy(zoomed, 9999, 9999, viewport, content)
    expect(clamped.x).toBe(195)
    expect(clamped.y).toBe(0)
  })

  it('纵向不足一屏时不去补黑边', () => {
    const zoomed = { scale: 3, x: 0, y: 0 }
    // 3 倍：780 高仍小于 800，纵向不允许拖
    expect(clampZoom(zoomed, viewport, content).y).toBe(0)
  })
})
