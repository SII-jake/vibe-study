import { createServer } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'

import { createAgentProxyHandler } from '../server/agent-proxy.mjs'
import { loadServerConfig } from '../server/config.mjs'

/** 假上游：记录每次请求，由各用例决定怎么回。 */
function startUpstream(reply) {
  const calls = []
  const server = createServer((request, response) => {
    const chunks = []
    request.on('data', (chunk) => chunks.push(chunk))
    request.on('end', () => {
      const call = {
        method: request.method,
        url: request.url,
        headers: request.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }
      calls.push(call)
      reply(request, response, call)
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const baseUrl = `http://127.0.0.1:${server.address().port}`
      resolve({ server, calls, baseUrl })
    })
  })
}

/** 假手机端：把代理处理器挂到一个真实端口上，用 fetch 打。 */
function startProxy(handler) {
  const server = createServer((request, response) => {
    void handler(request, response)
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, origin: `http://127.0.0.1:${server.address().port}` })
    })
  })
}

const closers = []
afterEach(async () => {
  await Promise.all(
    closers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))),
  )
})

async function wire(reply, options = {}) {
  const upstream = await startUpstream(reply)
  const proxy = await startProxy(
    createAgentProxyHandler(
      {
        baseUrl: upstream.baseUrl,
        token: options.token ?? '',
        // 查看前缀按令牌鉴权：测试里固定用 'tok'，用例地址也写 tok
        viewTokens: options.viewTokens ?? { mint: () => 'tok', verify: (value) => value === 'tok' },
      },
      fetch,
    ),
  )
  closers.push(upstream.server, proxy.server)
  return { upstream, proxy }
}

const json = (response, status, payload) => {
  const body = JSON.stringify(payload)
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  })
  response.end(body)
}

describe('Synergy 转发白名单', () => {
  it('未列出的路径一律 404，不透传到上游', async () => {
    const { upstream, proxy } = await wire((request, response) => json(response, 200, {}))

    // 这些都在 Synergy 真实存在，但绝不该从公网够到
    const blocked = [
      ['POST', '/api/agent/global/dispose'],
      ['POST', '/api/agent/global/update/start'],
      ['PATCH', '/api/agent/config'],
      ['DELETE', '/api/agent/sessions/ses_abc'],
      ['GET', '/api/agent/global/storage/snapshot'],
      ['GET', '/api/agent/unknown'],
    ]
    for (const [method, path] of blocked) {
      const response = await fetch(`${proxy.origin}${path}`, { method })
      expect(response.status, `${method} ${path}`).toBe(404)
    }
    expect(upstream.calls).toEqual([])
  })

  it('GET /api/agent/projects 转发到 /scope 并保留查询串', async () => {
    const { upstream, proxy } = await wire((request, response) =>
      json(response, 200, [{ id: 'p1', name: 'synergy' }]),
    )

    const response = await fetch(`${proxy.origin}/api/agent/projects?scopeID=home`)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual([{ id: 'p1', name: 'synergy' }])
    expect(upstream.calls).toHaveLength(1)
    expect(upstream.calls[0].method).toBe('GET')
    expect(upstream.calls[0].url).toBe('/scope?scopeID=home')
  })

  it('GET /api/agent/recent 走 /global/recent：只有它带「跑完了」标记', async () => {
    // /global/session 的条目只有 id/title/scope/time/lastExchange，没有 completionNotice，
    // 也就没法在侧栏标出"哪个会话跑完了"——这正是用户要的那件事。
    const { upstream, proxy } = await wire((request, response) =>
      json(response, 200, {
        items: [
          {
            id: 'ses_a',
            scopeID: 'proj1',
            title: '跑完的那个',
            lastActivityAt: 1796000000000,
            createdAt: 1795000000000,
            updatedAt: 1796000000000,
            completionNotice: { unread: true, unreadCount: 2 },
          },
        ],
        nextCursor: null,
        total: 1,
        unreadCompletionCount: 2,
      }),
    )

    const body = await (await fetch(`${proxy.origin}/api/agent/recent?limit=10`)).json()

    // parentOnly 必须是 true：否则子会话（Cortex/委派）会混进"最近"
    expect(upstream.calls[0].url).toBe('/global/recent?parentOnly=true&limit=10')
    expect(body.items[0].completionNotice).toEqual({ unread: true, unreadCount: 2 })
    expect(body.unreadCompletionCount).toBe(2)
  })

  it('recent 条目做字段适配：scopeID/updatedAt 归一成 scope/time，前端只认一种形状', async () => {
    // /global/recent 给的是扁平字段（scopeID、lastActivityAt、updatedAt），
    // 而 /session 的条目是嵌套的 scope/time。前端不该为两个列表写两套读法。
    const { proxy } = await wire((request, response) =>
      json(response, 200, {
        items: [
          {
            id: 'ses_a',
            scopeID: 'proj1',
            scopeType: 'project',
            title: 'T',
            createdAt: 1795000000000,
            updatedAt: 1796000000000,
            lastActivityAt: 1796000000000,
            completionNotice: { unread: true, unreadCount: 1 },
          },
        ],
        nextCursor: null,
        total: 1,
        unreadCompletionCount: 1,
      }),
    )

    const body = await (await fetch(`${proxy.origin}/api/agent/recent?limit=10`)).json()
    const item = body.items[0]
    expect(item.scope).toEqual({ id: 'proj1', type: 'project' })
    expect(item.time).toEqual({ created: 1795000000000, updated: 1796000000000 })
    // 内部字段不再外泄给客户端
    expect(item.scopeID).toBeUndefined()
    expect(item.lastActivityAt).toBeUndefined()
  })

  it('GET /api/agent/status → /global/session/status，跨项目一次拿全', async () => {
    // 跨项目只能这一条：/event 是按 scope 的，别的项目的"跑完"事件到不了这里
    const { upstream, proxy } = await wire((request, response) =>
      json(response, 200, { ses_a: { type: 'busy', activity: { phase: 'running_tools' } } }),
    )

    const body = await (await fetch(`${proxy.origin}/api/agent/status`)).json()
    expect(upstream.calls[0].url).toBe('/global/session/status')
    expect(body.ses_a.type).toBe('busy')
  })

  it('新建会话接受合法档位（输入框里有选择器），title 等其余字段照常透传', async () => {
    const { upstream, proxy } = await wire((request, response) =>
      json(response, 200, { id: 'ses_new' }),
    )

    await fetch(`${proxy.origin}/api/agent/sessions?scopeID=proj1`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '实验一', controlProfile: 'guarded' }),
    })
    const call = upstream.calls[0]
    expect(call.method).toBe('POST')
    expect(call.url).toBe('/session?scopeID=proj1')
    const sent = JSON.parse(call.body)
    expect(sent.controlProfile).toBe('guarded')
    expect(sent.title).toBe('实验一')
  })

  it('新建会话不带档位或档位非法时回落 full_access：无人值守卡在 guarded 会僵住', async () => {
    const { upstream, proxy } = await wire((request, response) =>
      json(response, 200, { id: 'ses_new' }),
    )

    await fetch(`${proxy.origin}/api/agent/sessions?scopeID=proj1`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '不带档位' }),
    })
    await fetch(`${proxy.origin}/api/agent/sessions?scopeID=proj1`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '乱传', controlProfile: 'god_mode' }),
    })
    expect(JSON.parse(upstream.calls[0].body).controlProfile).toBe('full_access')
    expect(JSON.parse(upstream.calls[1].body).controlProfile).toBe('full_access')
  })

  it('发消息走异步 /input，不走阻塞的 /message', async () => {
    const { upstream, proxy } = await wire((request, response) =>
      json(response, 200, { status: 'started', messageID: 'msg_1' }),
    )

    await fetch(`${proxy.origin}/api/agent/sessions/ses_abc/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ parts: [{ type: 'text', text: '你好' }] }),
    })
    expect(upstream.calls[0].url).toBe('/session/ses_abc/input')
  })


  it('回退走 /rollback：cutMessageID 原样透传，不碰 /message', async () => {
    const { upstream, proxy } = await wire((request, response) =>
      json(response, 200, { id: 'hist_1', type: 'rollback' }),
    )

    const response = await fetch(`${proxy.origin}/api/agent/sessions/ses_abc/rollback?scopeID=proj1`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cutMessageID: 'msg_1' }),
    })

    expect(response.status).toBe(200)
    expect(upstream.calls[0].method).toBe('POST')
    expect(upstream.calls[0].url).toBe('/session/ses_abc/rollback?scopeID=proj1')
    expect(JSON.parse(upstream.calls[0].body)).toEqual({ cutMessageID: 'msg_1' })
  })


  it('浏览器直发的请求用 ?conn= 选后端（<img src> 带不了自定义头）', async () => {
    const upDefault = await startUpstream((request, response) => json(response, 200, { from: 'default' }))
    const upGpu = await startUpstream((request, response) => json(response, 200, { from: 'gpu' }))
    const proxy = await startProxy(
      createAgentProxyHandler(
        {
          connections: [
            { id: 'default', name: '默认', baseUrl: upDefault.baseUrl, token: '' },
            { id: 'gpu', name: 'GPU', baseUrl: upGpu.baseUrl, token: '' },
          ],
        },
        fetch,
      ),
    )
    closers.push(upDefault.server, upGpu.server, proxy.server)

    const response = await fetch(`${proxy.origin}/api/agent/assets/a.png?conn=gpu`)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ from: 'gpu' })
    expect(upGpu.calls.length).toBe(1)
    expect(upDefault.calls.length).toBe(0)
    // conn 是网关参数，不能透传给上游
    expect(upGpu.calls[0].url).toBe('/asset/a.png')
  })



  it('未登记的连接 id 自动落到 bridge 的 /t/<id>（不用改连接表）', async () => {
    const upstream = await startUpstream((request, response) => json(response, 200, { from: 'mac' }))
    const proxy = await startProxy(
      createAgentProxyHandler({ baseUrl: upstream.baseUrl }, fetch),
    )
    closers.push(upstream.server, proxy.server)

    const response = await fetch(`${proxy.origin}/api/agent/assets/a.png?conn=mac`)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ from: 'mac' })
    // 动态连接按命名隧道约定拼 /t/mac
    expect(upstream.calls[0].url).toBe('/t/mac/asset/a.png')
  })

  it('非法连接 id 仍然 404，不拼进上游地址', async () => {
    const upstream = await startUpstream((request, response) => json(response, 200, { ok: true }))
    const proxy = await startProxy(
      createAgentProxyHandler({ baseUrl: upstream.baseUrl }, fetch),
    )
    closers.push(upstream.server, proxy.server)

    const response = await fetch(`${proxy.origin}/api/agent/assets/a.png?conn=Bad%2FId`)

    expect(response.status).toBe(404)
    expect(upstream.calls.length).toBe(0)
  })

  it('放弃暂停回合走 /abandon：暂停状态下发消息要先清掉旧回合', async () => {
    const { upstream, proxy } = await wire((request, response) =>
      json(response, 200, { repaired: true, paused: false, abandoned: false }),
    )

    const response = await fetch(`${proxy.origin}/api/agent/sessions/ses_abc/abandon?scopeID=proj1`, {
      method: 'POST',
    })

    expect(response.status).toBe(200)
    expect(upstream.calls[0].method).toBe('POST')
    expect(upstream.calls[0].url).toBe('/session/ses_abc/abandon?scopeID=proj1')
  })

  it('历史消息透传 limit：会话动辄上百条、单次可达数 MB，不限条数手机会卡死', async () => {
    const { upstream, proxy } = await wire((request, response) => json(response, 200, []))

    await fetch(`${proxy.origin}/api/agent/sessions/ses_abc/messages?scopeID=proj1&limit=30`)
    expect(upstream.calls[0].url).toBe('/session/ses_abc/message?scopeID=proj1&limit=30')
  })

  it('提问与权限有独立的清单端点，不依赖事件流补发', async () => {
    const { upstream, proxy } = await wire((request, response) => json(response, 200, []))

    await fetch(`${proxy.origin}/api/agent/questions?scopeID=proj1`)
    await fetch(`${proxy.origin}/api/agent/permissions?scopeID=proj1&sessionID=ses_abc`)
    expect(upstream.calls.map((call) => call.url)).toEqual([
      '/question?scopeID=proj1',
      '/permission?scopeID=proj1&sessionID=ses_abc',
    ])
  })

  it('上传附件走 /asset，multipart 原样透传（不能按 JSON 解析，会毁掉二进制）', async () => {
    const { upstream, proxy } = await wire((request, response) =>
      json(response, 200, { id: 'a.png', url: 'asset://a.png', mime: 'image/png', size: 4 }),
    )

    const form = new FormData()
    form.append('file', new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' }), 'a.png')
    const response = await fetch(`${proxy.origin}/api/agent/assets?scopeID=proj1`, {
      method: 'POST',
      body: form,
    })

    expect(response.status).toBe(200)
    const call = upstream.calls[0]
    expect(call.method).toBe('POST')
    expect(call.url).toBe('/asset?scopeID=proj1')
    // 必须原样带上 multipart 的 content-type（含 boundary），否则上游解析不出文件
    expect(call.headers['content-type']).toContain('multipart/form-data')
    expect(call.body).toContain('PNG')
  })

  it('读取附件字节走 /asset/{id}，响应不按 JSON 改写', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47])
    const { upstream, proxy } = await wire((request, response) => {
      response.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': png.length })
      response.end(png)
    })

    const response = await fetch(`${proxy.origin}/api/agent/assets/a.png?scopeID=proj1`)
    expect(upstream.calls[0].url).toBe('/asset/a.png?scopeID=proj1')
    expect(response.headers.get('content-type')).toBe('image/png')
    expect(Buffer.from(await response.arrayBuffer())).toEqual(png)
  })

  it('agent 清单要裁：上游 54 个 / 524KB，含完整 prompt，原样给手机会卡', async () => {
    const { upstream, proxy } = await wire((request, response) =>
      json(response, 200, [
        {
          name: 'pico',
          description: '轻量通用 agent',
          mode: 'primary',
          prompt: 'x'.repeat(5000),
          hidden: false,
        },
        { name: 'compaction', mode: 'primary', hidden: true, prompt: 'y'.repeat(5000) },
        { name: 'explore', mode: 'subagent', hidden: false, prompt: 'z'.repeat(5000) },
      ]),
    )

    const response = await fetch(`${proxy.origin}/api/agent/agents?scopeID=proj1`)
    const body = await response.json()
    expect(upstream.calls[0].url).toBe('/agent?scopeID=proj1')
    // 只留给人选的：hidden 的不给、subagent 不给（那是被委派的，不是主对话）
    expect(body.map((item) => item.name)).toEqual(['pico'])
    // prompt 必须剥掉，它是 5KB 级的整段系统提示词
    expect(body[0].prompt).toBeUndefined()
    expect(body[0].description).toBe('轻量通用 agent')
  })

  it('权限档位清单原样转发（只有三条，带 label 与说明）', async () => {
    const { upstream, proxy } = await wire((request, response) =>
      json(response, 200, [{ id: 'guarded', label: 'Guarded', description: '…' }]),
    )

    const body = await (await fetch(`${proxy.origin}/api/agent/profiles`)).json()
    expect(upstream.calls[0].url).toBe('/control-profiles')
    expect(body[0].id).toBe('guarded')
  })

  it('改会话档位走 PATCH，只放 controlProfile 一个字段', async () => {
    const { upstream, proxy } = await wire((request, response) => json(response, 200, {}))

    await fetch(`${proxy.origin}/api/agent/sessions/ses_abc?scopeID=proj1`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ controlProfile: 'guarded', title: '别改我', tags: ['x'] }),
    })
    const call = upstream.calls[0]
    expect(call.method).toBe('PATCH')
    expect(call.url).toBe('/session/ses_abc?scopeID=proj1')
    expect(JSON.parse(call.body)).toEqual({ controlProfile: 'guarded' })
  })

  it('PATCH 可以清未读角标，且仍不放行标题/标签/归档', async () => {
    const { upstream, proxy } = await wire((request, response) => json(response, 200, {}))

    await fetch(`${proxy.origin}/api/agent/sessions/ses_abc?scopeID=proj1`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        completionNotice: { unread: false },
        title: '别改我',
        tags: ['x'],
        time: { archived: 1 },
      }),
    })
    expect(JSON.parse(upstream.calls[0].body)).toEqual({
      completionNotice: { unread: false },
    })
  })

  it('档位只认三个合法值，乱传直接 400 不落到上游', async () => {
    const { upstream, proxy } = await wire((request, response) => json(response, 200, {}))

    const response = await fetch(`${proxy.origin}/api/agent/sessions/ses_abc?scopeID=proj1`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ controlProfile: 'god_mode' }),
    })
    expect(response.status).toBe(400)
    expect(upstream.calls).toEqual([])
  })

  it('inbox 列举 → /session/{id}/inbox', async () => {
    // 会话忙时发出的消息进 inbox：用户要能看到它、并能选择"插到当前回合"或撤回
    const { upstream, proxy } = await wire((request, response) =>
      json(response, 200, [
        { id: 'inb_1', sessionID: 'ses_a', mode: 'steer', summary: { title: '等一下再看这个' } },
      ]),
    )

    const body = await (
      await fetch(`${proxy.origin}/api/agent/sessions/ses_a/inbox?scopeID=proj1`)
    ).json()
    expect(upstream.calls[0].url).toBe('/session/ses_a/inbox?scopeID=proj1')
    expect(body[0].id).toBe('inb_1')
  })

  it('inbox 插入当前回合走 guide（这才是"等当前 turn 结束就插入"）', async () => {
    const { upstream, proxy } = await wire((request, response) =>
      json(response, 200, { id: 'inb_1' }),
    )

    await fetch(`${proxy.origin}/api/agent/sessions/ses_a/inbox/inb_1/guide?scopeID=proj1`, {
      method: 'POST',
    })
    expect(upstream.calls[0].method).toBe('POST')
    expect(upstream.calls[0].url).toBe('/session/ses_a/inbox/inb_1/guide?scopeID=proj1')
  })

  it('inbox 撤回走 DELETE /inbox/{itemID}', async () => {
    const { upstream, proxy } = await wire((request, response) => {
      response.writeHead(200)
      response.end()
    })

    await fetch(`${proxy.origin}/api/agent/sessions/ses_a/inbox/inb_1?scopeID=proj1`, {
      method: 'DELETE',
    })
    expect(upstream.calls[0].method).toBe('DELETE')
    expect(upstream.calls[0].url).toBe('/session/ses_a/inbox/inb_1?scopeID=proj1')
  })

  it('inbox 的 itemID 只接受安全字符，斜杠与点段拒绝', async () => {
    const { upstream, proxy } = await wire((request, response) => json(response, 200, {}))

    for (const id of ['..', 'a%2Fb']) {
      const response = await fetch(
        `${proxy.origin}/api/agent/sessions/ses_a/inbox/${id}/guide?scopeID=proj1`,
        { method: 'POST' },
      )
      expect(response.status, id).toBe(404)
    }
    expect(upstream.calls).toEqual([])
  })

  it('工作区文件读取：三个必填参数缺一不可，query 不带无关字段', async () => {
    const { upstream, proxy } = await wire((request, response) =>
      json(response, 200, { kind: 'text', content: '# hi' }),
    )

    await fetch(
      `${proxy.origin}/api/agent/files?scopeID=proj1&workspaceID=wsp_1&workspaceGeneration=1&path=redesign-draft.md`,
    )
    expect(upstream.calls[0].url).toBe(
      '/workspace/files/read?scopeID=proj1&workspaceID=wsp_1&workspaceGeneration=1&path=redesign-draft.md',
    )
  })

  it('文件读取缺参数时 400，不把半截请求打到上游', async () => {
    const { upstream, proxy } = await wire((request, response) => json(response, 200, {}))

    const response = await fetch(`${proxy.origin}/api/agent/files?scopeID=proj1&path=a.md`)
    expect(response.status).toBe(400)
    expect(upstream.calls).toEqual([])
  })

  it('单会话详情单独转发：/global/session 不返回 modelSelection，只有它带当前模型', async () => {
    const { upstream, proxy } = await wire((request, response) =>
      json(response, 200, { id: 'ses_abc', modelSelection: { selected: {} } }),
    )

    await fetch(`${proxy.origin}/api/agent/sessions/ses_abc?scopeID=proj1`)
    expect(upstream.calls[0].url).toBe('/session/ses_abc?scopeID=proj1')
  })

  it('模型目录只放已连接的：全量 1200 个跨 37 个 provider，手机上无从选起', async () => {
    const { upstream, proxy } = await wire((request, response) => json(response, 200, { models: [] }))

    await fetch(`${proxy.origin}/api/agent/models?scopeID=proj1&query=kimi`)
    expect(upstream.calls[0].url).toBe(
      '/provider/catalog-page?connectedOnly=true&scopeID=proj1&query=kimi',
    )
  })

  it('切换会话模型走 model-selection，只透传模型身份', async () => {
    const { upstream, proxy } = await wire((request, response) => json(response, 200, {}))

    await fetch(`${proxy.origin}/api/agent/sessions/ses_abc/model?scopeID=proj1`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: { providerID: 'sii', modelID: 'Kimi-K3' },
        controlProfile: 'guarded',
      }),
    })
    const call = upstream.calls[0]
    expect(call.method).toBe('PUT')
    expect(call.url).toBe('/session/ses_abc/model-selection?scopeID=proj1')
    const sent = JSON.parse(call.body)
    expect(sent.model).toEqual({ providerID: 'sii', modelID: 'Kimi-K3' })
    // 白名单之外的字段一律不带上去
    expect(sent.controlProfile).toBeUndefined()
  })

  it('会话 id 只接受安全字符，斜杠与点段直接拒绝', async () => {
    const { upstream, proxy } = await wire((request, response) => json(response, 200, {}))

    for (const id of ['..', 'a%2Fb', 'ses_1/abort']) {
      const response = await fetch(`${proxy.origin}/api/agent/sessions/${id}/messages`)
      expect(response.status, id).toBe(404)
    }
    expect(upstream.calls).toEqual([])
  })

  it('上游 502 隧道离线原样透传，状态码与文案都不改写', async () => {
    const { proxy } = await wire((request, response) =>
      json(response, 502, { error: 'tunnel not connected' }),
    )

    const response = await fetch(`${proxy.origin}/api/agent/projects`)
    expect(response.status).toBe(502)
    expect(await response.json()).toEqual({ error: 'tunnel not connected' })
  })

  it('服务端 token 注入上游，客户端自带的 authorization 不采用', async () => {
    const { upstream, proxy } = await wire(
      (request, response) => json(response, 200, {}),
      { token: 'server-side-token' },
    )

    await fetch(`${proxy.origin}/api/agent/projects`, {
      headers: { authorization: 'Bearer forged-by-client' },
    })
    expect(upstream.calls[0].headers.authorization).toBe('Bearer server-side-token')
  })

  it('上游请求固定用 identity 编码：桥的压缩字节与其声明不一致，协商 gzip 会解压失败', async () => {
    const { upstream, proxy } = await wire((request, response) => json(response, 200, {}))

    // 客户端声称能收 gzip，也不能被转发上游——否则上游按 gzip 回，解压即炸
    await fetch(`${proxy.origin}/api/agent/projects`, {
      headers: { 'accept-encoding': 'gzip, deflate, br' },
    })
    expect(upstream.calls[0].headers['accept-encoding']).toBe('identity')
  })

  it('未配置 token 时不带 authorization 头', async () => {
    const { upstream, proxy } = await wire((request, response) => json(response, 200, {}))

    await fetch(`${proxy.origin}/api/agent/projects`)
    expect(upstream.calls[0].headers.authorization).toBeUndefined()
  })
})

describe('事件流透传', () => {
  it('SSE 逐块转发，并声明不缓冲', async () => {
    const { proxy } = await wire((request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
      response.write('data: {"type":"server.connected"}\n\n')
      setTimeout(() => {
        response.write('data: {"type":"session.status"}\n\n')
        response.end()
      }, 10)
    })

    const response = await fetch(`${proxy.origin}/api/agent/events`)
    expect(response.headers.get('content-type')).toContain('text/event-stream')
    expect(response.headers.get('x-accel-buffering')).toBe('no')
    const text = await response.text()
    expect(text).toContain('server.connected')
    expect(text).toContain('session.status')
  })

  it('客户端断开时中止上游请求，不留悬挂连接', async () => {
    let aborted = false
    const { proxy } = await wire((request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
      response.write('data: {"type":"server.connected"}\n\n')
      request.on('close', () => {
        aborted = true
      })
    })

    const controller = new AbortController()
    const response = await fetch(`${proxy.origin}/api/agent/events`, { signal: controller.signal })
    const reader = response.body.getReader()
    await reader.read()
    controller.abort()
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(aborted).toBe(true)
  })
})

describe('Synergy 转发配置', () => {
  it('缺省指向本机回环 4091，token 缺省为空', () => {
    const config = loadServerConfig({})
    expect(config.synergyBaseUrl).toBe('http://127.0.0.1:4091')
    expect(config.synergyToken).toBe('')
  })

  it('可用环境变量覆盖，并去掉尾斜杠', () => {
    const config = loadServerConfig({
      SYNERGY_BASE_URL: 'http://127.0.0.1:4091/',
      SYNERGY_SERVER_TOKEN: 'abc',
    })
    expect(config.synergyBaseUrl).toBe('http://127.0.0.1:4091')
    expect(config.synergyToken).toBe('abc')
  })
})

/**
 * 工作区文件原件下载（用户 2026-12-01：PDF、Word、Excel 这类也要能下载）。
 *
 * /workspace/files/read 对二进制只回元数据（kind: binary，不带字节），
 * 所以"下载"必须走上游的 raw 路由。raw 的 scope 段是 base64url(scopeID)，
 * 由本服务拼好，客户端只传 scopeID，不自己编码——编码规则留在一处。
 */
describe('工作区文件原件下载', () => {
  it('按 raw 路由拼地址：scope 段是 base64url，带 download=1', async () => {
    const { upstream, proxy } = await wire((request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/pdf' })
      response.end(Buffer.from([1, 2, 3]))
    })

    await fetch(
      `${proxy.origin}/api/agent/files/raw?scopeID=proj1&workspaceID=wsp_1&workspaceGeneration=3&path=docs/report.pdf`,
    )
    expect(upstream.calls[0].url).toBe(
      '/workspace/files/raw/cHJvajE/wsp_1/3/docs/report.pdf?download=1',
    )
  })

  it('路径式查看：按原目录透传，且不带 download（内联响应才能嵌在 iframe 里）', async () => {
    const { upstream, proxy } = await wire((request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      response.end('<h1>hi</h1>')
    })

    const response = await fetch(`${proxy.origin}/api/agent/files/view/tok/_/proj1/wsp_1/3/docs/a.html`)

    expect(response.status).toBe(200)
    expect(upstream.calls[0].url).toBe('/workspace/files/raw/cHJvajE/wsp_1/3/docs/a.html')
    expect(response.headers.get('content-type')).toContain('text/html')
  })

  it('路径式查看：兄弟资源落在同一前缀（HTML 里的相对引用才有得解析）', async () => {
    const { upstream, proxy } = await wire((request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/css' })
      response.end('body{}')
    })

    await fetch(`${proxy.origin}/api/agent/files/view/tok/_/proj1/wsp_1/3/docs/style.css`)

    expect(upstream.calls[0].url).toBe('/workspace/files/raw/cHJvajE/wsp_1/3/docs/style.css')
  })

  it('路径式查看：令牌不对直接拒，不落到上游', async () => {
    const { upstream, proxy } = await wire((request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/html' })
      response.end('x')
    })

    const response = await fetch(`${proxy.origin}/api/agent/files/view/bad/_/proj1/wsp_1/3/docs/a.html`)

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: '查看链接已失效，请重新打开' })
    expect(upstream.calls.length).toBe(0)
  })

  it('路径式查看：中文/空格文件名（百分号编码）要能通', async () => {
    const { upstream, proxy } = await wire((request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      response.end('<h1>中文</h1>')
    })

    const response = await fetch(
      `${proxy.origin}/api/agent/files/view/tok/_/proj1/wsp_1/3/docs/${encodeURIComponent('季度 报告.html')}`,
    )

    expect(response.status, '中文名不该被判成未知路径').toBe(200)
    expect(upstream.calls[0].url).toBe(
      `/workspace/files/raw/cHJvajE/wsp_1/3/docs/${encodeURIComponent('季度 报告.html')}`,
    )
  })

  it('路径式查看：带 ../ 的地址被规范化挡在 workspace 之外', async () => {
    const { upstream, proxy } = await wire((request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/plain' })
      response.end('x')
    })

    // URL 解析会把 docs/../.. 折叠掉，折叠后 generation 变成 "etc"——
    // 靠 generation 必须是数字这一步拒收，请求根本到不了上游。
    const response = await fetch(
      `${proxy.origin}/api/agent/files/view/tok/_/proj1/wsp_1/3/docs/%2e%2e/%2e%2e/etc/passwd`,
    )

    expect(response.status).toBe(400)
    expect(upstream.calls.length).toBe(0)
  })

  it('路径式查看：非数字的 generation 直接拒收', async () => {
    const { upstream, proxy } = await wire((request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/plain' })
      response.end('x')
    })

    const response = await fetch(
      `${proxy.origin}/api/agent/files/view/tok/_/proj1/wsp_1/etc/passwd`,
    )

    expect(response.status).toBe(400)
    expect(upstream.calls.length).toBe(0)
  })

  it('原字节与类型原样传回，不改写成 JSON', async () => {
    const { proxy } = await wire((request, response) => {
      response.writeHead(200, {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      })
      response.end(Buffer.from([0x50, 0x4b, 0x03, 0x04]))
    })

    const response = await fetch(
      `${proxy.origin}/api/agent/files/raw?scopeID=proj1&workspaceID=wsp_1&workspaceGeneration=3&path=a.docx`,
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('wordprocessingml')
    const bytes = Buffer.from(await response.arrayBuffer())
    expect(bytes).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]))
  })

  it('中文与空格路径逐段编码，斜杠保留', async () => {
    const { upstream, proxy } = await wire((request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/pdf' })
      response.end('x')
    })

    await fetch(
      `${proxy.origin}/api/agent/files/raw?scopeID=proj1&workspaceID=wsp_1&workspaceGeneration=1&path=${encodeURIComponent('资料/季度 报告.pdf')}`,
    )
    expect(upstream.calls[0].url).toBe(
      `/workspace/files/raw/cHJvajE/wsp_1/1/${encodeURIComponent('资料')}/${encodeURIComponent('季度 报告.pdf')}?download=1`,
    )
  })

  it('穿越路径拒收，不把请求打到上游', async () => {
    const { upstream, proxy } = await wire((request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/pdf' })
      response.end('x')
    })

    for (const path of ['../secret.pdf', 'a/../../etc/passwd', '/etc/passwd', '..\\win.ini']) {
      const response = await fetch(
        `${proxy.origin}/api/agent/files/raw?scopeID=proj1&workspaceID=wsp_1&workspaceGeneration=1&path=${encodeURIComponent(path)}`,
      )
      expect(response.status, path).toBe(400)
    }
    expect(upstream.calls).toEqual([])
  })

  it('四个参数缺一不可', async () => {
    const { upstream, proxy } = await wire((request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/pdf' })
      response.end('x')
    })

    for (const query of [
      'workspaceID=wsp_1&workspaceGeneration=1&path=a.pdf',
      'scopeID=proj1&workspaceGeneration=1&path=a.pdf',
      'scopeID=proj1&workspaceID=wsp_1&path=a.pdf',
      'scopeID=proj1&workspaceID=wsp_1&workspaceGeneration=1',
    ]) {
      const response = await fetch(`${proxy.origin}/api/agent/files/raw?${query}`)
      expect(response.status, query).toBe(400)
    }
    expect(upstream.calls).toEqual([])
  })
})
