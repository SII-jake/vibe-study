/**
 * 实验区顶栏的会话标题。
 *
 * 上游给新会话的初始标题是占位串（`New session - 2026-12-14 21:33:12 (UTC+08:00)`，
 * 见 harness 的 createDefaultTitle），真实标题要等第一轮跑完后由 title job 生成。
 * 直接展示占位串既难看又不像"还没起名"，所以一律当没有标题处理，界面回落到「Agent」。
 *
 * 取值顺序有讲究：/global/recent 每轮结束都会刷新，是最新的一份；会话详情
 * （/session/{id}）次之；项目会话列表只在创建时拉过，最容易停在占位串上。
 */
const DEFAULT_TITLE =
  /^(New session|Child session) - \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} \(UTC[+-]\d{2}:\d{2}\)$/

/** 是不是上游的占位标题（父/子会话两种） */
export const isDefaultTitle = (title: string) => DEFAULT_TITLE.test(title)

/** 顶栏要显示的标题；全是占位或空时返回空串，由调用方回落「Agent」 */
export const titleOf = (sources: {
  recent?: string
  sessionTitle?: string
  sessions?: string
}) => {
  for (const candidate of [sources.recent, sources.sessionTitle, sources.sessions]) {
    const text = (candidate ?? '').trim()
    if (text !== '' && !isDefaultTitle(text)) return text
  }
  return ''
}
