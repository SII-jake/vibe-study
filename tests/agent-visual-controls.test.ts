// @vitest-environment jsdom
/**
 * 移植过来的控件面板要真能用（2026-12-03）。
 *
 * 这套代码来自 Synergy `packages/ui/src/components/render/controls.ts`：可视化片段调
 * `window.synergy.render.controls([...])` 就能长出参数面板（滑杆/勾选/取色/下拉），
 * `variants([...])` 长出变体切换。原样搬过来后必须自己验一遍——
 * 它跑在沙箱画布里，宿主侧只有本仓库这一份实现。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { installRenderControls } = await import('../web/src/agent/visual/controls.js')
type RenderRuntime = import('../web/src/agent/visual/protocol.js').RenderRuntime
type ViewState = import('../web/src/agent/visual/protocol.js').ViewState

const LABELS: Record<string, string> = {
  parameters: '参数',
  variants: '变体',
  reset: '重置',
  original: '按住查看原始',
  review: '提交改动',
  changes: '改动：',
  previous: '上一月',
  next: '下一月',
  tooMany: '超限',
  invalidControls: '控件不合法',
  invalidVariants: '变体不合法',
  invalidDate: '日期不合法',
  invalidIcon: '未知图标',
}

let api: RenderRuntime
let view: ViewState

beforeEach(() => {
  document.body.innerHTML = ''
  view = { controls: {} }
  api = new EventTarget() as RenderRuntime
  api.getHostContext = () => ({
    theme: {},
    colorScheme: 'light',
    locale: 'zh-CN',
    width: 400,
    reducedMotion: false,
    viewMode: 'inline',
    active: true,
  })
  api.requestFollowUp = vi.fn(async () => undefined)
  installRenderControls(api, {
    labels: LABELS,
    getView: () => view,
    saveView: () => {},
    report: () => {},
    version: 'test',
    offline: false,
  })
})

afterEach(() => {
  document.body.innerHTML = ''
})

describe('移植的控件面板', () => {
  it('controls() 长出参数面板，四种控件各自成型', () => {
    api.controls(
      [
        { id: 'seats', label: '座位数', type: 'number', value: 8, min: 1, max: 50, step: 1 },
        { id: 'vip', label: '含 VIP', type: 'boolean', value: false },
        { id: 'tone', label: '主色', type: 'color', value: '#3b82f6' },
        { id: 'plan', label: '方案', type: 'select', value: 'A', options: ['A', 'B'] },
      ],
      () => {},
    )

    const panel = document.querySelector('[data-render-controls]')
    expect(panel, '要长出参数面板').not.toBeNull()
    expect(panel!.querySelectorAll('[data-render-control]')).toHaveLength(4)
    expect(panel!.querySelector('legend')?.textContent).toBe('参数')

    const inputs = [...panel!.querySelectorAll('input, select')] as Array<
      HTMLInputElement | HTMLSelectElement
    >
    expect(
      inputs.map((input) =>
        input.tagName.toLowerCase() === 'select' ? 'select' : input.type,
      ),
    ).toEqual(['range', 'checkbox', 'color', 'select'])
  })

  it('拖动滑杆会把新值交给 onChange，并记进视图状态', () => {
    const onChange = vi.fn()
    api.controls(
      [{ id: 'seats', label: '座位数', type: 'number', value: 8, min: 1, max: 50, step: 1 }],
      onChange,
    )
    const slider = document.querySelector('[data-render-control] input') as HTMLInputElement
    slider.value = '20'
    slider.dispatchEvent(new Event('input', { bubbles: true }))

    expect(view.controls['*:seats']).toBe(20)
    expect(onChange).toHaveBeenCalled()
    expect(onChange.mock.calls.at(-1)?.[0]).toMatchObject({ seats: 20 })
  })

  it('variants() 长出切换条，点另一项就换显示的那一份', () => {
    const a = document.createElement('div')
    const b = document.createElement('div')
    a.textContent = 'A 版'
    b.textContent = 'B 版'
    document.body.append(a, b)

    api.variants([
      { id: 'a', label: 'A', element: a },
      { id: 'b', label: 'B', element: b },
    ])

    const nav = document.querySelector('[data-render-variants]')
    expect(nav, '要长出变体切换条').not.toBeNull()
    expect(a.hidden, '默认显示第一项').toBe(false)
    expect(b.hidden).toBe(true)

    const second = nav!.querySelectorAll('button')[1]!
    second.click()
    expect(view.variant).toBe('b')
    expect(b.hidden).toBe(false)
    expect(a.hidden).toBe(true)
  })

  it('icon() 返回内置 SVG，未知图标报错', () => {
    expect(api.icon('plus').tagName.toLowerCase()).toBe('svg')
    expect(() => api.icon('nope')).toThrow()
  })

  it('日历按月渲染，事件挂到对应日期', () => {
    const host = document.createElement('div')
    document.body.append(host)
    api.calendar(host, {
      events: [{ id: 'e1', title: '评审会', start: '2026-12-10' }],
    })
    // 标记是打在宿主元素自身的，不是后代
    expect(host.getAttribute('data-render-calendar'), '日历要挂在宿主元素上').not.toBeNull()
    expect(host.querySelector('[data-render-calendar-grid]'), '要出月网格').not.toBeNull()
    expect(host.textContent).toContain('评审会')
  })
})