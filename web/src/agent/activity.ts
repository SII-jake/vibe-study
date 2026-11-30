/**
 * 侧栏每一行的状态：在跑 / 停住 / 刚跑完未读 / 空闲。
 *
 * Synergy 是异步的，同时可能多个会话在跑。用户要的是扫一眼侧栏就知道
 * 哪个跑完了，而不是一个个点进去看。两个数据源含义不同：
 *
 * - `sessionStatus`（/global/session/status）：只含非空闲的会话，
 *   所以"键不存在"本身就等于空闲，不需要 idle 条目。
 * - `completionNotice`（/global/recent）：上游在每轮正常结束时累加，
 *   打开会话时清零。它回答的是"跑完了但还没看"。
 *
 * 两者同时为真时以「在跑」优先：它更能解释"为什么现在还没出结果"，
 * 而完成角标在这种时候只会让人以为已经可以看了。
 */
import type { AgentSessionStatus } from './types.js'

export type SessionActivityView =
  | { kind: 'running'; tool?: string; phase?: string }
  | { kind: 'paused'; reason?: string }
  | { kind: 'done'; count: number }
  | { kind: 'idle' }

export function describeSessionActivity(input: {
  status?: AgentSessionStatus | null
  completionNotice?: { unread?: boolean; unreadCount?: number } | null
}): SessionActivityView {
  const status = input.status

  if (status?.type === 'busy') {
    const tool = status.activity?.tool?.id
    return { kind: 'running', ...(tool ? { tool } : {}), ...(status.activity?.phase ? { phase: status.activity.phase } : {}) }
  }
  // retry 也是在跑：上游在重试，人还在等结果，不能显示成空闲
  if (status?.type === 'retry') {
    return { kind: 'running', ...(status.phase ? { phase: status.phase } : {}) }
  }
  if (status?.type === 'paused') {
    return { kind: 'paused', ...(status.reason ? { reason: status.reason } : {}) }
  }

  const notice = input.completionNotice
  if (notice?.unread === true || (notice?.unreadCount ?? 0) > 0) {
    // 旧数据可能只给了布尔，没给计数；这种时候按 1 计，不能显示成 0 条
    const count = notice?.unreadCount ?? (notice?.unread ? 1 : 0)
    return { kind: 'done', count }
  }

  return { kind: 'idle' }
}
