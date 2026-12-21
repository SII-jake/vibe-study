// @vitest-environment jsdom
/**
 * 会话「更多」菜单跳位修复（用户 2026-12-21 真机反馈）：
 * 悬停才显示的「⋯」按钮在鼠标移向菜单时失去 hover → 锚点 display:none → 矩形变 0,
 * 浮层重测按 (0,0) 算位置，菜单从按钮旁跳到视口左上角。
 * 两处修复：①锚点无盒子时不重算位置；②菜单打开期间「⋯」按钮保持显示。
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
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      onchange: null,
      dispatchEvent: () => false,
    }),
  })
})

const storeMock = vi.hoisted(() => ({
  selectSession: vi.fn(),
  renameSession: vi.fn(),
}))
vi.mock('../web/src/services/chat/store.js', () => storeMock)

const { useAnchoredPosition } = await import('../web/src/components/base/anchored.js')
const { SessionItem } = await import('../web/src/components/sider/SessionItem.js')
const { setLocale } = await import('../web/src/services/settings.js')

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const rectOf = (x: number, y: number, width: number, height: number) =>
  ({ x, y, width, height, top: y, left: x, right: x + width, bottom: y + height, toJSON: () => ({}) }) as DOMRect

let anchorRect = rectOf(200, 200, 28, 28)
const floatingRect = rectOf(0, 0, 124, 88)
let resizeCallbacks: Array<() => void> = []

class FakeResizeObserver {
  constructor(callback: () => void) {
    resizeCallbacks.push(callback)
  }
  observe() {}
  unobserve() {}
  disconnect() {}
}

const originalRect = HTMLElement.prototype.getBoundingClientRect

beforeEach(() => {
  vi.clearAllMocks()
  setLocale('zh-CN')
  anchorRect = rectOf(200, 200, 28, 28)
  resizeCallbacks = []
  ;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = FakeResizeObserver
  HTMLElement.prototype.getBoundingClientRect = function () {
    if (this.hasAttribute('data-anchor')) return anchorRect
    if (this.hasAttribute('data-floating')) return floatingRect
    return originalRect.call(this)
  }
})

afterEach(() => {
  HTMLElement.prototype.getBoundingClientRect = originalRect
  document.body.innerHTML = ''
})

const Harness = ({ open }: { open: boolean }) => {
  const { anchorRef, floatingRef, position } = useAnchoredPosition<HTMLDivElement, HTMLDivElement>(open)
  return (
    <div>
      <div ref={anchorRef} data-anchor />
      {open ? <div ref={floatingRef} data-floating style={position ?? undefined} /> : null}
    </div>
  )
}

describe('锚点被隐藏时浮层不跳到左上角', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('打开时按锚点定位；锚点矩形变 0（隐藏）后触发重测仍保持原位置', () => {
    act(() => {
      root.render(<Harness open />)
    })
    const floating = document.querySelector<HTMLElement>('[data-floating]')!
    expect(floating.style.top).toBe('232px')
    expect(floating.style.left).toBe('200px')

    // 锚点隐藏（display:none → 矩形归零），ResizeObserver 回调触发重测
    anchorRect = rectOf(0, 0, 0, 0)
    act(() => {
      for (const callback of resizeCallbacks) callback()
    })
    expect(floating.style.top).toBe('232px')
    expect(floating.style.left).toBe('200px')
  })
})

describe('会话条目菜单打开时操作按钮保持显示', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('点「更多」打开菜单后操作区带 menu-open 标记；关闭后移除', () => {
    act(() => {
      root.render(
        <SessionItem
          session={{ id: 's1', title: '会话一', createdAt: 1, updatedAt: 1 }}
          active={false}
          onDelete={() => {}}
        />,
      )
    })
    const action = container.querySelector<HTMLElement>('[data-session-action]')!
    expect(action).toBeTruthy()
    expect(action.hasAttribute('data-menu-open')).toBe(false)

    const more = container.querySelector<HTMLButtonElement>('button[aria-label="更多"]')!
    act(() => {
      more.click()
    })
    expect(document.querySelector('[role="menu"]')).toBeTruthy()
    expect(action.getAttribute('data-menu-open')).toBe('true')

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(document.querySelector('[role="menu"]')).toBeNull()
    expect(action.hasAttribute('data-menu-open')).toBe(false)
  })
})
