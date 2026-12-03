/**
 * 单条 part 的渲染：文字、思考、工具卡片、步骤脚注。
 *
 * 工具卡片是"看它做实验"的主体，不是附件：默认折叠，展开后给出 input 与 output
 * 原文。这里刻意不做美化（不转 Markdown、不截断字段），因为用户要看的是 agent
 * 实际拿到了什么、回了什么。
 */
import { useEffect, useRef, useState } from 'react'

import { useTranslate } from '../../i18n/index.js'
import { useTheme, type Theme } from '../../app/theme.js'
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


/** render 工具在 CLI 侧产出的是宿主渲染的可视化卡片；本视图用沙箱画布承接。 */
const RENDER_TOOL = 'render'

const VISUAL_VARS_LIGHT = [
  '--render-text-base:#1f2329',
  '--render-text-strong:#0f1114',
  '--render-text-weak:#6b7280',
  '--render-text-interactive-base:#2563eb',
  '--render-background-base:#ffffff',
  '--render-surface-base:#f7f8fa',
  '--render-inset-base:#f1f3f6',
  '--render-border-base:#d8dce3',
  '--render-border-weak-base:#ebeef2',
  '--render-chart-series-1:#3b82f6',
  '--render-chart-series-2:#10b981',
  '--render-chart-series-3:#f59e0b',
  '--render-chart-series-4:#8b5cf6',
  '--render-chart-series-5:#ec4899',
  '--render-chart-series-6:#06b6d4',
  '--render-motion-duration-fast:120ms',
].join(';')

const VISUAL_VARS_DARK = [
  '--render-text-base:#e5e7eb',
  '--render-text-strong:#f9fafb',
  '--render-text-weak:#9ca3af',
  '--render-text-interactive-base:#60a5fa',
  '--render-background-base:#0f1115',
  '--render-surface-base:#161a20',
  '--render-inset-base:#1d222a',
  '--render-border-base:#2c333d',
  '--render-border-weak-base:#232932',
  '--render-chart-series-1:#60a5fa',
  '--render-chart-series-2:#34d399',
  '--render-chart-series-3:#fbbf24',
  '--render-chart-series-4:#a78bfa',
  '--render-chart-series-5:#f472b6',
  '--render-chart-series-6:#22d3ee',
  '--render-motion-duration-fast:120ms',
].join(';')

/** 取出可视化卡片的正文与标题；不是 render 或没给 html 时返回空串。 */
const visualInput = (part: AgentToolPart): { html: string; title: string } => {
  const raw = 'input' in part.state ? part.state.input : undefined
  const record = (typeof raw === 'object' && raw !== null ? raw : {}) as {
    html?: unknown
    artifactTitle?: unknown
  }
  return {
    html: typeof record.html === 'string' ? record.html : '',
    title: typeof record.artifactTitle === 'string' ? record.artifactTitle : '',
  }
}

/**
 * 宿主 API 垫片。
 *
 * 可视化片段是写给 Synergy 宿主渲染器的：脚本开头 `await window.synergy.render.ready`，
 * 之后还要 `getHostContext()`（无障碍偏好）与 `setState()`（回写模型状态）。搬进本视图的
 * 沙箱画布后没有这套宿主，脚本在第一行就抛 TypeError，被它自己的 catch 吞掉——图能画出来，
 * 但按钮的监听一个都没绑上，点起来毫无反应。
 *
 * 这里给最小等价实现：ready 立即完成、上下文只报 reducedMotion、setState 不落到任何地方
 * （画布是只看不改的展示层，不回写宿主状态）。
 */
const HOST_SHIM = `<script>
window.synergy = window.synergy || {};
window.synergy.render = window.synergy.render || {
  ready: Promise.resolve(),
  getHostContext: function () {
    var q = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    return { reducedMotion: !!(q && q.matches) };
  },
  setState: function () { return Promise.resolve(); }
};
<\/script>`

/**
 * 把可视化 HTML 包成一份自足文档：补上宿主平时注入的 --render-* 变量与宿主 API 垫片，
 * 并把内容高度报回面板（画布不能自己长高，得靠这条消息）。
 */
const visualDoc = (html: string, theme: Theme): string => `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>
:root{${theme === 'dark' ? VISUAL_VARS_DARK : VISUAL_VARS_LIGHT}}
html,body{margin:0;padding:0;background:var(--render-background-base);color:var(--render-text-base);
font-family:system-ui,-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;font-size:14px;}
body{padding:12px;}
</style>
${HOST_SHIM}</head><body>${html}
<script>
(function(){
  function report(){
    try{
      var h=Math.ceil(Math.max(document.documentElement.scrollHeight,document.body.scrollHeight));
      parent.postMessage({type:'agent-visual-height',height:h},'*');
    }catch(e){}
  }
  window.addEventListener('load',report);
  if(window.ResizeObserver){new ResizeObserver(report).observe(document.documentElement);}
  setTimeout(report,150);setTimeout(report,700);
})();
<\/script>
</body></html>`

/**
 * 可视化卡片：标题条 + 沙箱画布。
 *
 * 画布用 sandbox="allow-scripts" 且刻意不给 allow-same-origin：图表里的脚本要能跑
 * 才有交互，但它不该碰得到应用的 DOM、存储与登录态。
 */
export const PartVisual = ({ part }: { part: AgentToolPart }) => {
  const t = useTranslate()
  const theme = useTheme()
  const frameRef = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState(420)
  const [raw, setRaw] = useState(false)
  const { html, title } = visualInput(part)

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frameRef.current?.contentWindow) return
      const data = event.data as { type?: unknown; height?: unknown } | null
      if (!data || data.type !== 'agent-visual-height') return
      if (typeof data.height === 'number' && Number.isFinite(data.height)) {
        setHeight(Math.min(Math.max(Math.ceil(data.height), 160), 6000))
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])

  if (html.trim() === '') return null
  const heading = title || part.workBrief || t('agentVisualTitle')

  return (
    <div className={styles.visual}>
      <div className={styles.visualHead}>
        <span className={styles.visualTitle}>{heading}</span>
        <button type="button" className={styles.visualToggle} onClick={() => setRaw(!raw)}>
          {raw ? t('agentVisualShowChart') : t('agentVisualShowRaw')}
        </button>
      </div>
      {raw ? (
        <pre className={styles.toolPre}>{show('input' in part.state ? part.state.input : '')}</pre>
      ) : (
        <iframe
          ref={frameRef}
          className={styles.visualFrame}
          title={heading}
          sandbox="allow-scripts"
          srcDoc={visualDoc(html, theme)}
          style={{ height: `${height}px` }}
        />
      )}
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

  // render 产出的是可视化卡片：直接画出来，别让人对着 JSON 想象图长什么样
  if (part.tool === RENDER_TOOL && visualInput(part).html.trim() !== '') {
    return <PartVisual part={part} />
  }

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
