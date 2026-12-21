/**
 * 会话自动打标签（用户 2026-12-21）：服务端按同步快照批量打标签。
 *
 * - 只看用户消息（省 token），每个会话一次请求；
 * - 标签是树状路径（如「编程/前端」），尽量复用已有标签；
 * - 没有标签的要打；有标签的只有新增 ≥3 条消息才重打；
 * - 手动触发 + 每晚（Asia/Shanghai 22:00 起）自动跑一次。
 */
import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createNodeStore } from '../server/node-store.mjs'
import { createHandler } from '../server/handler.mjs'
import {
  buildTagPrompt,
  buildTagTree,
  collectUserTexts,
  createAutoTagRunner,
  flattenTagPaths,
  normalizeTags,
  parseTagResponse,
  sessionNeedsTagging,
  shanghaiClock,
  tickNightly,
} from '../server/auto-tag.mjs'

const user = (id, content, ask) => ({
  id,
  role: 'user',
  content,
  files: [],
  createdAt: 1,
  ...(ask ? { ask } : {}),
})
const assistant = (id, text) => ({
  id,
  role: 'assistant',
  createdAt: 2,
  model: null,
  prefix: true,
  status: 'done',
  blocks: [{ type: 'text', text }],
})
const makeSession = (id, messages, extra = {}) => ({
  id,
  title: id,
  createdAt: 1,
  updatedAt: 1,
  rootMessageId: messages[0]?.id ?? null,
  messages,
  ...extra,
})

const sseTags = (tags) =>
  new Response(
    [
      `data: ${JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: JSON.stringify(tags) } })}\n\n`,
      `data: ${JSON.stringify({ type: 'message_stop' })}\n\n`,
    ].join(''),
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
  )

let dir
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vibe-auto-tag-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('collectUserTexts', () => {
  it('只收集用户消息，追问取提问本体，不含回答正文', () => {
    const session = makeSession('s1', [
      user('u1', '什么是复利？'),
      assistant('a1', '复利是利滚利，这是回答正文。'),
      user('u2', '你在回答中写过这段内容：\n\n> 复利是利滚利\n\n我的追问：那和单利差在哪？', {
        anchorText: '复利是利滚利',
        anchorMessageId: 'a1',
      }),
    ])
    const texts = collectUserTexts(session)
    expect(texts).toEqual(['什么是复利？', '那和单利差在哪？'])
    expect(texts.join(' ')).not.toContain('回答正文')
  })

  it('超长消息截断、总长封顶', () => {
    const long = '字'.repeat(500)
    const session = makeSession('s1', [user('u1', long), user('u2', long)])
    const texts = collectUserTexts(session, { maxCharsPerMessage: 20, maxTotal: 30 })
    expect(texts.length).toBeGreaterThan(0)
    expect(texts.every((text) => text.length <= 21)).toBe(true)
    expect(texts.join('').length).toBeLessThanOrEqual(30 + 2)
  })
})

describe('buildTagTree / flattenTagPaths', () => {
  it('按路径建树并统计子树会话数', () => {
    const sessions = [
      makeSession('s1', [], { tags: ['编程/前端/React'] }),
      makeSession('s2', [], { tags: ['编程/前端'] }),
      makeSession('s3', [], { tags: ['学习/数学'] }),
      makeSession('s4', [], { tags: [] }),
    ]
    const tree = buildTagTree(sessions)
    const roots = tree.map((node) => node.path)
    expect(roots.sort()).toEqual(['学习', '编程'])
    const code = tree.find((node) => node.path === '编程')
    expect(code.count).toBe(2)
    expect(code.children.map((node) => node.path)).toEqual(['编程/前端'])
    expect(code.children[0].count).toBe(2)
    expect(code.children[0].children[0].path).toBe('编程/前端/React')
    expect(flattenTagPaths(tree).sort()).toEqual([
      '学习',
      '学习/数学',
      '编程',
      '编程/前端',
      '编程/前端/React',
    ])
  })
})

describe('sessionNeedsTagging', () => {
  const base = () => makeSession('s1', [user('u1', '问题一'), assistant('a1', '回答一')])

  it('没有标签的会话要打', () => {
    expect(sessionNeedsTagging(base())).toBe(true)
  })

  it('有标签且新增消息不足 3 条不重打；达到 3 条重打', () => {
    const tagged = { ...base(), tags: ['学习'], taggedMessageCount: 2 }
    expect(sessionNeedsTagging(tagged)).toBe(false)
    const grown2 = makeSession(
      's2',
      [user('u1', 'q1'), assistant('a1', 'r1'), user('u2', 'q2'), assistant('a2', 'r2')],
      { tags: ['学习'], taggedMessageCount: 2 },
    )
    expect(sessionNeedsTagging(grown2)).toBe(false)
    const grown3 = makeSession(
      's3',
      [user('u1', 'q1'), assistant('a1', 'r1'), user('u2', 'q2'), assistant('a2', 'r2'), user('u3', 'q3')],
      { tags: ['学习'], taggedMessageCount: 2 },
    )
    expect(sessionNeedsTagging(grown3)).toBe(true)
  })

  it('没有用户消息的会话不打', () => {
    expect(sessionNeedsTagging(makeSession('s1', [assistant('a1', '只有回答')]))).toBe(false)
  })
})

describe('parseTagResponse / normalizeTags', () => {
  it('解析 JSON 数组（兼容代码块包裹）；无法解析返回 null', () => {
    expect(parseTagResponse('```json\n["学习/数学", "编程"]\n```')).toEqual(['学习/数学', '编程'])
    expect(parseTagResponse('随便说说：["金融"] 结束')).toEqual(['金融'])
    expect(parseTagResponse('没有数组')).toBeNull()
  })

  it('复用已有标签（大小写不敏感），单级标签唯一命中末级时复用完整路径', () => {
    const existing = ['编程/前端', '编程/后端', '学习/数学']
    expect(normalizeTags(['编程/前端', '学习/数学'], existing)).toEqual(['编程/前端', '学习/数学'])
    expect(normalizeTags(['前端'], existing)).toEqual(['编程/前端'])
    expect(normalizeTags(['React'], existing)).toEqual(['React'])
  })

  it('去重、最多 3 个、父子路径只保留子路径、清理空白和井号', () => {
    expect(normalizeTags(['# 编程/前端', '编程/前端', ' 学习/数学 '], [])).toEqual([
      '编程/前端',
      '学习/数学',
    ])
    expect(normalizeTags(['编程', '编程/前端'], [])).toEqual(['编程/前端'])
    expect(normalizeTags(['a', 'b', 'c', 'd'], [])).toEqual(['a', 'b', 'c'])
  })
})

describe('buildTagPrompt', () => {
  it('提示词包含已有标签树、会话标题、当前标签与用户问题，不含回答正文', () => {
    const session = makeSession(
      's1',
      [
        user('u1', '什么是复利？'),
        assistant('a1', '复利是利滚利，回答里独有的词XYZ。'),
      ],
      { title: '复利入门', tags: ['金融/投资'] },
    )
    const tree = buildTagTree([
      makeSession('other', [], { tags: ['学习/数学'] }),
      session,
    ])
    const { system, user: prompt } = buildTagPrompt(session, tree)
    expect(system).toContain('JSON')
    expect(prompt).toContain('学习/数学')
    expect(prompt).toContain('复利入门')
    expect(prompt).toContain('当前标签')
    expect(prompt).toContain('金融/投资')
    expect(prompt).toContain('什么是复利？')
    expect(prompt).not.toContain('回答里独有的词XYZ')
  })

  it('没有标签的会话标成（无），标题缺失时不崩', () => {
    const session = makeSession('s2', [user('u1', '问题')], { title: '' })
    const { user: prompt } = buildTagPrompt(session, [])
    expect(prompt).toContain('当前标签：（无）')
    expect(prompt).toContain('对话标题：（无标题）')
  })
})

describe('createAutoTagRunner', () => {
  const config = {
    model: 'deepseek-flash',
    deepseekKey: 'demo-key',
    deepseekBase: 'https://api.deepseek.com',
  }

  const seedStore = () => {
    const store = createNodeStore({ filePath: join(dir, 'nodes.json') })
    const nodes = [
      makeSession('s-new', [user('u1', '什么是复利？'), assistant('a1', '复利是利滚利。')]),
      makeSession(
        's-updated',
        [user('u1', 'q1'), assistant('a1', 'r1'), user('u2', 'q2'), assistant('a2', 'r2'), user('u3', 'q3')],
        { tags: ['旧标签'], taggedMessageCount: 2 },
      ),
      makeSession('s-steady', [user('u1', 'q1'), assistant('a1', 'r1')], {
        tags: ['稳定'],
        taggedMessageCount: 2,
      }),
    ]
    const saved = store.save(nodes, 0)
    expect(saved.ok).toBe(true)
    return store
  }

  it('没有标签的会话打上标签并记录 taggedMessageCount；有标签且未更新的跳过', async () => {
    const store = seedStore()
    const fetchImpl = vi.fn(async () => sseTags(['学习/数学']))
    const runner = createAutoTagRunner({ nodeStore: store, config, fetchImpl })

    const status = await runner.run({ reason: 'manual' })

    expect(status.running).toBe(false)
    expect(status.total).toBe(2)
    expect(status.tagged).toBe(2)
    expect(status.skipped).toBe(0)
    expect(status.failed).toBe(0)
    expect(fetchImpl).toHaveBeenCalledTimes(2)

    const nodes = store.getNodes()
    const fresh = nodes.find((node) => node.id === 's-new')
    expect(fresh.tags).toEqual(['学习/数学'])
    expect(fresh.taggedMessageCount).toBe(2)
    const updated = nodes.find((node) => node.id === 's-updated')
    expect(updated.tags).toEqual(['学习/数学'])
    expect(updated.taggedMessageCount).toBe(5)
    const steady = nodes.find((node) => node.id === 's-steady')
    expect(steady.tags).toEqual(['稳定'])
  })

  it('第二次跑没有需要打标签的会话，不再请求模型', async () => {
    const store = seedStore()
    const fetchImpl = vi.fn(async () => sseTags(['学习/数学']))
    const runner = createAutoTagRunner({ nodeStore: store, config, fetchImpl })
    await runner.run({ reason: 'manual' })
    fetchImpl.mockClear()

    const second = await runner.run({ reason: 'manual' })

    expect(fetchImpl).not.toHaveBeenCalled()
    expect(second.total).toBe(0)
    expect(second.tagged).toBe(0)
  })

  it('单个会话请求失败不影响其它会话，failed 计数增加', async () => {
    const store = seedStore()
    let calls = 0
    const fetchImpl = vi.fn(async () => {
      calls += 1
      if (calls === 1) throw new Error('网络抖动')
      return sseTags(['学习/数学'])
    })
    const runner = createAutoTagRunner({ nodeStore: store, config, fetchImpl })

    const status = await runner.run({ reason: 'manual' })

    expect(status.failed).toBe(1)
    expect(status.tagged).toBe(1)
  })

  it('模型返回的新标签会进入后续会话的已有标签词表（尽量复用）', async () => {
    const store = createNodeStore({ filePath: join(dir, 'nodes.json') })
    store.save(
      [
        makeSession('s1', [user('u1', 'React 的 useEffect 什么时候跑')]),
        makeSession('s2', [user('u1', 'React 组件怎么拆')]),
      ],
      0,
    )
    const prompts = []
    const fetchImpl = vi.fn(async (_url, init) => {
      prompts.push(JSON.parse(init.body).messages[0].content)
      return sseTags(['编程/前端'])
    })
    const runner = createAutoTagRunner({ nodeStore: store, config, fetchImpl })

    await runner.run({ reason: 'manual' })

    expect(prompts).toHaveLength(2)
    expect(prompts[0]).not.toContain('编程/前端')
    expect(prompts[1]).toContain('编程/前端')
  })

  it('夜间运行会记录当天日期（同一晚不重复触发）', async () => {
    const store = seedStore()
    const stateFile = join(dir, 'state.json')
    const now = () => new Date('2026-12-21T14:30:00.000Z') // 上海时间 22:30
    const runner = createAutoTagRunner({
      nodeStore: store,
      config,
      fetchImpl: async () => sseTags(['学习']),
      stateFile,
      now,
    })
    expect(runner.lastNightlyDate()).toBeNull()
    await runner.run({ reason: 'nightly' })
    expect(runner.lastNightlyDate()).toBe('2026-12-21')

    // 新实例读回状态文件：同一晚不重复跑
    const again = createAutoTagRunner({ nodeStore: store, config, stateFile, now })
    expect(again.lastNightlyDate()).toBe('2026-12-21')
  })
})

describe('tickNightly / shanghaiClock', () => {
  it('上海时间换算：UTC 14:30 = 上海 22:30', () => {
    const clock = shanghaiClock(new Date('2026-12-21T14:30:00.000Z'))
    expect(clock).toEqual({ dateKey: '2026-12-21', hour: 22 })
  })

  it('22 点前不触发；22 点后每晚只触发一次', () => {
    const calls = []
    const runner = {
      lastNightlyDate: () => '2026-12-20',
      run: (options) => {
        calls.push(options)
        return Promise.resolve()
      },
    }
    expect(tickNightly(runner, new Date('2026-12-21T10:00:00.000Z'), 22)).toBe(false) // 上海 18:00
    expect(calls).toHaveLength(0)
    expect(tickNightly(runner, new Date('2026-12-21T14:30:00.000Z'), 22)).toBe(true) // 上海 22:30
    expect(calls).toEqual([{ reason: 'nightly' }])

    const onceRunner = {
      lastNightlyDate: () => '2026-12-21',
      run: vi.fn(),
    }
    expect(tickNightly(onceRunner, new Date('2026-12-21T15:00:00.000Z'), 22)).toBe(false)
    expect(onceRunner.run).not.toHaveBeenCalled()
  })
})

describe('/api/nodes/tags 接口', () => {
  async function serve(handler) {
    const server = createServer(handler)
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address()
    return {
      base: `http://127.0.0.1:${port}`,
      close: () => new Promise((resolve) => server.close(resolve)),
    }
  }

  const baseConfig = () => ({
    baseUrl: '',
    apiKey: '',
    model: 'deepseek-flash',
    models: [],
    serperKey: '',
    serperBase: '',
    jinaKey: '',
    jinaBase: '',
    deepseekKey: 'demo-key',
    deepseekBase: 'https://api.deepseek.com',
    shellTools: false,
    auth: { enabled: false, password: '', cookie: 'vibe_auth', ttlDays: 30, secure: true },
  })

  it('GET 返回状态，POST 触发一次手动运行', async () => {
    const store = createNodeStore({ filePath: join(dir, 'nodes.json') })
    const autoTag = {
      status: () => ({ running: false, total: 0, done: 0, tagged: 0, skipped: 0, failed: 0, lastRunAt: null, lastResult: null }),
      run: vi.fn(async () => ({ running: false, total: 0, done: 0, tagged: 0, skipped: 0, failed: 0, lastRunAt: null, lastResult: null })),
    }
    const handler = createHandler(baseConfig(), fetch, { nodeStore: store, autoTag })
    const running = await serve(handler)
    try {
      const get = await fetch(`${running.base}/api/nodes/tags`)
      expect(get.status).toBe(200)
      expect((await get.json()).running).toBe(false)

      const post = await fetch(`${running.base}/api/nodes/tags`, { method: 'POST' })
      expect(post.status).toBe(200)
      expect(autoTag.run).toHaveBeenCalledWith({ reason: 'manual' })
    } finally {
      await running.close()
    }
  })
})
