/**
 * 单条 part 的渲染：文字、思考、工具卡片、步骤脚注。
 *
 * 工具卡片是"看它做实验"的主体，不是附件：默认折叠，展开后给出 input 与 output
 * 原文。这里刻意不做美化（不转 Markdown、不截断字段），因为用户要看的是 agent
 * 实际拿到了什么、回了什么。
 */
import { useState } from 'react'

import { useTranslate } from '../../i18n/index.js'
import { Markdown } from '../../components/markdown/Markdown.js'
import { describeReasoningView, describeToolState } from '../parts.js'
import { describeAttachment } from '../attachments.js'
import { openPreview } from '../../components/preview/previewState.js'
import { openPreviewFromUrl } from '../../components/preview/fromFile.js'
import type {
  AgentAttachmentPart,
  AgentPart,
  AgentReasoningPart,
  AgentStepFinishPart,
  AgentTextPart,
  AgentToolPart,
} from '../types.js'
import styles from './Agent.module.css'

// CSS Module 的类型是 Record<string, string>，根 tsconfig 开了 noUncheckedIndexedAccess，
// 取出的每个值都可能是 undefined——这里如实标注，取用处已用 ?? 兜底
const TONE_CLASS: Record<string, string | undefined> = {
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

/**
 * 正文：与聊天视图共用同一个 Markdown 渲染器。
 *
 * 原先用 <p> + white-space: pre-wrap，结果 **加粗**、列表、代码块全变成字面
 * 符号——agent 的回答本来大量是格式化文本，不渲染等于不可读。
 */
export const PartText = ({ part }: { part: AgentTextPart }) => {
  if (part.text.trim() === '') return null
  return (
    <Markdown
      className="ds-assistant-message-main-content"
      content={part.text}
      loading={false}
      cacheKey={part.id}
      disableLink={false}
    />
  )
}

/**
 * 思考过程：默认收成一行淡字（参考 Synergy 的 compact-reasoning），
 * 点开才展开全文。它不该和回答一样醒目——那是过程，不是结论。
 */
export const PartReasoning = ({ part }: { part: AgentReasoningPart }) => {
  const t = useTranslate()
  /**
   * 一律默认收起（用户 2026-12-01）。
   *
   * 前一版是"进行中自动展开"，为的是让用户看见在动：上游逐字推 reasoning、
   * 屏幕上却一个字没长会像卡住。但展开的正文把回答挤到很下面，思考本身又往往
   * 比结论还长。改由标签上的实时字数承担进度——那几个数字在长就说明在流，
   * 不需要把整段过程摊开占版面。
   *
   * 字数在客户端本地数，不依赖上游是否回来 token 用量。
   *
   * override 记用户自己的开合选择：点过一次之后就按用户的来，不被流式更新抢走。
   */
  const [override, setOverride] = useState<boolean | null>(null)
  const view = describeReasoningView(part)
  if (view.empty) return null
  const open = override ?? false

  // 收起后正文看不见了，进行中的信号只剩这颗点与字数：点跳动表示还在流，
  // 字数在涨表示内容在长。想完换成静态点，字数定住。
  const label = view.settled
    ? open
      ? t('agentReasoningHide')
      : t('agentReasoningShow')
    : t('agentReasoningThinking')

  return (
    <div className={styles.reasoningBlock}>
      <button
        type="button"
        className={styles.reasoningTrigger}
        aria-expanded={open}
        aria-label={`${label}${t('agentReasoningChars', { count: view.chars })}`}
        onClick={() => setOverride(!open)}
      >
        <span
          className={view.settled ? styles.reasoningDot : styles.reasoningDotPulse}
          aria-hidden
        />
        <span>{label}</span>
        <span className={styles.reasoningChars}>
          {t('agentReasoningChars', { count: view.chars })}
        </span>
      </button>
      {open ? <div className={styles.reasoningBody}>{part.text}</div> : null}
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

/**
 * 消息里的附件。
 *
 * 图片直接显示，其余给一行文件链接。`asset://` 地址浏览器认不得，
 * 必须经转发层读字节（describeAttachment 里换成了 /api/agent/assets/{id}）。
 */
export const PartAttachment = ({ part }: { part: AgentAttachmentPart }) => {
  const view = describeAttachment(part)
  if (view.src === '') return null
  if (view.kind === 'image') {
    return (
      <div className={styles.partAttachment}>
        {/* 缩略图点开看大图：消息里的图 320px 封顶，截屏发出去自己都看不清。
            预览走全局那一层，与聊天视图、正文图片共用同一个行为。 */}
        <button
          type="button"
          className={styles.partAttachmentButton}
          onClick={() => openPreview({ kind: 'image', src: view.src, alt: view.filename })}
        >
          <img className={styles.partAttachmentImage} src={view.src} alt={view.filename} />
        </button>
      </div>
    )
  }
  // 非图片附件（pdf、zip、md……）也能点开看：能在应用内看的直接摊开，
  // 看不了的如实说明并保留下载。原先只有一行下载链接，等于"点了就走"。
  return (
    <div className={styles.partAttachment}>
      <button
        type="button"
        className={styles.partAttachmentFile}
        onClick={() => void openPreviewFromUrl(view.src, view.filename, part.mime ?? '')}
      >
        {view.filename}
      </button>
    </div>
  )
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
    case 'attachment':
      return <PartAttachment key={part.id} part={part as AgentAttachmentPart} />
    default:
      return null
  }
}
