// @vitest-environment jsdom
/**
 * 聊天搜索（用户 2026-12-21）：侧栏内嵌搜索，范围 = 会话标题 + 提问/回答正文。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssistantMessage, Message, Session, UserMessage } from '../web/src/services/chat/types.js'

const dbMock = vi.hoisted(() => ({
  saveSession: vi.fn(async () => {}),
  loadSession: vi.fn(async () => undefined),
  loadAllSessions: vi.fn(async () => []),
  loadSessionSummaries: vi.fn(async () => []),
  deleteSession: vi.fn(async () => {}),
  renameSession: vi.fn(async () => {}),
  saveFiles: vi.fn(async () => {}),
  loadFile: vi.fn(async () => undefined),
  clearStaging: vi.fn(async () => {}),
  addStagingSession: vi.fn(async () => {}),
  saveStagingFiles: vi.fn(async () => {}),
  updateStagingFileTypes: vi.fn(async () => {}),
  commitStaging: vi.fn(async () => []),
  mergeStaging: vi.fn(async () => []),
  reportStorageError: vi.fn(() => () => {}),
}))
vi.mock('../web/src/services/chat/db.js', () => dbMock)

vi.mock('../web/src/services/api/client.js', () => ({
  streamMessage: vi.fn(async function* () {}),
  readTask: vi.fn(async () => null),
  streamTaskEvents: vi.fn(async function* () {}),
  cancelTask: vi.fn(async () => {}),
  ApiError: class ApiError extends Error {},
}))

const { matchSession, messageSearchText, searchChatSessions } = await import(
  '../web/src/services/chat/search.js'
)
const { useChatStore } = await import('../web/src/services/chat/store.js')

const user = (id: string, content: string, ask?: { anchorText: string; anchorMessageId: string }): UserMessage => ({
  id,
  role: 'user',
  content,
  files: [],
  createdAt: 1,
  ...(ask ? { ask } : {}),
})

const assistant = (id: string, blocks: unknown[]): AssistantMessage =>
  ({
    id,
    role: 'assistant',
    createdAt: 2,
    model: null,
    prefix: true,
    status: 'done',
    blocks,
  }) as AssistantMessage

const makeSession = (id: string, title: string, updatedAt: number, messages: Message[]): Session => ({
  id,
  title,
  createdAt: 1,
  updatedAt,
  rootMessageId: messages[0]?.id ?? null,
  messages,
})

beforeEach(() => {
  vi.clearAllMocks()
  dbMock.loadAllSessions.mockResolvedValue([])
  useChatStore.setState({
    ready: true,
    sessions: [],
    sessionCache: {},
    activeId: null,
    streaming: {},
  })
})

describe('messageSearchText', () => {
  it('追问消息只取提问本体，不把协议前缀算进正文', () => {
    const message = user(
      'q1',
      '你在回答中写过这段内容：\n\n> 复利是利滚利\n\n我的追问：复利和单利差在哪？',
      { anchorText: '复利是利滚利', anchorMessageId: 'a1' },
    )
    expect(messageSearchText(message)).toBe('复利和单利差在哪？')
  })

  it('回答只取正文文本块，思考块与工具块不进搜索正文', () => {
    const message = assistant('a1', [
      { type: 'thinking', thinking: '内部推理里出现的关键词' },
      { type: 'text', text: '第一段答案。' },
      { type: 'web_search_tool_result', content: [] },
      { type: 'text', text: '第二段答案。' },
    ])
    expect(messageSearchText(message)).toBe('第一段答案。\n第二段答案。')
  })
})

describe('matchSession', () => {
  const session = makeSession('s1', '复利与单利', 10, [
    user('u1', '什么是复利？'),
    assistant('a1', [{ type: 'text', text: '复利是利息也产生利息，时间越长差距越大。' }]),
  ])

  it('标题命中（大小写不敏感）时给出 titleMatch，无消息命中', () => {
    const match = matchSession(session, '单利')
    expect(match).toEqual({ titleMatch: true, messageId: null, role: null, snippet: '' })
  })

  it('正文命中时返回消息 id、角色与含命中词的片段', () => {
    const match = matchSession(session, '利息也产生')
    expect(match?.titleMatch).toBe(false)
    expect(match?.messageId).toBe('a1')
    expect(match?.role).toBe('assistant')
    expect(match?.snippet).toContain('利息也产生')
  })

  it('长消息的片段只截命中附近，两端补省略号', () => {
    const long = `${'前'.repeat(80)}命中关键词${'后'.repeat(120)}`
    const longSession = makeSession('s2', '长文', 10, [assistant('a1', [{ type: 'text', text: long }])])
    const match = matchSession(longSession, '命中关键词')
    expect(match?.snippet.startsWith('…')).toBe(true)
    expect(match?.snippet.endsWith('…')).toBe(true)
    expect(match?.snippet.length).toBeLessThan(long.length)
    expect(match?.snippet).toContain('命中关键词')
  })

  it('标题和正文都不命中返回 null；空查询也返回 null', () => {
    expect(matchSession(session, '量子力学')).toBeNull()
    expect(matchSession(session, '   ')).toBeNull()
  })
})

describe('searchChatSessions', () => {
  const inCache = makeSession('s-cache', '缓存里的会话', 30, [
    user('u1', '缓存正文包含 关键词A'),
  ])
  const onlyStored = makeSession('s-db', '只在库里的会话', 20, [
    assistant('a1', [{ type: 'text', text: '库里正文包含 关键词A' }]),
  ])
  const unrelated = makeSession('s-other', '无关会话', 10, [user('u1', '别的内容')])

  beforeEach(() => {
    useChatStore.setState({
      ready: true,
      sessions: [
        { id: 's-cache', title: inCache.title, createdAt: 1, updatedAt: 30 },
        { id: 's-db', title: onlyStored.title, createdAt: 1, updatedAt: 20 },
        { id: 's-other', title: unrelated.title, createdAt: 1, updatedAt: 10 },
      ],
      sessionCache: { 's-cache': inCache },
      activeId: null,
      streaming: {},
    })
    dbMock.loadAllSessions.mockResolvedValue([onlyStored, unrelated])
  })

  it('按会话顺序返回命中项，内存缓存优先、未加载的从库里取', async () => {
    const hits = await searchChatSessions('关键词a')
    expect(hits.map((hit) => hit.session.id)).toEqual(['s-cache', 's-db'])
    expect(hits[0]?.messageId).toBe('u1')
    expect(hits[0]?.role).toBe('user')
    expect(hits[1]?.messageId).toBe('a1')
  })

  it('空查询直接返回空数组，不读库', async () => {
    expect(await searchChatSessions('   ')).toEqual([])
    expect(dbMock.loadAllSessions).not.toHaveBeenCalled()
  })

  it('标题命中但正文未命中时，命中项仍带 messageId=null', async () => {
    const hits = await searchChatSessions('无关会话')
    expect(hits).toHaveLength(1)
    expect(hits[0]?.titleMatch).toBe(true)
    expect(hits[0]?.messageId).toBeNull()
  })
})
