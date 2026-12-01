// @vitest-environment jsdom
/**
 * 思考块默认收起，用字数代替展开（用户 2026-12-01）。
 *
 * 前一版（真机 2026-11-30）是"进行中就自动展开"，为的是让用户看见在动：
 * 上游逐字推 reasoning、屏幕上却一个字没长，看起来像卡住。但展开后正文把
 * 回答挤到很下面，用户随后要求改回收起——进度改由标签上的实时字数承担。
 *
 * 因此这里钉住三件事：流式中不展开、字数跟着文字变长、想完后仍收起。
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

describe('思考块默认收起，字数承担进度', () => {
  it('流式中不展开正文，标签上给出当前字数', () => {
    act(() => {
      root.render(<PartReasoning part={reasoning()} />)
    })
    expect(container.textContent, '正文不该自动摊开').not.toContain('先把问题拆成三步来看')
    expect(container.textContent).toContain('正在思考')
    // '先把问题拆成三步来看' 共 10 个字
    expect(container.textContent).toContain('10 字')
  })

  it('文字变长时字数跟着长，正文仍收着', () => {
    act(() => {
      root.render(<PartReasoning part={reasoning()} />)
    })
    expect(container.textContent).toContain('10 字')

    act(() => {
      root.render(
        <PartReasoning part={reasoning({ text: '先把问题拆成三步来看，第一步是确认口径。' })} />,
      )
    })
    expect(container.textContent, '20 个字').toContain('20 字')
    expect(container.textContent).not.toContain('第一步是确认口径')
  })

  it('想完后仍收起，字数保留；点开才看到正文', () => {
    act(() => {
      root.render(<PartReasoning part={reasoning({ time: { start: 1796000000000, end: 1796000001000 } })} />)
    })
    expect(container.textContent).not.toContain('先把问题拆成三步来看')
    expect(container.textContent).toContain('思考过程')
    expect(container.textContent).toContain('10 字')

    act(() => (container.querySelector('button') as HTMLButtonElement).click())
    expect(container.textContent).toContain('先把问题拆成三步来看')
  })

  it('用户点开过就保持展开，不被后续流式更新收回', () => {
    act(() => {
      root.render(<PartReasoning part={reasoning()} />)
    })
    act(() => (container.querySelector('button') as HTMLButtonElement).click())
    expect(container.textContent).toContain('先把问题拆成三步来看')

    act(() => {
      root.render(
        <PartReasoning part={reasoning({ text: '先把问题拆成三步来看，第一步是确认口径。' })} />,
      )
    })
    expect(container.textContent, '用户的选择优先').toContain('第一步是确认口径')
  })

  it('空思考不渲染任何东西', () => {
    act(() => {
      root.render(<PartReasoning part={reasoning({ text: '   ' })} />)
    })
    expect(container.textContent?.trim()).toBe('')
  })
})
