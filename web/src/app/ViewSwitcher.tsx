import { useTranslate } from '../i18n/index.js'
import { useAppView, setAppView } from './viewState.js'
import styles from './ViewSwitcher.module.css'

/**
 * 聊天 / 实验 的视图切换器。
 *
 * 两个视图是两个独立引擎（本地会话 vs Synergy），切换只换渲染树，
 * 不迁移状态、不共享存储，所以切换器本身必须极轻——它唯一的职责是
 * 让人找得到另一个视图。
 */
export const ViewSwitcher = () => {
  const t = useTranslate()
  const view = useAppView((state) => state.view)
  return (
    <div className={styles.switcher} role="tablist">
      <button
        type="button"
        role="tab"
        aria-selected={view === 'chat'}
        className={`${styles.tab} ${view === 'chat' ? styles.active : ''}`}
        onClick={() => setAppView('chat')}
      >
        {t('viewChat')}
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={view === 'agent'}
        className={`${styles.tab} ${view === 'agent' ? styles.active : ''}`}
        onClick={() => setAppView('agent')}
      >
        {t('viewAgent')}
      </button>
    </div>
  )
}
