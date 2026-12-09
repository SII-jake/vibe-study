// @vitest-environment jsdom
/**
 * 实验区上传文件（用户 2026-12-09：手机端只能传图片，不能传文件）。
 *
 * 原输入框写死 accept="image/*"，Android 文件选择器只开相册；改成与聊天端
 * 共用的扩展名清单后，文档/表格/代码等都能选。校验也走聊天端同一套
 * （扩展名白名单、大小、数量）。
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  // services/attachments → api/client 顶层读构建期注入的 __API_ORIGIN__
  ;(globalThis as Record<string, unknown>).__API_ORIGIN__ = 'http://test.local'
  ;(globalThis as Record<string, unknown>).ResizeObserver =
    (globalThis as Record<string, unknown>).ResizeObserver ??
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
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
  setActiveConn: vi.fn(),
  listConnections: vi.fn(async () => []),
  listMessages: vi.fn(),
  uploadAsset: vi.fn(async (_scopeID: string, file: File) => ({
    id: 'asset.pdf',
    url: 'asset://asset.pdf',
    mime: file.type,
    size: file.size,
  })),
}))
vi.mock('../web/src/agent/api.js', () => apiMock)
vi.mock('../web/src/agent/events.js', () => ({
  subscribeAgentEvents: vi.fn(() => ({ close: () => {} })),
}))

const { AgentComposer } = await import('../web/src/agent/components/AgentComposer')
const { useAgentStore } = await import('../web/src/agent/store.js')
const { createAgentSessionState } = await import('../web/src/agent/parts.js')

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  useAgentStore.getState().reset()
  useAgentStore.setState({
    scopeID: 'p1',
    sessionID: '',
    draft: true,
    session: createAgentSessionState(''),
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const fileInput = () => container.querySelector('input[type="file"]') as HTMLInputElement

describe('实验区附件选择器', () => {
  it('不再写死 image/*：accept 里包含文档扩展名', () => {
    act(() => root.render(<AgentComposer />))
    const accept = fileInput().accept
    expect(accept).not.toBe('image/*')
    expect(accept).toContain('.pdf')
    expect(accept).toContain('.docx')
  })

  it('选非图片文件会走上传', async () => {
    act(() => root.render(<AgentComposer />))
    const input = fileInput()
    const file = new File(['hello pdf'], 'report.pdf', { type: 'application/pdf' })
    Object.defineProperty(input, 'files', { value: [file], configurable: true })
    act(() => {
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await act(async () => {})

    expect(apiMock.uploadAsset).toHaveBeenCalledTimes(1)
    expect(apiMock.uploadAsset.mock.calls[0]?.[1]).toBe(file)
  })
})
