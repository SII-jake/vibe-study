// @vitest-environment jsdom
/**
 * 事件流必须带 X-Study-Conn（用户 2026-12-05）。
 *
 * 现场：切到 GPU4090 后打开会话，事件流报 404。原因是 events.ts 用自己的
 * fetch，只带了 Accept——事件流永远打到默认连接，而 scopeID 属于另一个后端，
 * 上游直接 404。默认连接的会话碰巧 scope 对得上，所以这个问题一直没暴露。
 */
import { describe, expect, it, vi } from 'vitest'

import { setActiveConn } from '../web/src/agent/api.js'
import { subscribeAgentEvents } from '../web/src/agent/events.js'

const makeFetch = () =>
  vi.fn(async () => {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"type":"server.connected"}\n\n'))
        controller.close()
      },
    })
    return new Response(stream, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    })
  })

describe('事件流的连接头', () => {
  it('选中非默认连接时要带上 X-Study-Conn', async () => {
    setActiveConn('gpu4090')
    const fetchImpl = makeFetch()
    const source = subscribeAgentEvents({ scopeID: 'd_x', onEvent: () => {}, fetchImpl })

    await new Promise((resolve) => setTimeout(resolve, 20))
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit]
    expect(String(url)).toContain('/api/agent/events?scopeID=d_x')
    expect(init.headers).toMatchObject({ 'X-Study-Conn': 'gpu4090' })

    source.close()
    setActiveConn('')
  })

  it('默认连接不带这个头', async () => {
    setActiveConn('')
    const fetchImpl = makeFetch()
    const source = subscribeAgentEvents({ scopeID: 'd_x', onEvent: () => {}, fetchImpl })

    await new Promise((resolve) => setTimeout(resolve, 20))
    const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit]
    expect(init.headers).not.toHaveProperty('X-Study-Conn')

    source.close()
  })
})