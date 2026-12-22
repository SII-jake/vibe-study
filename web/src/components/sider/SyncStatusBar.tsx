import { useTranslate } from '../../i18n/index.js'
import { useSyncStatus } from '../../services/chat/syncStatus.js'
import styles from './SyncStatusBar.module.css'

/**
 * 同步状态条（用户 2026-12-22）：在侧栏底部显示当前是在拉取/上传、详情补齐进度，
 * 以及是否已与服务端一致。状态由 sync.ts / store.ts 写入 useSyncStatus。
 */
export const SyncStatusBar = () => {
  const t = useTranslate()
  const pulling = useSyncStatus((state) => state.pulling)
  const pullProgress = useSyncStatus((state) => state.pullProgress)
  const pullFailed = useSyncStatus((state) => state.pullFailed)
  const pushing = useSyncStatus((state) => state.pushing)
  const pendingPush = useSyncStatus((state) => state.pendingPush)
  const pendingDetails = useSyncStatus((state) => state.pendingDetails)
  const lastSyncedAt = useSyncStatus((state) => state.lastSyncedAt)
  const pushFailure = useSyncStatus((state) => state.pushFailure)

  const failed = pushFailure !== null || pullFailed
  const syncing = pulling || pushing || pendingPush || pendingDetails > 0
  const state = failed ? 'error' : syncing ? 'syncing' : lastSyncedAt !== null ? 'synced' : 'idle'
  let text: string
  if (failed) {
    text = t('syncStatusFailed')
  } else if (pulling) {
    text = pullProgress
      ? t('syncStatusPullingProgress', { done: pullProgress.done, total: pullProgress.total })
      : t('syncStatusPulling')
  } else if (pushing) {
    text = t('syncStatusPushing')
  } else if (pendingDetails > 0) {
    text = t('syncStatusPendingDetails', { count: pendingDetails })
  } else if (pendingPush) {
    text = t('syncStatusPendingPush')
  } else if (lastSyncedAt !== null) {
    text = t('syncStatusSynced')
  } else {
    text = t('syncStatusIdle')
  }

  return (
    <div
      className={styles.status}
      data-sync-status={state}
      title={lastSyncedAt !== null ? new Date(lastSyncedAt).toLocaleString() : undefined}
    >
      <span className={styles.dot} />
      <span className={styles.text}>{text}</span>
    </div>
  )
}
