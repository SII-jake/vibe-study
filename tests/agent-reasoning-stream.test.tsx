// @vitest-environment jsdom
/**
 * 进行中的思考必须能看见在动（真机 2026-11-30）。
 *
 * 现象：切进一个正在跑的会话，先只有用户那句话，然后一直只有一行
 * "正在思考…"——看起来像没在流式，其实上游正在逐字推 reasoning。
 *
 * 根因：推理块默认收起，进行中也只显示一行标签，正文一个字都不渲染。
 * 期望：进行中自动展开，能看到文字在长；结束后才收回一行，点开再看。
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// parts.tsx → markdown → MermaidDiagram → theme.ts 在模块顶层调 window.matchMedia，
// jsdom 没有它；必须在静态 import 之前钉死（与 session-view-mobile 同一做法）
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

const { PartReasoning } = await import('../web/src/agent/components/parts')
type AgentReasoningPart = import('../web/src/agent/types').AgentReasoningPart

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

const reasoning = (over: Partial<AgentReasoningPart> = {}): AgentReasoningPart =>
  ({
    id: 'prt_r',
    sessionID: 'ses_a',
    messageID: 'msg_a',
    type: 'reasoning',
    text: '先把问题拆成三步来看',
    time: { start: 1796000000000 },
    ...over,
  }) as AgentReasoningPart

describe('进行中的思考可见', () => {
  it('没结束时自动展开，正文文字直接可见', () => {
    act(() => {
      root.render(<PartReasoning part={reasoning()} />)
    })
    expect(container.textContent).toContain('先把问题拆成三步来看')
  })

  it('文字变长时正文跟着更新（流式）', () => {
    act(() => {
      root.render(<PartReasoning part={reasoning()} />)
    })
    act(() => {
      root.render(<PartReasoning part={reasoning({ text: '先把问题拆成三步来看，第一步是确认口径。' })} />)
    })
    expect(container.textContent).toContain('第一步是确认口径')
  })

  it('结束后收回一行，点开才展开正文', () => {
    act(() => {
      root.render(<PartReasoning part={reasoning({ time: { start: 1796000000000, end: 1796000001000 } })} />)
    })
    expect(container.textContent, '结束态不该占太多版面').not.toContain('先把问题拆成三步来看')

    const trigger = container.querySelector('button') as HTMLButtonElement
    act(() => trigger.click())
    expect(container.textContent).toContain('先把问题拆成三步来看')
  })

  it('空思考不渲染任何东西', () => {
    act(() => {
      root.render(<PartReasoning part={reasoning({ text: '   ' })} />)
    })
    expect(container.textContent?.trim()).toBe('')
  })
})
