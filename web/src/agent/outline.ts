/**
 * 长对话定位（用户 2026-12-04）。
 *
 * 手机上往上翻找之前某条消息很费劲。快速向上滑时浮出一个面板，只列
 * **自己发的消息**（用户定的口径），点一条跳过去。
 *
 * 这里只放纯逻辑：判定「快速上滑」、抽取锚点。滚动容器与面板各管各的。
 */

import { quoteTextOf } from './quote.js'

/** 面板里的一行：跳去哪条、显示什么。 */
export type OutlineAnchor = {
  messageID: string
  /** 首行摘要，纯文本 */
  label: string
}

const LABEL_MAX = 32

/** 取第一行当摘要：手机上找的是"我当时问的那句"，首行通常就够认。 */
export const outlineLabelOf = (text: string): string => {
  const firstLine = text.split('\n').map((line) => line.trim()).find((line) => line !== '') ?? ''
  return firstLine.length > LABEL_MAX ? `${firstLine.slice(0, LABEL_MAX)}…` : firstLine
}

/**
 * 从消息分组里抽「自己发的」那些。
 *
 * 助手回复不进面板：用户明确要求只列自己的消息（2026-12-04），
 * 而且助手消息条数通常是用户的两三倍，列进去反而更难找。
 */
export const outlineOf = (
  groups: readonly {
    messageID: string
    role: string
    parts: readonly { type: string; text?: string }[]
  }[],
): OutlineAnchor[] =>
  groups
    .filter((group) => group.role === 'user')
    .map((group) => ({ messageID: group.messageID, label: outlineLabelOf(quoteTextOf(group.parts)) }))
    .filter((anchor) => anchor.label !== '')

/**
 * 是否算「快速向上滑」。
 *
 * 依据一次滚动采样的位移与耗时，而不是"累计滑过多少屏"——慢慢拖十几屏
 * 不该弹面板（用户 2026-12-04 明确纠正）。阈值按视口高度算，屏幕大小不同
 * 也能保持同样的手感。
 */
export const isFastUpScroll = (input: {
  prevTop: number
  top: number
  /** 两次采样间隔（毫秒） */
  dt: number
  viewport: number
}): boolean => {
  // 采样间隔过长说明是断续滚动，速度算不准
  if (input.dt <= 0 || input.dt > 200) return false
  const delta = input.prevTop - input.top
  if (delta <= 0) return false
  // 每秒滑过的像素超过 1.2 屏才算快
  return (delta / input.dt) * 1000 > input.viewport * 1.2
}