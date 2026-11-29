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
import styles from './Agent.module.css'

export const AgentComposer = () => {
  const t = useTranslate()
  const [text, setText] = useState('')
  const [pending, setPending] = useState(false)
  const sessionID = useAgentStore((state) => state.sessionID)
  const status = useAgentStore((state) => state.session?.status ?? 'idle')
  const send = useAgentStore((state) => state.send)
  const stop = useAgentStore((state) => state.stop)

  const disabled = sessionID === ''

  const submit = async () => {
    if (disabled || text.trim() === '' || pending) return
    setPending(true)
    const ok = await send(text)
    if (ok) setText('')
    setPending(false)
  }

  return (
    <div className={styles.composer}>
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
  )
}
