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
import { useSettings } from '../../services/settings.js'
import { showToast } from '../../components/base/toastState.js'
import { installRenderControls } from '../visual/controls.js'
import { renderControlsLabels } from '../visual/labels.js'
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

/**
 * 可视化主题令牌。
 *
 * 宿主 applyTheme 的写入口径是 `--render-<key>`，所以这里只存不带前缀的 key，
 * CSS 与 HostContext.theme 都由同一份数据生成，避免两处各写一遍走偏。
 */
const VISUAL_TOKENS: Record<Theme, Record<string, string>> = {
  light: {
    'text-base': '#1f2329',
    'text-strong': '#0f1114',
    'text-weak': '#6b7280',
    'text-interactive-base': '#2563eb',
    'background-base': '#ffffff',
    'surface-base': '#f7f8fa',
    'inset-base': '#f1f3f6',
    'border-base': '#d8dce3',
    'border-weak-base': '#ebeef2',
    'chart-series-1': '#3b82f6',
    'chart-series-2': '#10b981',
    'chart-series-3': '#f59e0b',
    'chart-series-4': '#8b5cf6',
    'chart-series-5': '#ec4899',
    'chart-series-6': '#06b6d4',
    'surface-interactive-base': '#e6efff',
    'surface-raised-base': '#ffffff',
    'surface-focus': '#cfe0ff',
    'motion-duration-fast': '120ms',
  },
  dark: {
    'text-base': '#e5e7eb',
    'text-strong': '#f9fafb',
    'text-weak': '#9ca3af',
    'text-interactive-base': '#60a5fa',
    'background-base': '#0f1115',
    'surface-base': '#161a20',
    'inset-base': '#1d222a',
    'border-base': '#2c333d',
    'border-weak-base': '#232932',
    'chart-series-1': '#60a5fa',
    'chart-series-2': '#34d399',
    'chart-series-3': '#fbbf24',
    'chart-series-4': '#a78bfa',
    'chart-series-5': '#f472b6',
    'chart-series-6': '#22d3ee',
    'surface-interactive-base': '#1e2a3d',
    'surface-raised-base': '#1b2028',
    'surface-focus': '#26344a',
    'motion-duration-fast': '120ms',
  },
}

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
 * 宿主运行时垫片：按 Synergy `render/protocol.ts` 的 RenderRuntime 契约补齐。
 *
 * 可视化片段是写给 Synergy 宿主渲染器的，脚本通常第一行就 `await window.synergy.render.ready`。
 * 搬进本视图的沙箱画布后没有这套宿主，脚本一开头就抛 TypeError、被它自己的 catch 吞掉——
 * 图能画出来，但事件监听一个都没绑上，按钮点着没反应（真机反馈 2026-12-02）。
 *
 * 契约是 `EventTarget & { ready, getState, setState, getHostContext, requestFollowUp,
 * controls, variants, annotate, calendar, icon }`，HostContext 含
 * `theme/colorScheme/locale/width/reducedMotion/viewMode/active` 七个字段。这里逐项实现，
 * 其中 controls/variants/calendar 是宿主自绘的面板（需要移植 controls.ts 才有 UI），
 * 本视图给空实现：图照常显示可交互，只是不出现那几块宿主面板，不会抛错。
 */
const hostShim = (context: Record<string, unknown>, labels: Record<string, string>): string => {
  // installRenderControls 的源码要序列化进画布，它自身带反引号与 ${}，
  // 只能走 replace 的函数式插入，不能直接写进模板字面量。
  const template = `<script>
(function () {
  if (window.synergy && window.synergy.render) return;
  var CONTEXT = ${JSON.stringify(context)};
  var LABELS = %LABELS%;
  var view = { controls: {} };
  var state = { modelContent: {}, uiContent: undefined };
  var api = new EventTarget();
  function contextNow() {
    var next = JSON.parse(JSON.stringify(CONTEXT));
    next.width = window.innerWidth;
    var q = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    next.reducedMotion = !!(q && q.matches);
    return next;
  }
  api.ready = Promise.resolve();
  api.getState = function () { return JSON.parse(JSON.stringify(state)); };
  api.setState = function (next) {
    var json = JSON.stringify(next || {});
    if (new TextEncoder().encode(json).byteLength > 16 * 1024) {
      return Promise.reject(new Error('Visual state exceeds 16 KiB.'));
    }
    state = JSON.parse(json);
    api.dispatchEvent(new Event('statechange'));
    return Promise.resolve();
  };
  api.getHostContext = function () { return contextNow(); };
  api.requestFollowUp = function (text) {
    // 本视图不能替用户把话发出去：只上报，由面板如实提示不支持
    try { parent.postMessage({ type: 'followup', text: String(text || '').slice(0, 8000) }, '*'); } catch (error) {}
    return Promise.resolve();
  };
  api.annotate = function (element, options) {
    if (!element) return;
    try {
      element.setAttribute('data-render-annotation', String((options && options.id) || '').slice(0, 120));
    } catch (error) {}
  };
  // 控件面板 / 变体切换 / 日历 / 内置图标：移植自 Synergy render/controls.ts
  (%INSTALL_CONTROLS%)(api, {
    labels: LABELS,
    getView: function () { return view; },
    saveView: function () {},
    report: function (error) { try { console.error('[visual]', error); } catch (e) {} },
    version: 'vibe-study',
    offline: false
  });
  var root = document.documentElement;
  var start = contextNow();
  root.lang = start.locale;
  root.style.colorScheme = start.colorScheme;
  for (var key in start.theme) root.style.setProperty('--render-' + key, start.theme[key]);
  root.dataset.renderActive = 'true';
  root.dataset.renderReducedMotion = String(start.reducedMotion);
  root.dataset.renderVersion = 'vibe-study';
  Object.defineProperty(window, 'synergy', { value: Object.freeze({ render: api }), configurable: false });
})();
<\/script>`
  return template
    .replace('%LABELS%', () => JSON.stringify(labels))
    .replace('%INSTALL_CONTROLS%', () => installRenderControls.toString())
}

/**
 * 把可视化 HTML 包成一份自足文档：补主题令牌与宿主运行时垫片，
 * 并按协议用 `{type:'resize'}` 把内容高度报回面板（画布不能自己长高）。
 */
const visualDoc = (html: string, theme: Theme, locale: string): string => {
  const tokens = VISUAL_TOKENS[theme]
  const vars = Object.entries(tokens)
    .map(([key, value]) => `--render-${key}:${value}`)
    .join(';')
  const context = {
    theme: tokens,
    colorScheme: theme,
    locale,
    width: 0,
    reducedMotion: false,
    viewMode: 'inline',
    active: true,
  }
  const labels = renderControlsLabels(locale)
  return `<!doctype html>
<html lang="${locale}"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>
:root{${vars}}
html,body{margin:0;padding:0;background:var(--render-background-base);color:var(--render-text-base);
font-family:system-ui,-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;font-size:14px;}
body{padding:12px;}

input, select, button, textarea { font: inherit; color: inherit; accent-color: var(--render-text-interactive-base); }
button, select { border: 1px solid var(--render-border-base); border-radius: 6px; padding: 6px 10px; background: var(--render-surface-base); }
button { cursor: pointer; }
button:disabled { opacity: .55; cursor: default; }
[hidden] { display: none !important; }
[data-render-controls] { margin-top: 16px; padding: 12px 16px; border-top: 1px solid var(--render-border-weak-base); }
[data-render-controls] fieldset { margin: 0 0 12px; padding: 0; border: 0; min-width: 0; }
[data-render-controls] legend { margin-bottom: 8px; font-weight: 600; }
[data-render-control] { display: grid; grid-template-columns: minmax(90px, 1fr) minmax(80px, 2fr) auto; align-items: center; gap: 12px; margin: 8px 0; }
[data-render-control] input, [data-render-control] select { min-width: 0; max-width: 100%; }
[data-render-control] output { min-width: 3ch; font-variant-numeric: tabular-nums; }
[data-render-actions], [data-render-variants] { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
[data-render-variants] { margin: 0 0 16px; }
[data-render-variants] [aria-pressed=true] { background: var(--render-surface-interactive-base); }
[data-render-calendar-grid] { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 4px; margin-top: 12px; }
[data-render-calendar-grid] > div { min-height: 60px; min-width: 0; padding: 4px; border: 1px solid var(--render-border-weak-base); }
[data-render-calendar-grid] button { display: block; width: 100%; padding: 4px; overflow-wrap: anywhere; text-align: left; font-size: 12px; }
</style>
${hostShim(context, labels)}</head><body>${html}
<script>
(function(){
  function report(){
    try{
      var h=Math.ceil(Math.max(document.documentElement.scrollHeight,document.body.scrollHeight));
      parent.postMessage({type:'resize',height:h},'*');
    }catch(e){}
  }
  window.addEventListener('load',report);
  if(window.ResizeObserver){new ResizeObserver(report).observe(document.documentElement);}
  setTimeout(report,150);setTimeout(report,700);
})();
<\/script>
</body></html>`
}

/**
 * 可视化卡片：标题条 + 沙箱画布。
 *
 * 画布用 sandbox="allow-scripts" 且刻意不给 allow-same-origin：图表里的脚本要能跑
 * 才有交互，但它不该碰得到应用的 DOM、存储与登录态。
 */
export const PartVisual = ({ part }: { part: AgentToolPart }) => {
  const t = useTranslate()
  const theme = useTheme()
  const locale = useSettings((state) => state.locale)
  const frameRef = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState(420)
  const [raw, setRaw] = useState(false)
  const { html, title } = visualInput(part)

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frameRef.current?.contentWindow) return
      const data = event.data as { type?: unknown; height?: unknown } | null
      if (!data) return
      // 协议里帧→宿主的消息类型是 resize（见 render/protocol.ts）
      if (data.type === 'resize') {
        if (typeof data.height === 'number' && Number.isFinite(data.height)) {
          setHeight(Math.min(Math.max(Math.ceil(data.height), 160), 6000))
        }
        return
      }
      // 控件面板的「提交改动」要真的发消息给 agent；本视图没有这条链路，如实提示
      if (data.type === 'followup') showToast({ key: 'agentVisualFollowUpUnsupported' })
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
          srcDoc={visualDoc(html, theme, locale)}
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
