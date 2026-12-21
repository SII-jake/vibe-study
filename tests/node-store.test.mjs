import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createNodeStore } from '../server/node-store.mjs'

const NODE_A = {
  id: 'n-a',
  parentId: null,
  anchor: null,
  messages: [{ id: 'n-a-m0', role: 'user', content: '什么是复利？', createdAt: 1 }],
  createdAt: 1,
}

let dir

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vibe-node-store-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('createNodeStore', () => {
  it('空文件起步：版本 0、空节点列表', () => {
    const store = createNodeStore({ filePath: join(dir, 'nodes.json') })
    expect(store.getVersion()).toBe(0)
    expect(store.getNodes()).toEqual([])
  })

  it('save 落盘后重新创建 store 仍能读回，进程重启不丢', () => {
    const filePath = join(dir, 'nodes.json')
    const first = createNodeStore({ filePath })
    const result = first.save([NODE_A], 0)
    expect(result).toEqual({ ok: true, version: 1 })

    const second = createNodeStore({ filePath })
    expect(second.getVersion()).toBe(1)
    expect(second.getNodes()).toEqual([NODE_A])
  })

  it('baseVersion 与当前版本不一致时拒绝写入，保护后写设备不被旧快照覆盖', () => {
    const store = createNodeStore({ filePath: join(dir, 'nodes.json') })
    store.save([NODE_A], 0)
    const stale = store.save([], 0)
    expect(stale.ok).toBe(false)
    expect(stale.version).toBe(1)
    expect(store.getNodes()).toEqual([NODE_A])
  })

  it('版本号单调递增，每次成功 save 加一', () => {
    const store = createNodeStore({ filePath: join(dir, 'nodes.json') })
    expect(store.save([NODE_A], 0).version).toBe(1)
    expect(store.save([NODE_A, { ...NODE_A, id: 'n-b' }], 1).version).toBe(2)
    expect(store.getVersion()).toBe(2)
  })

  it('存量文件损坏时按空库起步，不让整个服务起不来', () => {
    const filePath = join(dir, 'nodes.json')
    writeFileSync(filePath, 'not-json{{{', 'utf8')
    const store = createNodeStore({ filePath })
    expect(store.getVersion()).toBe(0)
    expect(store.save([NODE_A], 0).ok).toBe(true)
    expect(createNodeStore({ filePath }).getNodes()).toEqual([NODE_A])
  })
})

describe('/api/nodes', () => {
  /** 起真实 HTTP 端口，与 server.test.mjs 同一套路。 */
  async function serve(handler) {
    const server = createServer(handler)
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address()
    return {
      base: `http://127.0.0.1:${port}`,
      close: () => new Promise((resolve) => server.close(resolve)),
    }
  }

  it('GET 返回当前版本与节点，并带 X-Nodes-Version 头；PUT 冲突返回 409 与最新数据', async () => {
    const { createHandler } = await import('../server/handler.mjs')
    const store = createNodeStore({ filePath: join(dir, 'nodes.json') })
    const handler = createHandler(
      { baseUrl: '', apiKey: '', model: '', models: [], serperKey: '', jinaKey: '' },
      fetch,
      { nodeStore: store },
    )
    const running = await serve(handler)
    try {
      const initial = await fetch(`${running.base}/api/nodes`)
      expect(initial.status).toBe(200)
      expect(initial.headers.get('X-Nodes-Version')).toBe('0')
      expect(await initial.json()).toEqual({ version: 0, summaries: [] })

      const put = await fetch(`${running.base}/api/nodes`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseVersion: 0, nodes: [NODE_A] }),
      })
      expect(put.status).toBe(200)
      expect(await put.json()).toEqual({ version: 1 })

      const conflict = await fetch(`${running.base}/api/nodes`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseVersion: 0, nodes: [] }),
      })
      expect(conflict.status).toBe(409)
      expect(await conflict.json()).toEqual({ version: 1, nodes: [NODE_A] })

      const after = await fetch(`${running.base}/api/nodes`)
      expect(after.headers.get('X-Nodes-Version')).toBe('1')
    } finally {
      await running.close()
    }
  })

  it('PUT 拒绝非法负载：非数组节点、缺 id、非整数 baseVersion', async () => {
    const { createHandler } = await import('../server/handler.mjs')
    const store = createNodeStore({ filePath: join(dir, 'nodes.json') })
    const handler = createHandler(
      { baseUrl: '', apiKey: '', model: '', models: [], serperKey: '', jinaKey: '' },
      fetch,
      { nodeStore: store },
    )
    const running = await serve(handler)
    try {
      const bad = (body) =>
        fetch(`${running.base}/api/nodes`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
      expect((await bad({ baseVersion: 0, nodes: 'nope' })).status).toBe(400)
      expect((await bad({ baseVersion: 0, nodes: [{ noId: true }] })).status).toBe(400)
      expect((await bad({ baseVersion: 'x', nodes: [] })).status).toBe(400)
      expect((await bad({ nodes: [] })).status).toBe(400)
      expect(store.getVersion()).toBe(0)
    } finally {
      await running.close()
    }
  })

  it('GET /api/nodes 只回摘要（无消息正文）；GET /api/nodes/<id> 回单个会话详情', async () => {
    const { createHandler } = await import('../server/handler.mjs')
    const store = createNodeStore({ filePath: join(dir, 'nodes.json') })
    const node = { ...NODE_A, title: '会话A', updatedAt: 10, tags: ['学习/数学'], taggedMessageCount: 2 }
    store.save([node], 0)
    const handler = createHandler(
      { baseUrl: '', apiKey: '', model: '', models: [], serperKey: '', jinaKey: '' },
      fetch,
      { nodeStore: store },
    )
    const running = await serve(handler)
    try {
      const list = await fetch(`${running.base}/api/nodes`)
      const listBody = await list.json()
      expect(listBody.version).toBe(1)
      expect(listBody.summaries).toEqual([
        {
          id: node.id,
          title: '会话A',
          createdAt: node.createdAt,
          updatedAt: 10,
          tags: ['学习/数学'],
          taggedMessageCount: 2,
        },
      ])
      expect(listBody.summaries[0].messages).toBeUndefined()

      const detail = await fetch(`${running.base}/api/nodes/${encodeURIComponent(node.id)}`)
      expect(detail.status).toBe(200)
      const detailBody = await detail.json()
      expect(detailBody.node).toEqual(node)

      const missing = await fetch(`${running.base}/api/nodes/no-such-id`)
      expect(missing.status).toBe(404)
    } finally {
      await running.close()
    }
  })

  it('PUT /api/nodes 支持 gzip 请求体（大快照压缩上传）', async () => {
    const { createHandler } = await import('../server/handler.mjs')
    const store = createNodeStore({ filePath: join(dir, 'nodes.json') })
    const handler = createHandler(
      { baseUrl: '', apiKey: '', model: '', models: [], serperKey: '', jinaKey: '' },
      fetch,
      { nodeStore: store },
    )
    const running = await serve(handler)
    try {
      const body = gzipSync(Buffer.from(JSON.stringify({ baseVersion: 0, nodes: [NODE_A] })))
      const response = await fetch(`${running.base}/api/nodes`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' },
        body,
      })
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ version: 1 })
      expect(store.getNodes()).toEqual([NODE_A])
    } finally {
      await running.close()
    }
  })

  it('POST /api/nodes/backup 把当前快照另存到 backups/ 下，不动正式数据', async () => {
    const { createHandler } = await import('../server/handler.mjs')
    const store = createNodeStore({ filePath: join(dir, 'nodes.json') })
    store.save([NODE_A], 0)
    const handler = createHandler(
      { baseUrl: '', apiKey: '', model: '', models: [], serperKey: '', jinaKey: '' },
      fetch,
      { nodeStore: store },
    )
    const running = await serve(handler)
    try {
      const response = await fetch(`${running.base}/api/nodes/backup`, { method: 'POST' })
      expect(response.status).toBe(200)
      const body = await response.json()
      expect(body.ok).toBe(true)
      expect(body.version).toBe(1)

      const backups = readdirSync(join(dir, 'backups'))
      expect(backups).toHaveLength(1)
      expect(backups[0]).toMatch(/^learn-nodes-.*\.json$/)
      const saved = JSON.parse(readFileSync(join(dir, 'backups', backups[0]), 'utf8'))
      expect(saved).toEqual({ version: 1, nodes: [NODE_A] })
      expect(store.getVersion(), '备份不改正式版本').toBe(1)
    } finally {
      await running.close()
    }
  })
})

// 同步通道扩口径：nodes 数组改服务通用 JSON 对象（demo Session 形状没有 parentId），
// 校验只保留"对象 + 非空 id + messages 数组"的最小护栏。
import { isValidNodesPayload } from '../server/node-store.mjs'

describe('isValidNodesPayload 的通用对象口径', () => {
  it('demo 会话形状（有 id/messages、无 parentId/没有 title 也过）放行', () => {
    expect(
      isValidNodesPayload([
        { id: 's1', title: '话题', createdAt: 1, updatedAt: 1, messages: [] },
        { id: 's2', createdAt: 2, updatedAt: 2, messages: [{ id: 'm1' }] },
      ]),
    ).toBe(true)
  })

  it('仍然挡明显坏形状：非对象、无 id、空 id、messages 缺失或非数组', () => {
    expect(isValidNodesPayload([null])).toBe(false)
    expect(isValidNodesPayload([{ title: 'x', messages: [] }])).toBe(false)
    expect(isValidNodesPayload([{ id: '', messages: [] }])).toBe(false)
    expect(isValidNodesPayload([{ id: 'x' }])).toBe(false)
    expect(isValidNodesPayload([{ id: 'x', messages: 'not-array' }])).toBe(false)
    expect(isValidNodesPayload('not-an-array')).toBe(false)
  })
})
