import type { ReactNode } from 'react'
import { IconMenuOutline20, IconNewChatOutline20 } from '../base/icons.js'
import { useTranslate } from '../../i18n/index.js'
import { newChat } from '../../services/chat/store.js'
import { IconButton } from '../base/IconButton.js'
import { openMobileSider } from '../sider/mobileSiderState.js'
import styles from './MobileHeader.module.css'

/** 移动端顶栏：左侧菜单打开侧边栏；会话页再显示标题与开启新对话。
 *  start 槽位（真机反馈①）：追问层的「返回上一级」进标题行最左端与标题同行，
 *  不再独占一行（laneHeader 条已删）。
 *
 *  这里不放 Chat/Agent 切换器（用户 2026-11-30）：一行要塞下菜单(44)、切换器(113)、
 *  标题、新建对话(44)，390px 宽的屏上标题只剩一百来像素、被省略号吃掉。切换入口
 *  不丢——它仍在侧栏抽屉顶部，点菜单就能切视图。 */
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
