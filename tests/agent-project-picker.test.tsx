// @vitest-environment jsdom
/**
 * 新开一个会话时，项目选择放在对话界面里（用户 2026-11-30）。
 *
 * 原先必须先在左侧栏选项目，新建按钮在没选项目时是灰的、写着"先选一个项目"。
 * 手机上侧栏是抽屉，进去选项目再退出来，路径又长又别扭。用户的诉求：
 * 新对话本来就还没有归属项目，那就把项目选择放到正文中间，一屏之内选完。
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

const apiMock = vi.hoisted(() => ({
  createSession: vi.fn(),
  sendMessage: vi.fn(),
  listSessions: vi.fn(),
  getSession: vi.fn(),
  listQuestions: vi.fn(),
  listPermissions: vi.fn(),
  listInbox: vi.fn(),
  listAgents: vi.fn(),
  listProfiles: vi.fn(),
  listModels: vi.fn(),
  setSessionModel: vi.fn(),
  setSessionProfile: vi.fn(),
  listProjects: vi.fn(),
  listRecent: vi.fn(),
  listSessionStatus: vi.fn(),
  clearCompletionNotice: vi.fn(),
  abortSession: vi.fn(),
  readWorkspaceFile: vi.fn(),
  guideInboxItem: vi.fn(),
  removeInboxItem: vi.fn(),
  listMessages: vi.fn(),
}))
vi.mock('../web/src/agent/api.js', () => apiMock)
vi.mock('../web/src/agent/events.js', () => ({
  subscribeAgentEvents: vi.fn(() => ({ close: () => {} })),
}))

const { ProjectChooser } = await import('../web/src/agent/components/ProjectChooser')
const { useAgentStore } = await import('../web/src/agent/store.js')

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  const { setLocale } = await import('../web/src/services/settings')
  setLocale('zh-CN')
  useAgentStore.getState().reset()
  apiMock.listProjects.mockResolvedValue([])
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const projects = [
  { id: 'p1', name: '影响力指数' },
  { id: 'p2', name: 'vibe-study' },
]

describe('正文里的项目选择', () => {
  it('列出全部项目，每项可点', () => {
    const onPick = vi.fn()
    act(() => {
      root.render(<ProjectChooser projects={projects} onPick={onPick} />)
    })
    const names = [...container.querySelectorAll('button')].map((b) => b.textContent)
    expect(names.some((n) => n?.includes('影响力指数'))).toBe(true)
    expect(names.some((n) => n?.includes('vibe-study'))).toBe(true)
  })

  it('点一个项目就把项目 id 交出去（由外层开草稿）', () => {
    const onPick = vi.fn()
    act(() => {
      root.render(<ProjectChooser projects={projects} onPick={onPick} />)
    })
    const btn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('vibe-study'),
    ) as HTMLButtonElement
    act(() => btn.click())
    expect(onPick).toHaveBeenCalledWith('p2')
  })

  it('没有项目时给明确提示，不是一片空白', () => {
    act(() => {
      root.render(<ProjectChooser projects={[]} onPick={() => {}} />)
    })
    expect(container.textContent).toContain('没有可用项目')
  })

  it('点过之后禁用，避免重复点开两个草稿', () => {
    const onPick = vi.fn()
    act(() => {
      root.render(<ProjectChooser projects={projects} onPick={onPick} />)
    })
    const btn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('vibe-study'),
    ) as HTMLButtonElement
    act(() => btn.click())
    act(() => btn.click())
    expect(onPick).toHaveBeenCalledTimes(1)
  })
})
