// @vitest-environment jsdom
/**
 * 搜索面板要接管系统返回手势（用户 2026-12-06）。
 *
 * 现场：在 Chat 模式查看搜索结果时，手机从最左边向右划，没有关掉搜索结果页，
 * 背后的对话反而退回了上一级。原因是这个面板没登记成返回手势的浮层，
 * 手势落到了根层逻辑上。
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// jsdom 没有 matchMedia，组件里用到它的地方会直接抛错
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

import { useBackGestureSider } from '../web/src/app/backGesture.js'
import { SearchPanel } from '../web/src/components/search/SearchPanel.js'
import { useSearchPanel } from '../web/src/components/search/searchPanelState.js'

const Harness = () => {
  useBackGestureSider(true)
  return <SearchPanel />
}

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  useSearchPanel.setState({ entry: null, sources: [] })
})

describe('返回手势分层', () => {
  it('搜索面板开着时，手势只关面板，不走背后的对话', () => {
    act(() => useSearchPanel.setState({ entry: 'entry-1', sources: [] }))
    act(() => root.render(<Harness />))

    const event = new Event('vite-back', { cancelable: true })
    act(() => {
      document.dispatchEvent(event)
    })

    expect(useSearchPanel.getState().entry).toBeNull()
    expect(event.defaultPrevented).toBe(true)
  })
})