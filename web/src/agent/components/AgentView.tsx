/**
 * 实验区根视图：与聊天视图并列的一整棵树。
 *
 * 不读写聊天视图的 store、IndexedDB 与 /api/nodes——两套引擎各自的权威不同，
 * 混在一起会让"保存/同步"的语义变得无法解释。
 */
import { useEffect, useRef, useState } from 'react'

import { useTranslate } from '../../i18n/index.js'
import {
  IconChevronDownOutline14,
  IconMenuOutline20,
  IconOutlineList16,
  IconQuoteOutline16,
  IconRefreshOutline16,
} from '../../components/base/icons.js'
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
import { titleOf } from '../title.js'
import { quoteTextOf } from '../quote.js'
import { isFastUpScroll, outlineOf } from '../outline.js'
import type { AgentAttachmentPart } from '../types.js'
import { buildFileViewUrl, buildRawFileUrl, decodeFileResponse } from '../files.js'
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
  const recent = useAgentStore((state) => state.recent)
  const sessionTitle = useAgentStore((state) => state.sessionTitle)
  const connectivity = useAgentStore((state) => state.connectivity)
  const error = useAgentStore((state) => state.error)
  const newSession = useAgentStore((state) => state.newSession)
  const reset = useAgentStore((state) => state.reset)
  const addQuote = useAgentStore((state) => state.addQuote)
  const revertTo = useAgentStore((state) => state.revertTo)
  /**
   * 长对话定位：快速向上滑时浮出「我说过什么」面板，只列自己发的消息。
   * 触发按一次采样的速度判定，不是累计位移——慢慢拖十几屏不该弹（用户 2026-12-04）。
   */
  const [outlineOpen, setOutlineOpen] = useState(false)
  /**
   * 快速上滑后先浮一个淡淡的小按钮，2 秒内不点就自己消失。
   *
   * 不直接弹面板：面板会盖住正文，用户只是想往回翻时被打断更烦（用户 2026-12-04）。
   */
  const [outlineHint, setOutlineHint] = useState(false)
  const outlineHintTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined)
  /** 跳转前的位置：给「回到刚才」用 */
  /**
   * 「到底部」浮层：往上翻历史时浮现，2 秒不点自己收起。
   *
   * 原来这里给的是「跳到某条消息」后的「回到刚才」，用户 2026-12-14 明确说没用——
   * 想回去的多半就是最新几条，而它把人钉在跳转前的位置。换成一个真正常用的动作。
   */
  const [showToBottom, setShowToBottom] = useState(false)
  const toBottomTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined)
  const scrollSampleRef = useRef({ top: 0, at: 0 })
  const outlineCooldownRef = useRef(0)
  useEffect(
    () => () => {
      clearTimeout(outlineHintTimerRef.current)
      clearTimeout(toBottomTimerRef.current)
    },
    [],
  )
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
          // 路径式查看地址：HTML 里的相对资源能跟着解析，PDF 交给 pdf.js
          buildFileViewUrl(workspace, path, scopeID),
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

  /**
   * 顶栏标题：recent 每轮结束都会刷新，是最新的一份；详情的 sessionTitle 次之；
   * 项目列表里的那条最容易停在创建时的占位串。占位串一律当没标题（显示「Agent」）。
   */
  const title = titleOf({
    recent: recent.find((item) => item.id === sessionID)?.title,
    sessionTitle,
    sessions: sessions.find((item) => item.id === sessionID)?.title,
  })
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

  /** 面板数据：只取自己发的消息，助手回复不进去 */
  const outline = session === null ? [] : outlineOf(groupPartsByMessage(session))

  /** 跳到某条消息（回程改成统一往底部滚，不再单独记位置） */
  const jumpTo = (messageID: string) => {
    const element = scrollRef.current
    if (!element) return
    const node = element.querySelector(`[data-message-id="${messageID}"]`)
    if (!node) return
    setOutlineOpen(false)
    // 跳到远处本身就是一次长距离上移，会被自己的 fling 判定当成"快速上滑"
    // 又把面板弹回来。跳转期间先压住触发。
    outlineCooldownRef.current = performance.now() + 1500
    node.scrollIntoView({ block: 'start', behavior: 'smooth' })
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
          {/* 滚动区 + 浮层列：浮层贴这一层的下沿，正好落在输入框上方，
              不再用写死的 bottom 像素去猜输入框有多高 */}
          <div className={styles.scrollWrap}>
          <div
            ref={scrollRef}
            className={styles.scroll}
            data-agent-scroll=""
            onScroll={(event) => {
              const element = event.currentTarget
              const distance = element.scrollHeight - element.scrollTop - element.clientHeight
              stickRef.current = distance < 40
              // 离底部够远才浮现；每次滚动重置 2 秒倒计时，停下就自己收起
              if (distance > 120) {
                setShowToBottom(true)
                clearTimeout(toBottomTimerRef.current)
                toBottomTimerRef.current = setTimeout(() => setShowToBottom(false), 2000)
              } else {
                clearTimeout(toBottomTimerRef.current)
                setShowToBottom(false)
              }
              const now = performance.now()
              const sample = scrollSampleRef.current
              const fast = isFastUpScroll({
                prevTop: sample.top,
                top: element.scrollTop,
                dt: now - sample.at,
                viewport: element.clientHeight,
              })
              scrollSampleRef.current = { top: element.scrollTop, at: now }
              // 冷却：一次手势会触发很多帧，不加会连开多次
              if (fast && now - outlineCooldownRef.current > 800) {
                outlineCooldownRef.current = now
                setOutlineHint(true)
                clearTimeout(outlineHintTimerRef.current)
                outlineHintTimerRef.current = setTimeout(() => setOutlineHint(false), 2000)
              }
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
                        {group.role === 'user' ? (
                          <IconButton
                            icon={<IconRefreshOutline16 />}
                            tooltip={t('agentRevert')}
                            tooltipPlacement="bottom"
                            onClick={() => void revertTo(group.messageID)}
                          />
                        ) : null}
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
                      data-message-id={group.messageID}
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
                      data-message-id={group.messageID}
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
            {/* 浮层列：消息跳转入口在上、到底部在下，右对齐成一列 */}
            <div className={styles.floaters} data-floaters="">
              {/* 先给一个淡入口，两秒不点就消失；真要看列表再点开 */}
              {outlineHint && !outlineOpen ? (
                <button
                  type="button"
                  className={styles.floater}
                  data-outline-hint=""
                  aria-label={t('agentOutlineHint')}
                  title={t('agentOutlineHint')}
                  onClick={() => {
                    clearTimeout(outlineHintTimerRef.current)
                    setOutlineHint(false)
                    setOutlineOpen(true)
                  }}
                >
                  <IconOutlineList16 />
                </button>
              ) : null}
              {showToBottom ? (
                <button
                  type="button"
                  className={styles.floater}
                  data-to-bottom=""
                  aria-label={t('agentToBottom')}
                  title={t('agentToBottom')}
                  onClick={() => {
                    // 往下跳同样是一次长距离滚动，压住"快速上滑"的误判
                    outlineCooldownRef.current = performance.now() + 1500
                    const element = scrollRef.current
                    if (element) element.scrollTo({ top: element.scrollHeight, behavior: 'smooth' })
                    clearTimeout(toBottomTimerRef.current)
                    setShowToBottom(false)
                  }}
                >
                  <IconChevronDownOutline14 />
                </button>
              ) : null}
            </div>
          </div>
          {/* 长对话定位：只列自己发的消息，点一条跳过去 */}
          {outlineOpen ? (
            <div className={styles.outlineMask} onClick={() => setOutlineOpen(false)}>
              <div className={styles.outlinePanel} onClick={(event) => event.stopPropagation()}>
                <div className={styles.outlineTitle}>{t('agentOutlineTitle')}</div>
                {outline.length === 0 ? (
                  <div className={styles.outlineEmpty}>{t('agentOutlineEmpty')}</div>
                ) : (
                  outline.map((anchor) => (
                    <button
                      key={anchor.messageID}
                      type="button"
                      className={styles.outlineRow}
                      onClick={() => jumpTo(anchor.messageID)}
                    >
                      {anchor.label}
                    </button>
                  ))
                )}
              </div>
            </div>
          ) : null}
          <AgentComposer />
        </div>
      </div>
    </div>
  )
}
