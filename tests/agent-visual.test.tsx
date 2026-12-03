// @vitest-environment jsdom
/**
 * Agent 视图要能显示 render 工具画出来的可视化卡片（用户 2026-12-02）。
 *
 * 现状：`render` 在 CLI 侧产出的是宿主渲染的可视化卡片，而本视图只认文字/思考/
 * 工具卡，所以 agent 说"图做好了"、用户点进去却什么都看不到。这里钉住：
 * render part 要渲染成一个内嵌画布（iframe），普通工具仍走原来的工具卡。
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

const { PartTool } = await import('../web/src/agent/components/parts')
type AgentToolPart = import('../web/src/agent/types').AgentToolPart

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const VISUAL_HTML = '<div class="arch-app"><h1>架构图正文</h1></div>'

const renderPart = (overrides: Partial<AgentToolPart> = {}): AgentToolPart =>
  ({
    id: 'prt_render',
    sessionID: 'ses_v',
    messageID: 'msg_v',
    type: 'tool',
    tool: 'render',
    workBrief: '制作 7 模块 HTML 架构图',
    state: {
      status: 'completed',
      input: { artifactTitle: 'Impact Index 模块架构图', layout: 'wide', html: VISUAL_HTML },
      output: 'Saved visual cee49851: Impact Index 模块架构图',
    },
    ...overrides,
  }) as AgentToolPart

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

const mount = (part: AgentToolPart) => {
  act(() => root.render(<PartTool part={part} />))
}

const frames = () => [...container.querySelectorAll('iframe')] as HTMLIFrameElement[]

describe('render 工具的可视化卡片', () => {
  it('render part 渲染成内嵌画布，内容就是那段 HTML', () => {
    mount(renderPart())
    const list = frames()
    expect(list.length, 'render 应该出一个内嵌画布').toBe(1)
    expect(list[0]!.getAttribute('srcdoc') ?? '', '画布里要带上产出的正文').toContain('架构图正文')
  })

  it('画布是沙箱，不给同源权限', () => {
    mount(renderPart())
    const sandbox = frames()[0]!.getAttribute('sandbox') ?? ''
    expect(sandbox, '要允许脚本才能交互').toContain('allow-scripts')
    expect(sandbox, '绝不给同源，否则能碰父页面').not.toContain('allow-same-origin')
  })

  it('画布里补了宿主 API 垫片，脚本才不会在第一行就挂掉', () => {
    // 可视化片段是写给 Synergy 宿主渲染器的：脚本开头 await window.synergy.render.ready，
    // 还会调 getHostContext()/setState()。没有这套宿主，脚本抛错被自己的 catch 吞掉，
    // 图能画出来但按钮一个都点不动——所以垫片必须在。
    mount(renderPart())
    const doc = frames()[0]!.getAttribute('srcdoc') ?? ''
    expect(doc, '要有 window.synergy 垫片').toContain('synergy')
    expect(doc, 'render.ready 要能被 await').toContain('ready')
    expect(doc, 'getHostContext 要能调').toContain('getHostContext')
    expect(doc, 'setState 要能调').toContain('setState')
  })

  it('普通工具不出画布，仍走工具卡', () => {
    mount(
      renderPart({
        tool: 'bash',
        state: { status: 'completed', input: { command: 'ls' }, output: 'a.txt' },
      }),
    )
    expect(frames(), '普通工具不该出画布').toHaveLength(0)
    expect(container.textContent ?? '').toContain('bash')
  })

  it('render 但没给 html 时退回工具卡，不报错', () => {
    mount(
      renderPart({
        state: { status: 'completed', input: { artifactTitle: '空图' }, output: 'noop' },
      }),
    )
    expect(frames(), '没有 html 就不出画布').toHaveLength(0)
    expect(container.textContent ?? '').toContain('render')
  })
})