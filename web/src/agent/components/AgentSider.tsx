/**
 * 实验区的侧栏：新建 → 最近（跨项目）→ 项目 → 项目内会话。
 *
 * "最近"与"项目"是同一批数据的两种切法：前者回到刚做的事，后者按项目翻。
 * 跨项目混排时必须标出所属项目，否则同名会话无法分辨。
 *
 * 外层骨架直接复用聊天侧栏的样式类（应用名与收起按钮、胶囊新建、独立滚动列表、
 * 底部设置）：两个视图的侧栏本来就该长得一样，切换视图时才不会像换了个应用。
 * 会话行仍是实验区自己的——它要显示运行状态与所属项目。
 *
 * 项目行上是两个独立动作（用户 2026-12-02）：点名字只是展开/收起会话列表，
 * 想在这个项目下开新对话点它右边的加号。上一版把"点项目名"做成"切到该项目并
 * 关掉当前会话"，结果把输入框弄死了——关会话连草稿一起清，用户必须再去
 * 输入框上方重选一次项目才能打字。而"点项目"在用户心里只是想看看有哪些会话。
 */
import { useEffect, useState } from 'react'

import { useTranslate } from '../../i18n/index.js'
import { useAgentStore } from '../store.js'
import type { AgentProject, AgentSessionSummary } from '../types.js'
import { describeSessionActivity } from '../activity.js'
import { SiderSection, SiderShell } from '../../components/sider/SiderShell.js'
import { closeMobileSider } from '../../components/sider/mobileSiderState.js'
import { IconChevronDownOutline14, IconChevronRightOutline14, IconPlusOutline14 } from '../../components/base/icons.js'
import styles from './Agent.module.css'

const projectNameOf = (session: AgentSessionSummary, projects: AgentProject[]) => {
  const scopeID = session.scope?.id ?? ''
  const byID = projects.find((project) => project.id === scopeID)
  if (byID?.name) return byID.name
  const directory = session.scope?.local?.directory ?? ''
  return directory === '' ? '' : directory.split('/').filter(Boolean).at(-1) ?? ''
}

const fmt = (time?: number) => {
  if (typeof time !== 'number') return ''
  const date = new Date(time)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getMonth() + 1}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/**
 * 行首的状态标记：在跑一个跳动的点，停住一个横杠，跑完了一个未读角标。
 *
 * 空闲不画任何东西——侧栏大部分会话都空闲，全画上标记反而看不出重点。
 */
const ActivityMark = ({ view }: { view: ReturnType<typeof describeSessionActivity> }) => {
  const t = useTranslate()
  if (view.kind === 'running') {
    return (
      <span
        className={`${styles.activityMark} ${styles.activityRunning}`}
        title={view.tool ? `${t('agentActivityRunning')} · ${view.tool}` : t('agentActivityRunning')}
        aria-label={t('agentActivityRunning')}
      />
    )
  }
  if (view.kind === 'paused') {
    return (
      <span
        className={`${styles.activityMark} ${styles.activityPaused}`}
        title={t('agentActivityPaused')}
        aria-label={t('agentActivityPaused')}
      />
    )
  }
  if (view.kind === 'done') {
    return (
      <span
        className={`${styles.activityMark} ${styles.activityDone}`}
        title={t('agentActivityDone')}
        aria-label={t('agentActivityDone')}
      >
        {view.count}
      </span>
    )
  }
  return null
}

export const AgentSider = ({
  onNewSession,
  onNewSessionInProject,
  onCollapse,
  mobile = false,
}: {
  onNewSession: (scopeID: string) => void
  /** 在指定项目下开新对话（项目行右侧那个加号） */
  onNewSessionInProject: (scopeID: string) => void
  /** 收起侧栏：桌面端收进按钮组，移动端关抽屉 */
  onCollapse: () => void
  /** 移动端放进抽屉：外壳要跟着切成抽屉里的宽度与字号 */
  mobile?: boolean
}) => {
  const t = useTranslate()
  const projects = useAgentStore((state) => state.projects)
  const recent = useAgentStore((state) => state.recent)
  const sessions = useAgentStore((state) => state.sessions)
  const sessionsByScope = useAgentStore((state) => state.sessionsByScope)
  const loadProjectSessions = useAgentStore((state) => state.loadProjectSessions)
  const scopeID = useAgentStore((state) => state.scopeID)
  const sessionID = useAgentStore((state) => state.sessionID)
  const openSession = useAgentStore((state) => state.openSession)
  const projectsError = useAgentStore((state) => state.projectsError)
  const sessionStatus = useAgentStore((state) => state.sessionStatus)
  const recentUnread = useAgentStore((state) => state.recentUnread)
  const connID = useAgentStore((state) => state.connID)
  const connections = useAgentStore((state) => state.connections)
  const switchConn = useAgentStore((state) => state.switchConn)
  const loadConnections = useAgentStore((state) => state.loadConnections)
  /** 连接列表是否展开；只有一条连接时按钮不展开列表 */
  const [connOpen, setConnOpen] = useState(false)

  /**
   * 哪几个项目是展开的。默认把当前项目展开：进来看得到自己正在用的那条。
   * 这份状态只活在侧栏里，切换视图重建也没关系——它不是业务状态。
   */
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set(scopeID === '' ? [] : [scopeID]),
  )

  const sessionsOf = (projectID: string): AgentSessionSummary[] =>
    // 优先读按项目的缓存：切到别的项目的会话后，store 里的 sessions 还停在
    // 上一个项目，拿它兜底会把旧项目的会话画到新项目名下
    sessionsByScope[projectID] ?? (projectID === scopeID ? sessions : [])

  /**
   * 当前项目始终展开。用户可能从「最近」或别的项目的列表里点进一个会话，
   * 那之后若当前项目是收起的，侧栏就找不到自己刚才打开的那条。
   */
  useEffect(() => {
    if (scopeID === '') return
    setExpanded((current) => {
      if (current.has(scopeID)) return current
      const next = new Set(current)
      next.add(scopeID)
      return next
    })
  }, [scopeID])

  const toggleProject = (projectID: string) => {
    const opening = !expanded.has(projectID)
    setExpanded((current) => {
      const next = new Set(current)
      if (opening) next.add(projectID)
      else next.delete(projectID)
      return next
    })
    // 展开时才拉列表：侧栏里项目可能很多，一次性全拉等于把别人的列表也铺出来
    if (opening && projectID !== scopeID && sessionsByScope[projectID] === undefined) {
      void loadProjectSessions(projectID)
    }
  }

  /**
   * 点会话 = 要把正文露出来，抽屉必须让开。
   *
   * 抽屉改成共享状态后不再随卸载重置，这里不显式关就会一直盖在正文上，
   * 看着像"点了没反应"（用户 2026-12-01）。聊天侧栏的行一直是这么做的。
   */
  const pick = (id: string, scope: string) => {
    void openSession(id, scope)
    closeMobileSider()
  }

  return (
    <SiderShell
      mobile={mobile}
      onCollapse={onCollapse}
      onNewChat={() => onNewSession(scopeID)}
    >
      {connections.length > 0 ? (
        <div className={styles.connSwitch}>
          <button
            type="button"
            className={styles.connCurrent}
            aria-expanded={connOpen}
            onClick={() => {
              // 每次打开都重探一次在线状态：它只在进视图时拉过，可能已经过期
              void loadConnections()
              if (connections.length > 1) setConnOpen((open) => !open)
            }}
          >
            <span
              className={`${styles.connDot} ${
                connections.find((conn) => conn.id === connID)?.online ? styles.connDotOn : ''
              }`}
            />
            <span className={styles.connName}>
              {connections.find((conn) => conn.id === connID)?.name ?? connID}
            </span>
            {connections.length > 1 ? <IconChevronDownOutline14 /> : null}
          </button>
          {connOpen && connections.length > 1 ? (
            <div className={styles.connList}>
              {connections.map((conn) => (
                <button
                  key={conn.id}
                  type="button"
                  className={`${styles.connItem} ${conn.id === connID ? styles.connItemActive : ''}`}
                  onClick={() => {
                    setConnOpen(false)
                    if (conn.id !== connID) void switchConn(conn.id)
                  }}
                >
                  <span className={`${styles.connDot} ${conn.online ? styles.connDotOn : ''}`} />
                  <span className={styles.connName}>{conn.name}</span>
                  {conn.online ? null : (
                    <span className={styles.connOffline}>{t('agentConnOffline')}</span>
                  )}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {projectsError ? <div className={styles.errorBar}>{projectsError}</div> : null}

      {recent.length === 0 ? null : (
        <SiderSection
          title={
            <>
              {t('agentRecent')}
              {/* 未读完成总数：侧栏收起时也能看出"有东西跑完了" */}
              {recentUnread > 0 ? (
                <span className={styles.sectionBadge}>{recentUnread}</span>
              ) : null}
            </>
          }
        >
          {recent.map((session) => (
            <button
              key={`recent-${session.id}`}
              type="button"
              className={`${styles.row} ${session.id === sessionID ? styles.rowActive : ''}`}
              onClick={() => pick(session.id, session.scope?.id ?? '')}
            >
              <span className={styles.rowTitleLine}>
                <ActivityMark
                  view={describeSessionActivity({
                    status: sessionStatus[session.id],
                    completionNotice: session.completionNotice,
                  })}
                />
                <span className={styles.rowTitle}>{session.title || session.id}</span>
              </span>
              <span className={styles.rowMeta}>
                {[projectNameOf(session, projects), fmt(session.time?.updated)]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </button>
          ))}
        </SiderSection>
      )}

      <SiderSection title={t('agentProjects')}>
        {projects.length === 0 ? (
          <div className={styles.rowMeta}>{t('agentNoProjects')}</div>
        ) : null}
        {projects.map((project) => {
          const name = project.name || project.id
          const open = expanded.has(project.id)
          const list = sessionsOf(project.id)
          return (
            <div key={project.id}>
              <div className={styles.projectLine}>
                <button
                  type="button"
                  className={`${styles.projectRow} ${project.id === scopeID ? styles.projectRowActive : ''}`}
                  aria-expanded={open}
                  onClick={() => toggleProject(project.id)}
                >
                  <span className={styles.projectChevron}>
                    {open ? <IconChevronDownOutline14 /> : <IconChevronRightOutline14 />}
                  </span>
                  <span className={styles.projectName}>{name}</span>
                </button>
                <button
                  type="button"
                  className={styles.projectNew}
                  aria-label={t('agentNewSessionInProject', { name })}
                  onClick={() => onNewSessionInProject(project.id)}
                >
                  <IconPlusOutline14 />
                </button>
              </div>
              {!open ? null : list.length === 0 ? (
                <div className={styles.rowMeta} style={{ paddingLeft: 10 }}>
                  {t('agentNoSessions')}
                </div>
              ) : (
                list.map((session) => (
                  <button
                    key={session.id}
                    type="button"
                    className={`${styles.sessionRow} ${session.id === sessionID ? styles.rowActive : ''}`}
                    onClick={() => pick(session.id, project.id)}
                  >
                    <span className={styles.rowTitleLine}>
                      <ActivityMark
                        view={describeSessionActivity({
                          status: sessionStatus[session.id],
                          completionNotice: session.completionNotice,
                        })}
                      />
                      <span className={styles.rowTitle}>{session.title || session.id}</span>
                    </span>
                    <span className={styles.rowMeta}>{fmt(session.time?.updated)}</span>
                  </button>
                ))
              )}
            </div>
          )
        })}
      </SiderSection>
    </SiderShell>
  )
}
