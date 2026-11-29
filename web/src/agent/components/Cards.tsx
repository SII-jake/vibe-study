/**
 * 提问卡片与权限卡片。
 *
 * 两者都是"agent 在等人"的状态：不处理就会一直等着（提问默认超时一小时），
 * 所以卡片必须显眼、必须能一键处理。提问的答案按题序逐题给数组，自由输入
 * 作为该题的一个标签回传——服务端不校验标签来源，这就是它支持的形态。
 */
import { useEffect, useState } from 'react'

import { useTranslate } from '../../i18n/index.js'
import { Button } from '../../components/base/Button.js'
import { buildQuestionAnswers } from '../parts.js'
import type { PermissionRequest, QuestionInfo, QuestionRequest } from '../types.js'
import styles from './Agent.module.css'

/** 剩余时间按秒刷新；过期后不再倒计时。 */
const useCountdown = (deadline: number | null) => {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (deadline === null) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [deadline])
  if (deadline === null) return null
  const left = Math.max(0, Math.floor((deadline - now) / 1000))
  const minutes = Math.floor(left / 60)
  const seconds = left % 60
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

const QuestionBlock = ({
  question,
  selected,
  custom,
  onToggle,
  onCustom,
}: {
  question: QuestionInfo
  selected: string[]
  custom: string
  onToggle: (label: string) => void
  onCustom: (value: string) => void
}) => {
  const t = useTranslate()
  const multiple = question.multiple === true
  return (
    <div>
      <p className={styles.question}>
        <strong>{question.header}</strong> · {question.question}
      </p>
      {question.options.map((option) => {
        const active = selected.includes(option.label)
        return (
          <button
            key={option.label}
            type="button"
            className={`${styles.option} ${active ? styles.optionSelected : ''}`}
            onClick={() => onToggle(option.label)}
          >
            <span>
              <span className={styles.optionLabel}>
                {active ? '◉' : '○'} {option.label}
              </span>
              {option.description ? (
                <span className={styles.optionDesc}>{option.description}</span>
              ) : null}
            </span>
          </button>
        )
      })}
      {question.allow_custom !== false && question.options.length === 0 ? (
        <input
          className={styles.cardInput}
          type={question.input_type === 'password' ? 'password' : 'text'}
          placeholder={t('agentQuestionOther')}
          value={custom}
          onChange={(event) => onCustom(event.target.value)}
          // 密码型回答一律不落本地：不写 localStorage，也不进 URL
          autoComplete={question.input_type === 'password' ? 'off' : undefined}
        />
      ) : null}
      {question.allow_custom !== false && question.options.length > 0 ? (
        <input
          className={styles.cardInput}
          type={question.input_type === 'password' ? 'password' : 'text'}
          placeholder={t('agentQuestionOther')}
          value={custom}
          onChange={(event) => onCustom(event.target.value)}
          autoComplete={question.input_type === 'password' ? 'off' : undefined}
        />
      ) : null}
      {multiple ? <div className={styles.toolLabel}>{t('agentQuestionMultiple')}</div> : null}
    </div>
  )
}

export const QuestionCard = ({
  request,
  onReply,
  onReject,
}: {
  request: QuestionRequest
  onReply: (answers: string[][]) => void
  onReject: () => void
}) => {
  const t = useTranslate()
  const [selected, setSelected] = useState<string[][]>(() => request.questions.map(() => []))
  const [custom, setCustom] = useState<string[]>(() => request.questions.map(() => ''))

  const deadline =
    typeof request.createdAt === 'number' && typeof request.timeout === 'number'
      ? request.createdAt + request.timeout * 1000
      : null
  const left = useCountdown(deadline)

  const toggle = (index: number, label: string, multiple: boolean) => {
    setSelected((previous) => {
      const next = previous.map((item) => [...item])
      const current = next[index] ?? []
      if (!multiple) next[index] = current.includes(label) ? [] : [label]
      else
        next[index] = current.includes(label)
          ? current.filter((item) => item !== label)
          : [...current, label]
      return next
    })
  }

  const submit = () => {
    // 自由输入并入该题的标签数组；空串由 buildQuestionAnswers 过滤掉
    const merged = request.questions.map((_question, index) => {
      const typed = (custom[index] ?? '').trim()
      const picked = selected[index] ?? []
      return typed === '' ? picked : [...picked, typed]
    })
    onReply(buildQuestionAnswers(request.questions, merged))
  }

  return (
    <div className={styles.card}>
      <div className={styles.cardHead}>
        <span className={styles.cardTitle}>{t('agentQuestion')}</span>
        {left === null ? null : (
          <span className={styles.cardTimer}>
            {left === '0:00' ? t('agentQuestionExpired') : t('agentQuestionExpires', { time: left })}
          </span>
        )}
      </div>
      {request.questions.map((question, index) => (
        <QuestionBlock
          key={`${request.id}-${index}`}
          question={question}
          selected={selected[index] ?? []}
          custom={custom[index] ?? ''}
          onToggle={(label) => toggle(index, label, question.multiple === true)}
          onCustom={(value) =>
            setCustom((previous) => previous.map((item, at) => (at === index ? value : item)))
          }
        />
      ))}
      <div className={styles.cardActions}>
        <Button variant="outlined" size="s" onClick={onReject}>
          {t('agentQuestionDismiss')}
        </Button>
        <Button size="s" onClick={submit}>
          {t('agentQuestionSubmit')}
        </Button>
      </div>
    </div>
  )
}

export const PermissionCard = ({
  request,
  onReply,
}: {
  request: PermissionRequest
  onReply: (reply: 'once' | 'session' | 'always' | 'reject') => void
}) => {
  const t = useTranslate()
  return (
    <div className={styles.card}>
      <div className={styles.cardHead}>
        <span className={styles.cardTitle}>{t('agentPermission')}</span>
        <span className={styles.cardTimer}>{request.permission}</span>
      </div>
      {request.patterns.length === 0 ? null : (
        <pre className={styles.toolPre}>{request.patterns.join('\n')}</pre>
      )}
      <div className={styles.cardActions}>
        <Button variant="outlined" size="s" onClick={() => onReply('reject')}>
          {t('agentPermissionReject')}
        </Button>
        <Button variant="outlined" size="s" onClick={() => onReply('session')}>
          {t('agentPermissionAllowSession')}
        </Button>
        <Button variant="outlined" size="s" onClick={() => onReply('always')}>
          {t('agentPermissionAlways')}
        </Button>
        <Button size="s" onClick={() => onReply('once')}>
          {t('agentPermissionAllowOnce')}
        </Button>
      </div>
    </div>
  )
}
