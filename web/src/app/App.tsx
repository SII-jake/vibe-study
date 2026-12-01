import { useEffect } from 'react'
import { useTranslate } from '../i18n/index.js'
import { useSettings } from '../services/settings.js'
import { useIsMobile, useMobileViewport, usePreventPageScroll } from './viewport.js'
import {
  bindChatPersistence,
  initChat,
  retrySaveSessions,
  selectSession,
  useChatStore,
} from '../services/chat/store.js'
import { SearchPanel } from '../components/search/SearchPanel.js'
import { closeSearchPanel } from '../components/search/searchPanelState.js'
import { SessionView } from '../components/session/SessionView.js'
import { MobileHeader } from '../components/session/MobileHeader.js'
import { Welcome } from '../components/session/Welcome.js'
import { ensureApiKey } from '../components/settings/settingsDialogState.js'
import { SettingsDialog } from '../components/settings/SettingsDialog.js'
import { Toast } from '../components/base/Toast.js'
import { showToast } from '../components/base/toastState.js'
import { PreviewLayer } from '../components/preview/PreviewLayer.js'
import { onUploadNotice } from '../services/attachments.js'
import { Button } from '../components/base/Button.js'
import { stopReadAloud } from '../services/speech/readAloud.js'
import { CollapsedSider } from '../components/sider/CollapsedSider.js'
import { closeMobileSider } from '../components/sider/mobileSiderState.js'
import { MobileSider, Sider } from '../components/sider/Sider.js'
import { AgentView } from '../agent/components/AgentView.js'
import { useBackGestureSider } from './backGesture.js'
import { useAppView } from './viewState.js'
import styles from './App.module.css'

export const App = () => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  /** 视图：聊天（现有）与实验（Synergy）是两个独立引擎，互不共享状态。 */
  const view = useAppView((state) => state.view)
  const locale = useSettings((state) => state.locale)
  // 移动端侧边栏以独立抽屉管理开合状态
  const siderCollapsed = useSettings((state) => state.siderCollapsed) && !isMobile
  const ready = useChatStore((state) => state.ready)
  const initError = useChatStore((state) => state.initError)
  const saveError = useChatStore((state) => Object.values(state.sessionSaveErrors).some(Boolean))
  // 同步推送失败（B）：以前只进 console，手机上完全看不到写入没上去
  const syncError = useChatStore((state) => state.syncError)
  const importingHistory = useChatStore((state) => state.importingHistory)
  const session = useChatStore((state) =>
    state.activeId !== null && Object.hasOwn(state.sessionCache, state.activeId)
      ? state.sessionCache[state.activeId]
      : undefined
  )
  const sessionLoadError = useChatStore((state) =>
    state.activeId === null ? false : state.sessionLoadErrors[state.activeId] === true
  )
  const frameRef = useMobileViewport(isMobile)
  const activeId = useChatStore((state) => state.activeId)

  usePreventPageScroll(isMobile)
  // 手机端返回手势开/收侧栏（用户 2026-12-01）：深层退层仍归 SessionView，
  // 这里只接它没接住的那一次。不按视图限制——用户明确"所有模式都这样，
  // 不需要限制"（2026-12-01）；只有桌面端不启用，那里没有系统返回手势。
  useBackGestureSider(isMobile)

  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  // 文件数、存储空间达到上限时，附件上只显示「上传失败」，原因用 toast 说明
  useEffect(() => onUploadNotice(showToast), [])
  useEffect(bindChatPersistence, [])

  // 搜索结果面板只属于当前会话
  useEffect(closeSearchPanel, [activeId])
  // 切换会话时停止朗读
  useEffect(stopReadAloud, [activeId])
  // 移动端选中会话、切换布局后收起抽屉
  useEffect(closeMobileSider, [activeId, isMobile])

  useEffect(() => {
    void initChat()
    // 首次打开先在设置里输入 API Key
    ensureApiKey()
  }, [])

  return (
    <>
      <div ref={frameRef} className={styles.frame}>
        {/* 实验视图自带侧栏（项目/会话树），不复用聊天侧栏 */}
        {view === 'chat' ? (
          isMobile ? <MobileSider /> : siderCollapsed ? null : <Sider />
        ) : null}
        <main className={styles.main}>
          {view === 'agent' ? (
            <AgentView />
          ) : (
            <>
          {saveError ? (
            <div className={styles.saveError} role="alert">
              <span>{t('sessionSaveFailed')}</span>
              <Button
                variant="outlined"
                size="s"
                disabled={importingHistory}
                onClick={retrySaveSessions}
              >
                {t('retry')}
              </Button>
            </div>
          ) : null}
          {/* 同步推送失败（B，真机反馈 2026-11-22）：以前只进 console，手机上
              完全看不到"这份改动没同步到服务器"——远端 H3 会话因此长期停在旧版本。 */}
          {syncError ? (
            <div className={styles.saveError} role="alert">
              <span>{syncError === 'too-large' ? t('syncTooLarge') : t('syncFailed')}</span>
            </div>
          ) : null}
          <div className={styles.content}>
            {siderCollapsed ? <CollapsedSider /> : null}
            {!ready || (activeId !== null && !session) ? (
              <div className={styles.loadingView}>
                {isMobile ? <MobileHeader /> : null}
                <div className={styles.loadingState} role="status" aria-live="polite">
                  <span>
                    {(!ready ? initError : sessionLoadError)
                      ? t(!ready ? 'sessionListLoadFailed' : 'sessionLoadFailed')
                      : t('sessionLoading')}
                  </span>
                  {(!ready ? initError : sessionLoadError) ? (
                    <Button
                      variant="outlined"
                      size="m"
                      onClick={() => {
                        if (!ready) {
                          void initChat()
                        } else if (activeId !== null) {
                          selectSession(activeId)
                        }
                      }}
                    >
                      {t('retry')}
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : session ? (
              <SessionView session={session} siderCollapsed={siderCollapsed} />
            ) : (
              <Welcome />
            )}
          </div>
            </>
          )}
        </main>
        {view === 'chat' ? <SearchPanel /> : null}
      </div>
      <SettingsDialog />
      {/* 预览层只有一份，挂在根上：聊天视图与实验区的图片/文件共用它，
          免得同一样东西在两个视图里点开行为不一样（用户 2026-12-01） */}
      <PreviewLayer />
      <Toast />
    </>
  )
}
