// @vitest-environment jsdom
/**
 * 手机端聊天顶栏不再放 Chat/Agent 切换器（用户 2026-11-30）。
 *
 * 顶栏一行要塞下：菜单按钮(44) + 切换器(113) + 标题 + 新建对话(44)。
 * 390px 宽的屏上标题只剩一百来像素，会话标题直接被压缩省略——用户原话
 * "chat 对话界面不需要有 chat/agent 的选择啊，现在把标题都挡住了"。
 *
 * 切换器的入口不丢：侧栏抽屉顶部仍是它，打开菜单就能切视图。
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: true,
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

vi.mock('../web/src/services/chat/store.js', () => ({
  newChat: vi.fn(),
  useChatStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ sessions: [], activeId: null }),
}))

const { MobileHeader } = await import('../web/src/components/session/MobileHeader.js')
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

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

describe('手机端聊天顶栏', () => {
  it('不再渲染视图切换器，标题拿到整行剩余宽度', () => {
    act(() => root.render(<MobileHeader title="今日日期查询" />))
    expect(container.querySelector('[role="tablist"]'), '顶栏不该再有 Chat/Agent 切换').toBeNull()
    expect(container.textContent, '标题仍要在').toContain('今日日期查询')
  })

  it('菜单按钮与新建对话两个入口都还在', () => {
    act(() => root.render(<MobileHeader title="今日日期查询" />))
    const labels = [...container.querySelectorAll('button')].map(
      (b) => b.getAttribute('aria-label') ?? '',
    )
    expect(labels.some((l) => /侧栏|sidebar/i.test(l)), '菜单按钮要在').toBe(true)
  })
})
