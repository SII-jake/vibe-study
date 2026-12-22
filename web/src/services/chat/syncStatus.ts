import { create } from 'zustand'

/**
 * 会话同步状态（用户 2026-12-22）：页面上可见当前是在拉取还是在上传、
 * 详情补齐进度，以及是否已经与服务端一致。
 */
export type SyncFailureReason = 'too-large' | 'network' | 'http' | 'malformed'

export type SyncStatusState = {
  /** 正在拉取（摘要 + 详情） */
  pulling: boolean
  /** 详情补齐进度（没有详情拉取时为 null） */
  pullProgress: { done: number; total: number } | null
  /** 最近一次拉取失败 */
  pullFailed: boolean
  /** 正在上传本地快照 */
  pushing: boolean
  /** 有本地改动等待上传（防抖中或暂缓中） */
  pendingPush: boolean
  /** 待补齐的远端详情条数 */
  pendingDetails: number
  /** 上次成功对齐的时间 */
  lastSyncedAt: number | null
  /** 最近一次推送失败原因 */
  pushFailure: SyncFailureReason | null
}

export const useSyncStatus = create<SyncStatusState>(() => ({
  pulling: false,
  pullProgress: null,
  pullFailed: false,
  pushing: false,
  pendingPush: false,
  pendingDetails: 0,
  lastSyncedAt: null,
  pushFailure: null,
}))

export const markPullStart = () => useSyncStatus.setState({ pulling: true })

export const markPullEnd = (ok: boolean) =>
  useSyncStatus.setState({
    pulling: false,
    pullProgress: null,
    pullFailed: !ok,
    ...(ok ? { lastSyncedAt: Date.now() } : {}),
  })

export const setPullProgress = (done: number, total: number) =>
  useSyncStatus.setState({ pullProgress: { done, total } })

export const markPushing = (pushing: boolean) => useSyncStatus.setState({ pushing })

export const markPendingPush = (pendingPush: boolean) => useSyncStatus.setState({ pendingPush })

export const markPendingDetails = (count: number) =>
  useSyncStatus.setState({ pendingDetails: Math.max(0, count) })

export const markPushFailure = (reason: SyncFailureReason | null) =>
  useSyncStatus.setState({ pushFailure: reason })

export const markSynced = () => useSyncStatus.setState({ lastSyncedAt: Date.now() })
