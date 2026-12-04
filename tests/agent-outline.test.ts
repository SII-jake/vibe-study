// @vitest-environment jsdom
/**
 * 长对话定位的纯逻辑（用户 2026-12-04）。
 *
 * 面板只列自己发的消息；触发条件是一次快速向上滑，不是"累计滑过多少屏"。
 */
import { describe, expect, it } from 'vitest'

import { isFastUpScroll, outlineLabelOf, outlineOf } from '../web/src/agent/outline.js'

describe('outlineLabelOf：取第一行当摘要', () => {
  it('多行取第一行非空', () => {
    expect(outlineLabelOf('\n\n第一行\n第二行')).toBe('第一行')
  })

  it('过长截断并加省略号', () => {
    const label = outlineLabelOf('一'.repeat(50))
    expect(label.length).toBe(33)
    expect(label.endsWith('…')).toBe(true)
  })

  it('空文本给空串，调用方据此跳过', () => {
    expect(outlineLabelOf('   \n  ')).toBe('')
  })
})

describe('outlineOf：只列自己发的消息', () => {
  const groups = [
    { messageID: 'm1', role: 'user', parts: [{ type: 'text', text: '第一个问题' }] },
    { messageID: 'm2', role: 'assistant', parts: [{ type: 'text', text: '很长的回答' }] },
    { messageID: 'm3', role: 'user', parts: [{ type: 'text', text: '第二个问题' }] },
    { messageID: 'm4', role: 'user', parts: [{ type: 'tool', text: 'bash' }] },
  ]

  it('助手消息不进面板', () => {
    expect(outlineOf(groups).map((item) => item.messageID)).toEqual(['m1', 'm3'])
  })

  it('没有正文的消息不留空行', () => {
    expect(outlineOf(groups).some((item) => item.label === '')).toBe(false)
  })

  it('顺序与对话一致', () => {
    expect(outlineOf(groups).map((item) => item.label)).toEqual(['第一个问题', '第二个问题'])
  })
})

describe('isFastUpScroll：一次快速上滑才算', () => {
  const viewport = 800

  it('快速上滑判真', () => {
    // 120ms 内上移 1400px ≈ 11.7 屏/秒
    expect(isFastUpScroll({ prevTop: 2400, top: 1000, dt: 120, viewport })).toBe(true)
  })

  it('慢慢拖十几屏也不弹', () => {
    // 同样位移，但用了 1.2 秒
    expect(isFastUpScroll({ prevTop: 2400, top: 1000, dt: 1200, viewport })).toBe(false)
  })

  it('向下滑不弹', () => {
    expect(isFastUpScroll({ prevTop: 1000, top: 2400, dt: 120, viewport })).toBe(false)
  })

  it('采样间隔异常（0 或过长）不判', () => {
    expect(isFastUpScroll({ prevTop: 2400, top: 1000, dt: 0, viewport })).toBe(false)
    expect(isFastUpScroll({ prevTop: 2400, top: 1000, dt: 400, viewport })).toBe(false)
  })

  it('阈值与视口成正比：小屏上同样速度也算快', () => {
    // 600px/s：大屏上不算快（阈值 960），小屏上算（阈值 360）
    const same = { prevTop: 900, top: 840, dt: 100 }
    expect(isFastUpScroll({ ...same, viewport: 800 })).toBe(false)
    expect(isFastUpScroll({ ...same, viewport: 300 })).toBe(true)
  })
})