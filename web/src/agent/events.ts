/**
 * 实验区的事件订阅：一条 SSE 长连接，按会话分发。
 *
 * 与聊天视图的生成任务不同，这里不做"任务与连接解耦"——Synergy 自己持有生成，
 * 连接只是观察者。断开重连要补的是**快照**（消息 + 待处理提问/权限），不是事件，
 * 因为上游的补发窗口只有 5 分钟，靠它同步不可靠。
 */
import { readServerSentEvents } from '../services/api/sse.js'
import { activeConnHeaders } from './api.js'
import type { AgentEvent } from './types.js'

export type AgentEventSource = {
  /** 关闭连接，不再重连 */
  close: () => void
}

/** 重连退避：从 1 秒起翻倍，封顶 15 秒；连上后重置。 */
const RECONNECT_BASE_MS = 1_000
const RECONNECT_MAX_MS = 15_000

/**
 * 订阅事件流。
 *
 * onEvent 每帧调用一次；onOpen 在每次（重）连成功后调用，调用方借此拉快照兜底；
 * onError 只在真正断流时调用，用来把"主机离线"提示到界面上。
 */
export function subscribeAgentEvents(options: {
  scopeID: string
  onEvent: (event: AgentEvent) => void
  onOpen?: () => void
  onError?: (message: string) => void
  fetchImpl?: typeof fetch
}): AgentEventSource {
  const fetchImpl = options.fetchImpl ?? fetch
  const controller = new AbortController()
  let closed = false
  let attempt = 0
  let retryTimer: ReturnType<typeof setTimeout> | undefined

  const url = `/api/agent/events?scopeID=${encodeURIComponent(options.scopeID)}`

  const connect = async () => {
    if (closed) return
    try {
      const response = await fetchImpl(url, {
        headers: { Accept: 'text/event-stream', ...activeConnHeaders() },
        signal: controller.signal,
      })
      if (!response.ok) {
        // 502/503 是隧道离线的正常语义：照常重试，别把它当致命错误
        throw new Error(`事件流不可用（${response.status}）`)
      }
      if (!response.body) throw new Error('事件流没有响应体')

      attempt = 0
      options.onOpen?.()

      for await (const frame of readServerSentEvents(response.body, controller.signal)) {
        if (closed) break
        if (frame.data === '') continue
        let parsed: unknown
        try {
          parsed = JSON.parse(frame.data)
        } catch {
          continue
        }
        if (typeof parsed !== 'object' || parsed === null) continue
        const event = parsed as AgentEvent
        // 心跳不是业务事件，交给上层只会变成噪声
        if (event.type === 'server.heartbeat' || event.type === 'server.connected') continue
        options.onEvent(event)
      }
    } catch (cause) {
      if (closed || controller.signal.aborted) return
      const message = cause instanceof Error ? cause.message : String(cause)
      options.onError?.(message)
    }

    if (closed) return
    const delay = Math.min(RECONNECT_BASE_MS * 2 ** attempt, RECONNECT_MAX_MS)
    attempt += 1
    retryTimer = setTimeout(() => void connect(), delay)
  }

  void connect()

  return {
    close: () => {
      closed = true
      if (retryTimer !== undefined) clearTimeout(retryTimer)
      controller.abort()
    },
  }
}
