/**
 * 实验区根视图：与聊天视图并列的一整棵树。
 *
 * 不读写聊天视图的 store、IndexedDB 与 /api/nodes——两套引擎各自的权威不同，
 * 混在一起会让"保存/同步"的语义变得无法解释。
 */
import { useEffect } from 'react'

import { useTranslate } from '../../i18n/index.js'
import { Button } from '../../components/base/Button.js'
import * as api from '../api.js'
import { initAgent, useAgentStore } from '../store.js'
import { AgentComposer } from './AgentComposer.js'
import { AgentSider } from './AgentSider.js'
import { PermissionCard, QuestionCard } from './Cards.js'
import { renderPart } from './parts.js'
import styles from './Agent.module.css'

const STATUS_KEY = {
  idle: 'agentStatusIdle',
  busy: 'agentStatusBusy',
  retry: 'agentStatusRetry',
  paused: 'agentStatusPaused',
} as const

export const AgentView = ({ onLeave }: { onLeave: () => void }) => {
  const t = useTranslate()
  const session = useAgentStore((state) => state.session)
  const sessionID = useAgentStore((state) => state.sessionID)
  const scopeID = useAgentStore((state) => state.scopeID)
  const sessions = useAgentStore((state) => state.sessions)
  const connectivity = useAgentStore((state) => state.connectivity)
  const error = useAgentStore((state) => state.error)
  const openScope = useAgentStore((state) => state.openScope)
  const newSession = useAgentStore((state) => state.newSession)
  const reset = useAgentStore((state) => state.reset)

  useEffect(() => {
    void initAgent()
    // 离开实验区时断开事件流，避免后台常驻一条 SSE
    return () => reset()
  }, [reset])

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
        <span className={styles.topTitle}>{title || t('viewAgent')}</span>
        <span className={styles.topSub}>
          {session ? t(STATUS_KEY[session.status]) : ''}
        </span>
        {connectivity === 'offline' ? (
          <span className={styles.topSub}>{t('agentOffline')}</span>
        ) : null}
        <span style={{ flex: 1 }} />
        <Button variant="outlined" size="s" onClick={onLeave}>
          {t('viewChat')}
        </Button>
      </div>

      {error ? <div className={styles.errorBar}>{error}</div> : null}

      <div className={styles.body}>
        <AgentSider
          onNewSession={(scope) => void newSession(scope)}
          onPickProject={(scope) => {
            void openScope(scope)
            useAgentStore.setState({ sessionID: '', session: null })
          }}
        />
        <div className={styles.main}>
          <div className={styles.scroll}>
            {session === null ? (
              <div className={styles.empty}>
                <span>{t('agentEmptyHint')}</span>
              </div>
            ) : (
              <>
                {session.order.map((id) => renderPart(session.parts[id]))}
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
          </div>
          <AgentComposer />
        </div>
      </div>
    </div>
  )
}
