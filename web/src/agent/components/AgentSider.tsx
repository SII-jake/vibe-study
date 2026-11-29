/**
 * 实验区的侧栏：新建 → 最近（跨项目）→ 项目 → 项目内会话。
 *
 * "最近"与"项目"是同一批数据的两种切法：前者回到刚做的事，后者按项目翻。
 * 跨项目混排时必须标出所属项目，否则同名会话无法分辨。
 */
import { useTranslate } from '../../i18n/index.js'
import { IconNewChatOutline20 } from '../../components/base/icons.js'
import { useAgentStore } from '../store.js'
import type { AgentProject, AgentSessionSummary } from '../types.js'
import styles from './Agent.module.css'
import { ViewSwitcher } from '../../app/ViewSwitcher.js'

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

export const AgentSider = ({
  onNewSession,
  onPickProject,
}: {
  onNewSession: (scopeID: string) => void
  onPickProject: (scopeID: string) => void
}) => {
  const t = useTranslate()
  const projects = useAgentStore((state) => state.projects)
  const recent = useAgentStore((state) => state.recent)
  const sessions = useAgentStore((state) => state.sessions)
  const scopeID = useAgentStore((state) => state.scopeID)
  const sessionID = useAgentStore((state) => state.sessionID)
  const openSession = useAgentStore((state) => state.openSession)
  const projectsError = useAgentStore((state) => state.projectsError)

  return (
    <div className={styles.sider}>
      {/* 与聊天侧栏同位置：两边都能看到切换器，不至于进了实验区就出不去 */}
      <div className={styles.switchWrap}>
        <ViewSwitcher />
      </div>
      <button
        type="button"
        className={styles.newButton}
        onClick={() => scopeID !== '' && onNewSession(scopeID)}
        disabled={scopeID === ''}
      >
        <IconNewChatOutline20 />
        {scopeID === '' ? t('agentSelectProject') : t('agentNewSession')}
      </button>

      {projectsError ? <div className={styles.errorBar}>{projectsError}</div> : null}

      {recent.length === 0 ? null : (
        <>
          <div className={styles.sectionLabel}>{t('agentRecent')}</div>
          {recent.map((session) => (
            <button
              key={`recent-${session.id}`}
              type="button"
              className={`${styles.row} ${session.id === sessionID ? styles.rowActive : ''}`}
              onClick={() => void openSession(session.id, session.scope?.id ?? '')}
            >
              <span className={styles.rowTitle}>{session.title || session.id}</span>
              <span className={styles.rowMeta}>
                {[projectNameOf(session, projects), fmt(session.time?.updated)]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </button>
          ))}
        </>
      )}

      <div className={styles.sectionLabel}>{t('agentProjects')}</div>
      {projects.length === 0 ? <div className={styles.rowMeta}>{t('agentNoProjects')}</div> : null}
      {projects.map((project) => (
        <div key={project.id}>
          <button
            type="button"
            className={`${styles.row} ${project.id === scopeID ? styles.rowActive : ''}`}
            onClick={() => onPickProject(project.id)}
          >
            <span className={styles.rowTitle}>{project.name || project.id}</span>
            <span className={styles.rowMeta}>{project.local?.directory ?? ''}</span>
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
                className={`${styles.row} ${session.id === sessionID ? styles.rowActive : ''}`}
                style={{ paddingLeft: 20 }}
                onClick={() => void openSession(session.id, project.id)}
              >
                <span className={styles.rowTitle}>{session.title || session.id}</span>
                <span className={styles.rowMeta}>{fmt(session.time?.updated)}</span>
              </button>
            ))
          )}
        </div>
      ))}
    </div>
  )
}
