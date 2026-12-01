/**
 * 实验区的侧栏：新建 → 最近（跨项目）→ 项目 → 项目内会话。
 *
 * "最近"与"项目"是同一批数据的两种切法：前者回到刚做的事，后者按项目翻。
 * 跨项目混排时必须标出所属项目，否则同名会话无法分辨。
 *
 * 外层骨架直接复用聊天侧栏的样式类（应用名与收起按钮、胶囊新建、独立滚动列表、
 * 底部设置）：两个视图的侧栏本来就该长得一样，切换视图时才不会像换了个应用。
 * 会话行仍是实验区自己的——它要显示运行状态与所属项目。
 */
import { useTranslate } from '../../i18n/index.js'
import { useAgentStore } from '../store.js'
import type { AgentProject, AgentSessionSummary } from '../types.js'
import { describeSessionActivity } from '../activity.js'
import { SiderSection, SiderShell } from '../../components/sider/SiderShell.js'
import { closeMobileSider } from '../../components/sider/mobileSiderState.js'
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
  onPickProject,
  onCollapse,
  mobile = false,
}: {
  onNewSession: (scopeID: string) => void
  onPickProject: (scopeID: string) => void
  /** 收起侧栏：桌面端收进按钮组，移动端关抽屉 */
  onCollapse: () => void
  /** 移动端放进抽屉：外壳要跟着切成抽屉里的宽度与字号 */
  mobile?: boolean
}) => {
  const t = useTranslate()
  const projects = useAgentStore((state) => state.projects)
  const recent = useAgentStore((state) => state.recent)
  const sessions = useAgentStore((state) => state.sessions)
  const scopeID = useAgentStore((state) => state.scopeID)
  const sessionID = useAgentStore((state) => state.sessionID)
  const openSession = useAgentStore((state) => state.openSession)
  const projectsError = useAgentStore((state) => state.projectsError)
  const sessionStatus = useAgentStore((state) => state.sessionStatus)
  const recentUnread = useAgentStore((state) => state.recentUnread)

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
        {projects.map((project) => (
          <div key={project.id}>
            <button
              type="button"
              className={`${styles.projectRow} ${project.id === scopeID ? styles.projectRowActive : ''}`}
              onClick={() => onPickProject(project.id)}
            >
              <span className={styles.projectName}>{project.name || project.id}</span>
            </button>
            {project.id !== scopeID ? null : sessions.length === 0 ? (
              <div className={styles.rowMeta} style={{ paddingLeft: 10 }}>
                {t('agentNoSessions')}
              </div>
            ) : (
              sessions.map((session) => (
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
        ))}
      </SiderSection>
    </SiderShell>
  )
}
