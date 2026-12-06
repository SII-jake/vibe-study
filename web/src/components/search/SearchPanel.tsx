import { useEffect } from 'react'

import { setOverlay } from '../../app/backGesture.js'
import { useTranslate } from '../../i18n/index.js'
import { IconCloseOutline16 } from '../base/icons.js'
import { IconButton } from '../base/IconButton.js'
import { closeSearchPanel, useSearchPanel } from './searchPanelState.js'
import { SourceCard } from './SourceCard.js'
import styles from './SearchPanel.module.css'

/** 右侧「搜索结果」面板 */
export const SearchPanel = () => {
  const t = useTranslate()
  const entry = useSearchPanel((state) => state.entry)
  const sources = useSearchPanel((state) => state.sources)

  /**
   * 面板开着时接管系统返回手势。
   *
   * 之前没登记：手机左滑会把背后的对话退回上一级（侧栏），搜索面板还留在原地
   * （用户 2026-12-06）。这里把面板登记成最上层浮层，手势先收面板。
   */
  useEffect(() => {
    if (!entry) return
    setOverlay('search-panel', closeSearchPanel)
    return () => setOverlay('search-panel', null)
  }, [entry])

  if (!entry) {
    return null
  }
  return (
    <aside className={styles.panel}>
      <div className={styles.header}>
        <div role="heading" className={styles.title}>
          {t('searchResult')}
        </div>
        <IconButton
          icon={<IconCloseOutline16 />}
          aria-label={t('close')}
          onClick={closeSearchPanel}
        />
      </div>
      <div className={styles.content}>
        {sources.map((source) => (
          <SourceCard key={source.url} source={source} className={styles.item} />
        ))}
      </div>
    </aside>
  )
}
