/**
 * 可视化契约类型（对应 Synergy `packages/ui/src/components/render/protocol.ts`）。
 *
 * 这里的类型只服务编译；真正注入画布的代码是运行期 `Function.prototype.toString()`
 * 序列化过去的，所以两边必须保持同一份形状，改一处要对着上游 diff 一次。
 */

export type HostContext = {
  theme: Record<string, string>
  colorScheme: 'light' | 'dark'
  locale: string
  width: number
  reducedMotion: boolean
  viewMode: 'inline' | 'expanded' | 'export'
  active: boolean
}

export type Control = {
  id: string
  label: string
  type: 'number' | 'color' | 'boolean' | 'select'
  value: string | number | boolean
  min?: number
  max?: number
  step?: number
  options?: string[]
  group?: string
  variant?: string
}

export type ViewState = {
  controls: Record<string, Control['value']>
  variant?: string
  forms?: Record<string, string | boolean>
  scroll?: number
  focus?: string
  calendars?: Record<string, string>
}

export type RenderRuntime = EventTarget & {
  ready: Promise<void>
  getState(): unknown
  setState(content: unknown): Promise<void>
  getHostContext(): HostContext
  requestFollowUp(text: string): Promise<unknown>
  controls(items: Control[], change: (values: Record<string, Control['value']>) => void): void
  variants(items: Array<{ id: string; label: string; element: HTMLElement }>): void
  annotate(
    element: HTMLElement | SVGElement,
    options: {
      id: string
      label: string
      hitTest?: (x: number, y: number) => { id: string; label: string } | undefined
    },
  ): void
  calendar(
    element: HTMLElement,
    options: {
      events: Array<{ id: string; title: string; start: string; end?: string }>
      onSelect?: (id: string) => void
    },
  ): void
  icon(name: string): SVGElement
}