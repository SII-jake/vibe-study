/**
 * 侧栏每行的「在跑 / 跑完了」判定（用户 2026-11-30）。
 *
 * 两个来源含义不同，优先级也不同：
 * - 正在跑：状态表里有键（busy/retry/paused）。表里没有 = 空闲。
 * - 跑完了：completionNotice 未读计数 > 0，由上游在每轮正常结束时累加。
 *
 * 同时为真时以「在跑」优先——它更能解释"为什么现在还没出结果"。
 */
import { describe, expect, it } from 'vitest'

import { describeSessionActivity } from '../web/src/agent/activity'

describe('会话行状态判定', () => {
  it('在跑：给出 busy 与正在用的工具', () => {
    const view = describeSessionActivity({
      status: { type: 'busy', activity: { phase: 'running_tools', tool: { id: 'bash', count: 2 } } },
    })
    expect(view.kind).toBe('running')
    expect(view.tool).toBe('bash')
  })

  it('busy 但没有工具信息时仍然算在跑，只是没有工具名', () => {
    const view = describeSessionActivity({ status: { type: 'busy' } })
    expect(view.kind).toBe('running')
    expect(view.tool).toBeUndefined()
  })

  it('retry 也是在跑，别显示成空闲', () => {
    expect(describeSessionActivity({ status: { type: 'retry', attempt: 2 } }).kind).toBe('running')
  })

  it('paused 单独一类：它停住了，既不是跑着也不是刚跑完', () => {
    expect(describeSessionActivity({ status: { type: 'paused', reason: 'aborted' } }).kind).toBe(
      'paused',
    )
  })

  it('跑完了：未读计数大于 0', () => {
    const view = describeSessionActivity({ completionNotice: { unread: true, unreadCount: 2 } })
    expect(view.kind).toBe('done')
    expect(view.count).toBe(2)
  })

  it('只有 unread 为真而计数缺失时按 1 计（上游旧数据可能只给了布尔）', () => {
    const view = describeSessionActivity({ completionNotice: { unread: true } })
    expect(view.kind).toBe('done')
    expect(view.count).toBe(1)
  })

  it('在跑优先于已跑完：正在跑的同时带着旧未读时，不显示完成角标', () => {
    const view = describeSessionActivity({
      status: { type: 'busy' },
      completionNotice: { unread: true, unreadCount: 3 },
    })
    expect(view.kind).toBe('running')
  })

  it('空闲：既没状态也没未读', () => {
    expect(describeSessionActivity({}).kind).toBe('idle')
  })

  it('显式 idle 等同空闲（状态表通常不给 idle 条目，但接口允许）', () => {
    expect(describeSessionActivity({ status: { type: 'idle' } }).kind).toBe('idle')
  })
})
