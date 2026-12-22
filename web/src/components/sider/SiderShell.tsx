/**
 * 侧栏外壳：聊天与实验区共用同一套骨架。
 *
 * 两边的侧栏原先各写一套：聊天是"应用名+收起按钮 → 胶囊新建 → 独立滚动列表 →
 * 底部设置"，实验区只有一个方框新建按钮、整栏一起滚、没有应用名也没有设置，
 * 切换视图时有明显的"换了个应用"感（用户 2026-11-30）。
 *
 * 这里只统一外壳，列表内容仍由各自传入：聊天是时间分组的会话，实验区是
 * 最近 + 项目树。外壳一旦只有一份实现，两边就不会再各自漂移。
 */
import clsx from 'clsx'
import type { ReactNode } from 'react'

import { useTranslate } from '../../i18n/index.js'
import { IconPanelLeftOutline16, IconSettingsOutline16, NewChatIcon } from '../base/icons.js'
import { IconButton } from '../base/IconButton.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { ViewSwitcher } from '../../app/ViewSwitcher.js'
import { SyncStatusBar } from './SyncStatusBar.js'
import styles from './Sider.module.css'

export const SiderShell = ({
  children,
  onNewChat,
  onCollapse,
  mobile = false,
  search,
  topAction,
}: {
  /** 列表内容，落在可滚动区里 */
  children: ReactNode
  onNewChat: () => void
  /** 收起：桌面端收进按钮组，移动端关抽屉 */
  onCollapse: () => void
  mobile?: boolean
  /** 列表上方的固定搜索位（聊天搜索用；不传则没有） */
  search?: ReactNode
  /** 顶栏右侧、收起按钮之前的额外按钮（聊天搜索入口用；不传则没有） */
  topAction?: ReactNode
}) => {
  const t = useTranslate()

  return (
    <div className={clsx(styles.sider, mobile && styles.mobile)}>
      {/* 视图切换放在侧栏最顶：两个视图是两个引擎，入口必须在看到列表之前 */}
      <div className={styles.switchWrap}>
        <ViewSwitcher />
      </div>
      <div className={styles.top}>
        <div className={styles.appName}>{t('appName')}</div>
        <div className={styles.topActions}>
          {topAction}
          <IconButton
            size="m"
            icon={<IconPanelLeftOutline16 />}
            tooltip={t('collapseSiderbarButton')}
            tooltipPlacement="bottom"
            onClick={onCollapse}
          />
        </div>
      </div>
      <button type="button" className={styles.newChat} onClick={onNewChat}>
        <span className={styles.newChatIcon}>
          <NewChatIcon />
        </span>
        {t('newChat')}
      </button>
      {search}
      <div className={styles.listWrap}>
        <div className={styles.list}>{children}</div>
      </div>
      <SyncStatusBar />
      <div className={styles.bottom}>
        <button type="button" className={styles.settings} onClick={() => openSettings('general')}>
          <span className={styles.settingsIcon}>
            <IconSettingsOutline16 />
          </span>
          <span className={styles.settingsLabel}>{t('settings')}</span>
        </button>
      </div>
    </div>
  )
}

/** 列表里的一组：分组标题 + 该组的内容。标题吸顶，两边共用 */
export const SiderSection = ({ title, children }: { title: ReactNode; children: ReactNode }) => (
  <div className={styles.section}>
    <div className={styles.sectionHeader}>{title}</div>
    {children}
  </div>
)

/**
 * 收起后的按钮组：展开侧栏 + 新对话。
 *
 * 两个视图的收起态也必须是同一个样子，否则"收起"之后又变成两套外观。
 * 新对话的动作由调用方给——聊天是开本地会话，实验区是进草稿。
 */
export const SiderCollapsed = ({
  onExpand,
  onNewChat,
}: {
  onExpand: () => void
  onNewChat: () => void
}) => {
  const t = useTranslate()
  return (
    <div className={styles.collapsed}>
      <div className={styles.collapsedGroup}>
        <IconButton
          size="m"
          tone="primary"
          icon={<IconPanelLeftOutline16 />}
          tooltip={t('expandSiderbarButton')}
          onClick={onExpand}
        />
        <IconButton
          size="m"
          tone="primary"
          icon={<NewChatIcon />}
          tooltip={t('newChat')}
          onClick={onNewChat}
        />
      </div>
    </div>
  )
}

export { styles as siderStyles }
