/**
 * 排队中的消息。
 *
 * 会话忙的时候发出去的消息不会立刻变成消息，而是进 inbox 等当前回合结束。
 * 不显示出来，用户会以为消息丢了；这里给出"它排在哪、还能怎么处置"。
 */
import { useTranslate } from '../../i18n/index.js'
import { useAgentStore } from '../store.js'
import { describeInboxItem } from '../inbox.js'
import styles from './Agent.module.css'

export const AgentInbox = () => {
  const t = useTranslate()
  // 选择器要返回稳定引用：`?? []` 会在每次快照时造新数组，触发无限重渲染
  const inbox = useAgentStore((state) => state.session?.inbox)
  const guideInbox = useAgentStore((state) => state.guideInbox)
  const removeInbox = useAgentStore((state) => state.removeInbox)

  if (!inbox || inbox.length === 0) return null

  return (
    <div className={styles.inbox}>
      <div className={styles.inboxLabel}>{t('agentInboxLabel')}</div>
      {inbox.map((item) => {
        const view = describeInboxItem(item)
        return (
          <div key={item.id} className={styles.inboxRow}>
            <span className={styles.inboxText}>{view.title}</span>
            {view.failed ? (
              <span className={styles.inboxFailed}>
                {t('agentInboxFailed')}
                {view.failReason === '' ? '' : ` · ${view.failReason}`}
              </span>
            ) : null}
            <button
              type="button"
              className={styles.inboxAction}
              onClick={() => void guideInbox(item.id)}
            >
              {t('agentInboxInsert')}
            </button>
            <button
              type="button"
              className={styles.inboxDismiss}
              aria-label={t('agentInboxRemove')}
              title={t('agentInboxRemove')}
              onClick={() => void removeInbox(item.id)}
            >
              ×
            </button>
          </div>
        )
      })}
    </div>
  )
}
