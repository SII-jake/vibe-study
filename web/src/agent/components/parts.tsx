/**
 * 单条 part 的渲染：文字、思考、工具卡片、步骤脚注。
 *
 * 工具卡片是"看它做实验"的主体，不是附件：默认折叠，展开后给出 input 与 output
 * 原文。这里刻意不做美化（不转 Markdown、不截断字段），因为用户要看的是 agent
 * 实际拿到了什么、回了什么。
 */
import { useState } from 'react'

import { useTranslate } from '../../i18n/index.js'
import { describeToolState } from '../parts.js'
import type {
  AgentPart,
  AgentReasoningPart,
  AgentStepFinishPart,
  AgentTextPart,
  AgentToolPart,
} from '../types.js'
import styles from './Agent.module.css'

const TONE_CLASS: Record<string, string> = {
  ok: styles.toneOk,
  error: styles.toneError,
  muted: styles.toneMuted,
  active: styles.toneActive,
}

/** 把未知结构转成可读文本：字符串原样，对象缩进两格。 */
const show = (value: unknown): string => {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

export const PartText = ({ part }: { part: AgentTextPart }) => (
  <p className={styles.text}>{part.text}</p>
)

export const PartReasoning = ({ part }: { part: AgentReasoningPart }) => {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  if (part.text.trim() === '') return null
  return (
    <div>
      <button type="button" className={styles.toolHead} onClick={() => setOpen(!open)}>
        <span className={styles.toolBrief}>
          {open ? t('agentReasoningHide') : t('agentReasoningShow')}
        </span>
      </button>
      {open ? <div className={styles.reasoning}>{part.text}</div> : null}
    </div>
  )
}

export const PartTool = ({ part }: { part: AgentToolPart }) => {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const view = describeToolState(part.state)

  // 按语义键取文案：不再靠中文串反查，改语言时才不会静默错位
  const label =
    view.key === 'done'
      ? t('agentToolDone')
      : view.key === 'failed'
        ? t('agentToolFailed')
        : view.key === 'cancelled'
          ? t('agentToolCancelled')
          : view.key === 'running'
            ? t('agentToolRunning')
            : t('agentToolPrepare')

  const input = 'input' in part.state ? part.state.input : undefined
  const output =
    part.state.status === 'completed'
      ? part.state.output
      : part.state.status === 'error'
        ? part.state.error
        : undefined

  return (
    <div className={styles.tool}>
      <button type="button" className={styles.toolHead} onClick={() => setOpen(!open)}>
        <span className={styles.toolName}>{part.tool}</span>
        <span className={styles.toolBrief}>{part.workBrief ?? ''}</span>
        <span className={`${styles.toolState} ${TONE_CLASS[view.tone] ?? styles.toneMuted}`}>
          {label}
        </span>
      </button>
      {open ? (
        <div className={styles.toolBody}>
          {view.truncated ? (
            <div className={styles.toolLabel}>{t('agentToolTruncated')}</div>
          ) : null}
          {input === undefined ? null : (
            <>
              <div className={styles.toolLabel}>{t('agentToolInput')}</div>
              <pre className={styles.toolPre}>{show(input)}</pre>
            </>
          )}
          {output === undefined || output === '' ? null : (
            <>
              <div className={styles.toolLabel}>{t('agentToolOutput')}</div>
              <pre className={styles.toolPre}>{show(output)}</pre>
            </>
          )}
        </div>
      ) : null}
    </div>
  )
}

export const PartStepFinish = ({ part }: { part: AgentStepFinishPart }) => {
  const t = useTranslate()
  const tokens = part.tokens ?? {}
  const parts: string[] = []
  if (typeof tokens.input === 'number') parts.push(`in ${tokens.input}`)
  if (typeof tokens.output === 'number') parts.push(`out ${tokens.output}`)
  if (typeof part.cost === 'number') parts.push(`${t('agentStepCost')} ${part.cost.toFixed(4)}`)
  if (parts.length === 0) return null
  return <div className={styles.toolLabel}>{parts.join(' · ')}</div>
}

/** 按 part 类型分发；未实现的类型直接跳过，不占位。 */
export const renderPart = (part: AgentPart) => {
  switch (part.type) {
    case 'text':
      return <PartText key={part.id} part={part as AgentTextPart} />
    case 'reasoning':
      return <PartReasoning key={part.id} part={part as AgentReasoningPart} />
    case 'tool':
      return <PartTool key={part.id} part={part as AgentToolPart} />
    case 'step-finish':
      return <PartStepFinish key={part.id} part={part as AgentStepFinishPart} />
    default:
      return null
  }
}
