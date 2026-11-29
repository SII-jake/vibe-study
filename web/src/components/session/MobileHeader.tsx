import type { ReactNode } from 'react'
import { IconMenuOutline20, IconNewChatOutline20 } from '../base/icons.js'
import { useTranslate } from '../../i18n/index.js'
import { newChat } from '../../services/chat/store.js'
import { IconButton } from '../base/IconButton.js'
import { openMobileSider } from '../sider/mobileSiderState.js'
import { ViewSwitcher } from '../../app/ViewSwitcher.js'
import styles from './MobileHeader.module.css'

/** 移动端顶栏：左侧菜单打开侧边栏；会话页再显示标题与开启新对话。
 *  start 槽位（真机反馈①）：追问层的「返回上一级」进标题行最左端与标题同行，
 *  不再独占一行（laneHeader 条已删）。 */
export const MobileHeader = ({ title, start }: { title?: string; start?: ReactNode }) => {
  const t = useTranslate()
  return (
    <div className={styles.header}>
      <IconButton
        size="xl"
        tone="primary"
        icon={<IconMenuOutline20 />}
        aria-label={t('expandSiderbarButton')}
        onClick={openMobileSider}
      />
      {/* 手机上没有常驻侧栏，切换器必须直接露在顶栏，否则实验区无从进入 */}
      <ViewSwitcher />
      {start ?? null}
      {title === undefined ? null : (
        <>
          <div className={styles.title}>{title}</div>
          <IconButton
            size="xl"
            tone="primary"
            icon={<IconNewChatOutline20 />}
            aria-label={t('newChat')}
            onClick={newChat}
          />
        </>
      )}
    </div>
  )
}
