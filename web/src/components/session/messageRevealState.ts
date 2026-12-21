import { create } from 'zustand'

/**
 * 搜索命中跳转（用户 2026-12-21）：侧栏点搜索结果时，记下「打开哪个会话的哪条消息」，
 * 由 SessionView 消费——切到该消息所在 lane、滚动到它并短暂高亮。
 * seq 递增：重复点同一条结果也能重新触发一次滚动。
 */
export type MessageRevealTarget = {
  sessionId: string
  messageId: string
  seq: number
}

type MessageRevealState = {
  target: MessageRevealTarget | null
  request: (sessionId: string, messageId: string) => void
  clear: () => void
}

let seq = 0

export const useMessageReveal = create<MessageRevealState>((set) => ({
  target: null,
  request: (sessionId, messageId) => set({ target: { sessionId, messageId, seq: ++seq } }),
  clear: () => set({ target: null }),
}))

export const requestMessageReveal = (sessionId: string, messageId: string) =>
  useMessageReveal.getState().request(sessionId, messageId)

export const clearMessageReveal = () => useMessageReveal.getState().clear()
