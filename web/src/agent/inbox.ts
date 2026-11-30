/**
 * 排队消息的展示信息。
 *
 * 上游一份排队项可能只填了 detail，也可能只填了 summary.preview，
 * 界面不能因此出现空格子——依次回落，最后给一句占位。
 */
import type { AgentInboxItem } from './types.js'

export type InboxItemView = {
  title: string
  /** 失败的项会一直排在队列里等人处理，必须显式标出来 */
  failed: boolean
  failReason: string
  /** 插到当前回合 / 排成新任务：动作措辞不同 */
  mode: 'task' | 'steer' | 'context'
}

const PLACEHOLDER = '（没有内容的排队消息）'

/**
 * 上游给「用户自己发的排队消息」写死的标题。
 *
 * 来源：synergy `packages/harness/src/session/inbox.ts` 的 `summary.title: "Queued by you"`，
 * 真实文字放在 `summary.preview` / `detail.text` 里。照标题优先取值，
 * 界面上每条都显示同一句 "Queued by you"，用户看不出自己排的是哪句话（真机复现）。
 */
const GENERIC_TITLES = new Set(['queued by you', 'queued', '排队中'])

const isGeneric = (title: string) => GENERIC_TITLES.has(title.trim().toLowerCase())

export function describeInboxItem(item: AgentInboxItem): InboxItemView {
  const title = item.summary?.title?.trim() ?? ''
  const body = item.summary?.preview?.trim() || item.detail?.text?.trim() || ''
  // 通用标题没有信息量：有真实文字就用文字，否则才退回标题
  const shown = isGeneric(title) ? body || title || PLACEHOLDER : title || body || PLACEHOLDER

  return {
    title: shown,
    failed: item.status === 'failed',
    failReason: item.failReason?.trim() ?? '',
    mode: item.mode ?? 'steer',
  }
}
