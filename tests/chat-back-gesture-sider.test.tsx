// @vitest-environment jsdom
/**
 * 手机端返回手势在会话根层打开侧栏（用户 2026-12-01）。
 *
 * 返回手势本来就是"退一层"：追问子问题里按它退回上级（SessionView 消费
 * vite-back）。到了会话根层没有上级可退，原设计是壳侧什么都不做，
 * 于是用户左滑毫无反应。现在根层改为打开/收起侧栏抽屉。
 *
 * 分工：SessionView 负责"还有层可退"的情况并同步消费事件；本模块只处理
 * 壳已经派发、但没人消费的那一次，所以必须尊重 event.defaultPrevented。
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { useChatBackGesture } = await import('../web/src/app/backGesture.js')
const { useMobileSider, closeMobileSider } = await import(
  '../web/src/components/sider/mobileSiderState.js'
)

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

/** 只装这个钩子，专门验它如何响应壳派发的手势 */
const Harness = ({ enabled }: { enabled: boolean }) => {
  useChatBackGesture(enabled)
  return null
}

const pressBack = () => {
  const event = new Event('vite-back', { cancelable: true })
  act(() => {
    document.dispatchEvent(event)
  })
  return event
}

beforeEach(() => {
  closeMobileSider()
  delete (window as { VibeBackKey?: unknown }).VibeBackKey
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  closeMobileSider()
  delete (window as { VibeBackKey?: unknown }).VibeBackKey
})

describe('手机端返回手势：会话根层打开侧栏', () => {
  it('根层按返回：抽屉打开，且手势被消费', () => {
    act(() => root.render(<Harness enabled />))

    const event = pressBack()

    expect(useMobileSider.getState().open, '根层返回应打开侧栏').toBe(true)
    expect(event.defaultPrevented, '消费掉，壳才不会再去退应用').toBe(true)
  })

  it('侧栏已开时再按返回：收起，而不是又开一次', () => {
    act(() => root.render(<Harness enabled />))

    pressBack()
    expect(useMobileSider.getState().open).toBe(true)

    const second = pressBack()
    expect(useMobileSider.getState().open, '再按一次应收起').toBe(false)
    expect(second.defaultPrevented).toBe(true)
  })

  it('深层已经消费过的手势不再动侧栏（追问退层优先）', () => {
    act(() => root.render(<Harness enabled />))

    // 模拟 SessionView 已经退了一层并 preventDefault
    const event = new Event('vite-back', { cancelable: true })
    event.preventDefault()
    act(() => {
      document.dispatchEvent(event)
    })

    expect(useMobileSider.getState().open, '退层时不该顺手弹侧栏').toBe(false)
  })

  it('不在聊天视图时：不消费手势，并告诉壳"没有层可退"', () => {
    const setHasLayer = vi.fn()
    ;(window as { VibeBackKey?: { setHasLayer(h: boolean): void } }).VibeBackKey = { setHasLayer }

    act(() => root.render(<Harness enabled={false} />))

    expect(setHasLayer, '要让壳知道这一层没人接').toHaveBeenCalledWith(false)
    const event = pressBack()
    expect(event.defaultPrevented).toBe(false)
    expect(useMobileSider.getState().open).toBe(false)
  })

  it('聊天视图启用时告诉壳"有层可退"——否则壳根本不会派发手势', () => {
    const setHasLayer = vi.fn()
    ;(window as { VibeBackKey?: { setHasLayer(h: boolean): void } }).VibeBackKey = { setHasLayer }

    act(() => root.render(<Harness enabled />))

    expect(setHasLayer).toHaveBeenCalledWith(true)
  })
})
