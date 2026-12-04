/**
 * 实验区根视图：与聊天视图并列的一整棵树。
 *
 * 不读写聊天视图的 store、IndexedDB 与 /api/nodes——两套引擎各自的权威不同，
 * 混在一起会让"保存/同步"的语义变得无法解释。
 */
import { useEffect, useRef } from 'react'

import { useTranslate } from '../../i18n/index.js'
import { IconMenuOutline20, IconQuoteOutline16 } from '../../components/base/icons.js'
import { IconButton } from '../../components/base/IconButton.js'
import { CopyButton } from '../../components/messages/CopyButton.js'
import { useIsMobile } from '../../app/viewport.js'
import * as api from '../api.js'
import { initAgent, useAgentStore } from '../store.js'
import { AgentComposer } from './AgentComposer.js'
import { AgentInbox } from './AgentInbox.js'
import { AgentSider } from './AgentSider.js'
import { ModelPicker } from './ModelPicker.js'
import { PermissionCard, QuestionCard } from './Cards.js'
import { PartAttachment, renderPart } from './parts.js'
import { setSiderCollapsed, useSettings } from '../../services/settings.js'
import { SiderCollapsed, siderStyles } from '../../components/sider/SiderShell.js'
import {
  closeMobileSider,
  openMobileSider,
  useMobileSider,
} from '../../components/sider/mobileSiderState.js'
import { groupPartsByMessage } from '../parts.js'
import { quoteTextOf } from '../quote.js'
import type { AgentAttachmentPart } from '../types.js'
import { buildRawFileUrl, decodeFileResponse } from '../files.js'
import { FileLinkContext } from '../../components/markdown/fileLinkContext.js'
import { openPreviewFromContent } from '../../components/preview/fromFile.js'
import styles from './Agent.module.css'

const STATUS_KEY = {
  idle: 'agentStatusIdle',
  busy: 'agentStatusBusy',
  retry: 'agentStatusRetry',
  paused: 'agentStatusPaused',
} as const

export const AgentView = () => {
  const t = useTranslate()
  const session = useAgentStore((state) => state.session)
  const sessionID = useAgentStore((state) => state.sessionID)
  const scopeID = useAgentStore((state) => state.scopeID)
  const sessions = useAgentStore((state) => state.sessions)
  const connectivity = useAgentStore((state) => state.connectivity)
  const error = useAgentStore((state) => state.error)
  const newSession = useAgentStore((state) => state.newSession)
  const reset = useAgentStore((state) => state.reset)
  const addQuote = useAgentStore((state) => state.addQuote)
  const workspace = useAgentStore((state) => state.workspace)
  const loadStatus = useAgentStore((state) => state.loadStatus)
  const isMobile = useIsMobile()
  // 侧栏收起状态与聊天视图共用同一份设置：切过去再切回来仍是收起的
  const siderCollapsed = useSettings((state) => state.siderCollapsed) && !isMobile

  /**
   * 正文里的相对路径 → 向 Synergy 取内容 → 在应用内预览。
   *
   * 相对路径指向宿主工作区里的真实文件，浏览器打不开（会被拼成 https://x.md）；
   * 没有工作区时直接提示，不发出注定失败的请求。
   *
   * 预览状态在全局（components/preview）：聊天视图与实验区共用同一层，
   * 否则同一个文件在两个视图里点开行为不一样。
   */
  const openFile = (path: string) => {
    if (!workspace || scopeID === '') {
      useAgentStore.setState({ error: t('agentFileNoWorkspace') })
      return
    }
    void api
      .readWorkspaceFile(scopeID, workspace, path)
      .then((body) => {
        // 带上原件地址：PDF、Word、Excel 这类读取接口只回元数据，
        // 没有原件地址就等于"能看提示、点下载没反应"
        openPreviewFromContent(
          decodeFileResponse(body, path),
          path,
          buildRawFileUrl(workspace, path, scopeID),
        )
      })
      .catch((cause) => {
        useAgentStore.setState({
          error: t('agentFileUnavailable', {
            reason: cause instanceof Error ? cause.message : String(cause),
          }),
        })
      })
  }
  /**
   * 移动端侧栏抽屉：与聊天视图共用同一份状态（mobileSiderState）。
   *
   * 原先这里是本组件的 useState，切走视图组件就卸载，切回来抽屉又收起——
   * 在边栏里点「Agent」之后边栏自己消失，接着挑已有会话都做不到
   * （用户 2026-12-01）。抽屉是"整个应用的移动端边栏"，不是某个视图的
   * 内部状态，所以必须同源。
   */
  const siderOpen = useMobileSider((state) => state.open)

  // 贴底跟随：agent 在流式输出时内容持续增长，不跟就会被甩在后面；
  // 但用户主动上滑查看历史时不抢滚动（与聊天视图同一取舍）。
  const scrollRef = useRef<HTMLDivElement>(null)
  const stickRef = useRef(true)
  const partCount = session ? session.order.length : 0

  useEffect(() => {
    const element = scrollRef.current
    if (!element || !stickRef.current) return
    element.scrollTop = element.scrollHeight
  }, [partCount, session?.status, sessionID])

  useEffect(() => {
    void initAgent()
    // 离开实验区时断开事件流，避免后台常驻一条 SSE
    return () => reset()
  }, [reset])

  /**
   * 跨项目的"在跑/跑完"只能靠轮询：/event 是按 scope 的，别的项目里跑完的
   * 事件到不了当前订阅。状态表只回非空闲会话（实测 278 字节），3 秒一次
   * 的代价远小于"一个个点开看哪个跑完了"。
   */
  useEffect(() => {
    void loadStatus()
    const timer = window.setInterval(() => void loadStatus(), 3000)
    return () => window.clearInterval(timer)
  }, [loadStatus])

  const title = sessions.find((item) => item.id === sessionID)?.title ?? ''
  const questions = session ? Object.values(session.questions) : []
  const permissions = session ? Object.values(session.permissions) : []

  const replyQuestion = async (requestID: string, answers: string[][]) => {
    try {
      await api.replyQuestion(requestID, scopeID, answers)
    } catch (cause) {
      useAgentStore.setState({ error: cause instanceof Error ? cause.message : String(cause) })
    }
  }

  const rejectQuestion = async (requestID: string) => {
    try {
      await api.rejectQuestion(requestID, scopeID)
    } catch (cause) {
      useAgentStore.setState({ error: cause instanceof Error ? cause.message : String(cause) })
    }
  }

  const replyPermission = async (
    requestID: string,
    reply: 'once' | 'session' | 'always' | 'reject',
  ) => {
    try {
      await api.replyPermission(requestID, scopeID, reply)
    } catch (cause) {
      useAgentStore.setState({ error: cause instanceof Error ? cause.message : String(cause) })
    }
  }

  return (
    <div className={styles.view}>
      <div className={styles.topBar}>
        {isMobile ? (
          <button
            type="button"
            className={styles.menuButton}
            aria-label={t('expandSiderbarButton')}
            onClick={openMobileSider}
          >
            <IconMenuOutline20 />
          </button>
        ) : null}
        <span className={styles.topTitle}>{title || t('viewAgent')}</span>
        <span className={styles.topSub}>
          {session ? t(STATUS_KEY[session.status]) : ''}
        </span>
        {connectivity === 'offline' ? (
          <span className={styles.topSub}>{t('agentOffline')}</span>
        ) : null}
        <span style={{ flex: 1 }} />
        {session ? <ModelPicker /> : null}
      </div>

      {error ? <div className={styles.errorBar}>{error}</div> : null}

      {/* 手机抽屉盖住整屏，包括顶栏：挂在视图根上，不能放进 .body。
          .body 是 position: relative，抽屉若在里面就会从顶栏下沿开始量，
          高度短一整条顶栏（用户 2026-11-30）。 */}
      {isMobile && siderOpen ? (
        <>
          <div className={styles.siderMask} onClick={closeMobileSider} />
          <div className={siderStyles.drawer}>
            <AgentSider
              mobile
              onCollapse={closeMobileSider}
              onNewSession={(scope) => {
                // 一次没选过项目也照样进新对话：输入框上方有项目下拉，
                // 进去再选即可，不必先绕去侧栏（用户 2026-11-30）
                void newSession(scope)
                closeMobileSider()
              }}
              onNewSessionInProject={(scope) => {
                // 在指定项目下开新对话：点项目行右侧那个加号
                void newSession(scope)
                closeMobileSider()
              }}
            />
          </div>
        </>
      ) : null}

      <div className={styles.body}>
        {/* 侧栏与聊天视图同一套骨架与收起行为（用户 2026-11-30）：
            桌面常驻/收起，移动端是上面的整屏抽屉 */}
        {!isMobile && !siderCollapsed ? (
          <AgentSider
            onCollapse={() => setSiderCollapsed(true)}
            onNewSession={(scope) => {
              void newSession(scope)
            }}
            onNewSessionInProject={(scope) => {
              void newSession(scope)
            }}
          />
        ) : null}
        {!isMobile && siderCollapsed ? (
          <SiderCollapsed
            onExpand={() => setSiderCollapsed(false)}
            onNewChat={() => void newSession(scopeID)}
          />
        ) : null}
        <div className={styles.main}>
          <div
            ref={scrollRef}
            className={styles.scroll}
            onScroll={(event) => {
              const element = event.currentTarget
              stickRef.current =
                element.scrollHeight - element.scrollTop - element.clientHeight < 40
            }}
          >
            <FileLinkContext.Provider value={openFile}>
            {/* 空态（选项目 / 空提示）时给正文列撑满高度，内容才落在屏幕中部 */}
            <div
              className={`${styles.column} ${
                session === null || session.order.length === 0 ? styles.columnFill : ''
              }`}
            >
            {/* 草稿态 session 是空状态而不是 null，光判 null 会让正文一片空白；
                没有任何 part 时同样按空态渲染 */}
            {session === null || session.order.length === 0 ? (
              <div className={styles.empty}>
                {/* 项目选择在输入框上方的下拉里（用户 2026-11-30）。
                    正文只留一句提示，不再平铺项目列表——列表会把对话区挤乱。 */}
                <span>{scopeID === '' ? t('agentPickProjectHint') : t('agentEmptyHint')}</span>
              </div>
            ) : (
              <>
                {groupPartsByMessage(session).map((group) => {
                  // 只拿正文做复制/引用：思考与工具调用对"回到某个结论"没帮助
                  const quoted = quoteTextOf(group.parts)
                  const actions =
                    quoted === '' ? null : (
                      <div className={styles.turnActions}>
                        <CopyButton text={quoted} />
                        <IconButton
                          icon={<IconQuoteOutline16 />}
                          tooltip={t('agentQuote')}
                          tooltipPlacement="bottom"
                          onClick={() =>
                            addQuote({
                              messageID: group.messageID,
                              role: group.role,
                              text: quoted,
                            })
                          }
                        />
                      </div>
                    )
                  return group.role === 'user' ? (
                    // 用户的话用气泡靠右，与聊天视图一致；否则与 agent 输出混成一团。
                    // data-select-text：手机壳只在标了这个的区域放行系统选择菜单，
                    // 不标就长按选不了、复制不了（用户 2026-12-02）。
                    <div
                      key={group.messageID}
                      className={`${styles.turn} ${styles.turnUser}`}
                      data-select-text=""
                    >
                       {group.parts.map((part) => {
                         if (part.type === 'text') {
                           return (
                             <div key={part.id} className={styles.bubble}>
                               {(part as { text: string }).text}
                             </div>
                           )
                         }
                         // 附件也要显示：发出去的图片看不见，用户会以为没传上去
                         if (part.type === 'attachment') {
                           return <PartAttachment key={part.id} part={part as AgentAttachmentPart} />
                         }
                         return null
                       })}
                      {actions}
                    </div>
                  ) : (
                    <div
                      key={group.messageID}
                      className={`${styles.turn} ${styles.turnAssistant}`}
                      data-select-text=""
                    >
                      {group.parts.map((part) => renderPart(part))}
                      {actions}
                    </div>
                  )
                })}
                {questions.map((request) => (
                  <QuestionCard
                    key={request.id}
                    request={request}
                    onReply={(answers) => void replyQuestion(request.id, answers)}
                    onReject={() => void rejectQuestion(request.id)}
                  />
                ))}
                {permissions.map((request) => (
                  <PermissionCard
                    key={request.id}
                    request={request}
                    onReply={(reply) => void replyPermission(request.id, reply)}
                  />
                ))}
              </>
            )}
            {/* 排队消息贴在最下面：它属于"还没发生的事"，不混进已完成的对话流 */}
            <AgentInbox />
            </div>
            </FileLinkContext.Provider>
          </div>
          <AgentComposer />
        </div>
      </div>
    </div>
  )
}
