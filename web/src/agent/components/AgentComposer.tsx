/**
 * 实验区的输入框。
 *
 * 发送不禁用：会话忙时上游会自己排队（返回 status: "queued"），客户端只要把
 * "已排队"标出来，不需要另外造锁——那样反而会出现"我看它空着但发不出去"。
 */
import { useState } from 'react'

import { useTranslate } from '../../i18n/index.js'
import { Button } from '../../components/base/Button.js'
import { IconSendOutline16, IconStopFill16 } from '../../components/base/icons.js'
import { useAgentStore } from '../store.js'
import { Picker } from './Picker.js'
import { resolveAgentChoice } from '../parts.js'
import styles from './Agent.module.css'

export const AgentComposer = () => {
  const t = useTranslate()
  const [text, setText] = useState('')
  const [pending, setPending] = useState(false)
  const sessionID = useAgentStore((state) => state.sessionID)
  const draft = useAgentStore((state) => state.draft)
  const status = useAgentStore((state) => state.session?.status ?? 'idle')
  const send = useAgentStore((state) => state.send)
  const stop = useAgentStore((state) => state.stop)
  const agents = useAgentStore((state) => state.agents)
  const agentsLoading = useAgentStore((state) => state.agentsLoading)
  const currentAgent = useAgentStore((state) => state.currentAgent)
  const lastAgent = useAgentStore((state) => state.session?.lastAgent ?? '')
  // 显示"实际生效的那个"：没选过就跟历史会话在跑的 agent，不能拿清单首项顶替
  const shownAgent = resolveAgentChoice(currentAgent, lastAgent)
  const setAgent = useAgentStore((state) => state.setAgent)
  const profiles = useAgentStore((state) => state.profiles)
  const currentProfile = useAgentStore((state) => state.currentProfile)
  const setProfile = useAgentStore((state) => state.setProfile)

  // 草稿态（点了新建但还没发消息）必须能输入，否则永远发不出第一条
  const disabled = sessionID === '' && !draft

  const submit = async () => {
    if (disabled || text.trim() === '' || pending) return
    setPending(true)
    const ok = await send(text)
    if (ok) setText('')
    setPending(false)
  }

  return (
    <div className={styles.composerWrap}>
      <div className={styles.composer}>
        <div className={styles.composerMain}>
          <textarea
          className={styles.composerInput}
        rows={1}
        placeholder={t('agentPlaceholderChat')}
        value={text}
        disabled={disabled}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault()
            void submit()
          }
        }}
      />
        </div>
        {/* 与 Synergy 同构：选择器收在胶囊内部下沿，只影响"下一条消息怎么跑" */}
        <div className={styles.composerFoot}>
          <Picker
            label={agentsLoading ? t('agentPickerLoading') : t('agentPicker')}
            items={agents.map((agent) => ({
              value: agent.name,
              label: agent.name,
              hint: agent.description,
            }))}
            current={shownAgent}
            onPick={setAgent}
            disabled={disabled || agents.length === 0}
            emptyText={t('agentPickerEmpty')}
          />
          <Picker
            label={currentProfile || t('agentProfile')}
            items={profiles.map((profile) => ({
              value: profile.id,
              label: profile.label,
              hint: profile.description,
            }))}
            current={currentProfile}
            onPick={(value) => void setProfile(value)}
            disabled={disabled || profiles.length === 0}
            emptyText={t('agentProfileLoading')}
          />
          <span className={styles.composerBarSpacer} />
        {status === 'busy' || status === 'retry' ? (
          <Button variant="outlined" size="s" onClick={() => void stop()} aria-label={t('agentStop')}>
            <IconStopFill16 />
          </Button>
        ) : null}
        <Button
          size="s"
          disabled={disabled || text.trim() === '' || pending}
          onClick={() => void submit()}
          aria-label={t('agentSending')}
        >
          <IconSendOutline16 />
        </Button>
        </div>
      </div>
    </div>
  )
}
