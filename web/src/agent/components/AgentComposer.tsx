/**
 * 实验区的输入框。
 *
 * 发送不禁用：会话忙时上游会自己排队（返回 status: "queued"），客户端只要把
 * "已排队"标出来，不需要另外造锁——那样反而会出现"我看它空着但发不出去"。
 */
import { useEffect, useRef, useState } from 'react'

import { useTranslate } from '../../i18n/index.js'
import { Button } from '../../components/base/Button.js'
import { IconButton } from '../../components/base/IconButton.js'
import {
  IconPaperclipOutline16,
  IconSendOutline16,
  IconStopFill16,
} from '../../components/base/icons.js'
import { draftKeyOf, useAgentStore } from '../store.js'
import { Picker } from './Picker.js'
import { openPreview } from '../../components/preview/previewState.js'
import { resolveAgentChoice } from '../parts.js'
import { filterSlashCommands, parseSlashCommand, slashQuery } from '../slash.js'
import { filterMentions, mentionQuery, replaceMention, type MentionSession } from '../mention.js'
import { composeOutgoing, quoteAnchor } from '../quote.js'
import { searchSessions } from '../api.js'
import { assetUrlToSrc } from '../attachments.js'
import { ACCEPT, validateFiles } from '../../services/attachmentRules.js'
import { showToast } from '../../components/base/toastState.js'
import styles from './Agent.module.css'

export const AgentComposer = () => {
  const t = useTranslate()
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
  const drafts = useAgentStore((state) => state.drafts)
  const setDraftText = useAgentStore((state) => state.setDraftText)
  const attachmentsUploading = useAgentStore((state) => state.attachmentsUploading)
  const uploadFiles = useAgentStore((state) => state.uploadFiles)
  const removeAttachment = useAgentStore((state) => state.removeAttachment)
  // 新对话还没归属项目时在这里选；选完就是"哪个项目的草稿"
  const projects = useAgentStore((state) => state.projects)
  const scopeID = useAgentStore((state) => state.scopeID)
  const newSession = useAgentStore((state) => state.newSession)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const commands = useAgentStore((state) => state.commands)
  const runCommand = useAgentStore((state) => state.runCommand)
  const removeQuote = useAgentStore((state) => state.removeQuote)
  const setQuoteFull = useAgentStore((state) => state.setQuoteFull)
  const [active, setActive] = useState(0)
  // 记住按下 Esc 时的前缀：文本再变（前缀不同）就重新弹出来。
  // 初值必须是 null——空串是「刚敲下斜杠」的合法前缀，兼作哨兵会把菜单直接判成已关闭
  const [dismissed, setDismissed] = useState<string | null>(null)

  // @ 会话引用：默认最近 5 条，继续打字则本地过滤 + 跨项目远程搜索
  const recent = useAgentStore((state) => state.recent)
  const [mention, setMention] = useState<{ query: string; caret: number } | null>(null)
  const [mentionActive, setMentionActive] = useState(0)
  const [mentionDismissed, setMentionDismissed] = useState<string | null>(null)
  const [mentionRemote, setMentionRemote] = useState<MentionSession[]>([])

  // 草稿按会话取：切到别的会话时这里自然换成那一份，不会把文字带过去
  const draftKey = draftKeyOf({ sessionID, draft, scopeID: useAgentStore.getState().scopeID })
  const text = draftKey === '' ? '' : drafts[draftKey]?.text ?? ''
  const attachments = draftKey === '' ? [] : drafts[draftKey]?.attachments ?? []
  const quotes = draftKey === '' ? [] : drafts[draftKey]?.quotes ?? []
  const quoteFull = draftKey === '' ? false : drafts[draftKey]?.quoteFull ?? false

  const query = slashQuery(text)
  // 命令都作用于会话本身：草稿态还没有会话，菜单不弹，避免点了必然失败
  const matches = query === null || sessionID === '' ? [] : filterSlashCommands(commands, query)
  const menuOpen = query !== null && sessionID !== '' && query !== dismissed && matches.length > 0
  const activeIndex = Math.min(active, Math.max(matches.length - 1, 0))
  const commandNames = new Set(commands.map((item) => item.name))

  const accept = (index: number) => {
    const item = matches[index]
    if (!item) return
    // 只补到「命令名 + 空格」：要带参数的命令还得由用户接着打
    setDraftText(`/${item.name} `)
    setActive(0)
    inputRef.current?.focus()
  }

  /** 最近会话 + 远程搜索结果 → 统一候选。项目名用来区分同名会话。 */
  const mentionItems = ((): MentionSession[] => {
    if (mention === null) return []
    const nameOf = (scopeID: string | undefined) =>
      projects.find((project) => project.id === scopeID)?.name ?? ''
    const fromRecent: MentionSession[] = recent.map((item) => ({
      id: item.id,
      title: item.title ?? '',
      scopeName: nameOf(item.scope?.id),
    }))
    if (mention.query.trim() === '') return fromRecent.slice(0, 5)
    const merged = filterMentions(fromRecent, mention.query)
    for (const item of mentionRemote) {
      if (!merged.some((existing) => existing.id === item.id)) merged.push(item)
    }
    return merged.slice(0, 8)
  })()

  // @ 引用只往正文里插一段文字，不依赖已有会话——草稿态（新对话）照样弹。
  // 别再借斜杠命令那道「草稿态没有会话」的门：手机端新建对话就是草稿态，
  // 借用之后打 @ 毫无反应（用户 2026-12-20）。
  const mentionOpen =
    mention !== null &&
    mention.query !== mentionDismissed &&
    mentionItems.length > 0
  const mentionIndex = Math.min(mentionActive, Math.max(mentionItems.length - 1, 0))

  // 敲字时跨项目搜：本地候选命中不足才查远端，避免每敲一下都打一次接口
  const mentionNeedle = mention?.query.trim() ?? ''
  useEffect(() => {
    if (mentionNeedle === '') {
      setMentionRemote([])
      return
    }
    let cancelled = false
    const timer = setTimeout(() => {
      void searchSessions(mentionNeedle, 8)
        .then((rows) => {
          if (cancelled) return
          setMentionRemote(
            rows.map((item) => ({
              id: item.id,
              title: item.title ?? '',
              scopeName: projects.find((project) => project.id === item.scope?.id)?.name ?? '',
            })),
          )
        })
        .catch(() => {
          // 搜索失败就只用本地候选，不打断输入
        })
    }, 250)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [mentionNeedle, projects])

  const acceptMention = (index: number) => {
    const item = mentionItems[index]
    if (!item || mention === null) return
    const next = replaceMention(text, mention.caret, item)
    setDraftText(next.text)
    setMention(null)
    setMentionRemote([])
    setMentionActive(0)
    requestAnimationFrame(() => {
      inputRef.current?.focus()
      inputRef.current?.setSelectionRange(next.caret, next.caret)
    })
  }

  // 草稿态（点了新建但还没发消息）必须能输入，否则永远发不出第一条
  const disabled = sessionID === '' && !draft

  // 只有附件、没有文字也是一条合法消息
  const canSend = text.trim() !== '' || attachments.length > 0 || quotes.length > 0
  // 新对话还没选项目：发不出去（建会话必须知道归属项目），先让用户在上方选
  const ready = sessionID !== '' || scopeID !== ''

  const submit = async () => {
    if (disabled || !ready || !canSend || pending) return
    const parsed = sessionID === '' ? null : parseSlashCommand(text, commandNames)
    setPending(true)
    if (parsed) {
      // 已经注册的命令走命令接口（上游 204 异步执行），不当普通消息发
      await runCommand(parsed.name, parsed.args)
    } else {
      // 不认识的斜杠文本照常发出去：至少能拿到一句回复，比静默失败好
      await send(composeOutgoing(text, quotes, quoteFull), attachments)
    }
    setPending(false)
  }

  return (
    <div className={styles.composerWrap}>
      {/* 还没有真实会话（新对话 / 刚点新建）时在这里给一个项目下拉（用户 2026-11-30）。
          既有会话的项目已定，中途换项目没有语义，所以那时不显示。 */}
      {sessionID === '' ? (
        <div className={styles.composerProjectRow}>
          <span className={styles.composerProjectLabel}>{t('agentProject')}</span>
          <Picker
            label={t('agentProjectPick')}
            items={projects.map((project) => ({
              value: project.id,
              label: project.name || project.id,
            }))}
            current={scopeID}
            onPick={(value) => void newSession(value)}
            emptyText={t('agentNoProjects')}
          />
        </div>
      ) : null}
      <div className={styles.composer}>
        {attachments.length > 0 || attachmentsUploading ? (
          <div className={styles.draftAttachments}>
            {attachments.map((item, index) => (
              <div className={styles.draftAttachment} key={`${item.asset.id}-${index}`}>
                {item.asset.mime.startsWith('image/') ? (
                  // 缩略图只有 56×56，截屏内容根本看不清；点开看大图（用户 2026-11-30）
                  <button
                    type="button"
                    className={styles.draftThumbButton}
                    onClick={() =>
                      openPreview({
                        kind: 'image',
                        src: assetUrlToSrc(item.asset.url),
                        alt: item.filename,
                      })
                    }
                  >
                    <img
                      className={styles.draftThumb}
                      src={assetUrlToSrc(item.asset.url)}
                      alt={item.filename}
                    />
                  </button>
                ) : (
                  <span className={styles.draftFileIcon}>{item.filename.split('.').pop() ?? ''}</span>
                )}
                <button
                  type="button"
                  className={styles.draftRemove}
                  aria-label={t('agentAttachmentRemove')}
                  onClick={() => removeAttachment(index)}
                >
                  ×
                </button>
              </div>
            ))}
            {attachmentsUploading ? (
              <div className={styles.draftAttachmentLoading}>{t('agentAttachmentUploading')}</div>
            ) : null}
          </div>
        ) : null}
        {menuOpen ? (
          <div className={styles.commandMenu} role="listbox" aria-label={t('agentCommands')}>
            {matches.map((item, index) => (
              <button
                key={item.name}
                type="button"
                role="option"
                aria-selected={index === activeIndex}
                className={styles.commandItem}
                data-active={index === activeIndex ? 'true' : 'false'}
                // 用 mousedown：blur 先于 click，等到 click 时选区已经没了，
                // 点在菜单上会被当成"点走焦点"而丢掉刚打的斜杠
                onMouseDown={(event) => {
                  event.preventDefault()
                  accept(index)
                }}
              >
                <span className={styles.commandName}>/{item.name}</span>
                {item.description !== '' ? (
                  <span className={styles.commandDesc}>{item.description}</span>
                ) : null}
              </button>
            ))}
          </div>
        ) : null}
        {mentionOpen ? (
          <div className={styles.commandMenu} role="listbox" aria-label={t('agentMentionSessions')}>
            {mentionItems.map((item, index) => (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={index === mentionIndex}
                className={styles.commandItem}
                data-active={index === mentionIndex ? 'true' : 'false'}
                onMouseDown={(event) => {
                  // 同命令菜单：blur 先于 click，用 mousedown 才接得住选区
                  event.preventDefault()
                  acceptMention(index)
                }}
              >
                <span className={styles.commandName}>@{item.title || item.id}</span>
                {item.scopeName !== '' ? (
                  <span className={styles.commandDesc}>{item.scopeName}</span>
                ) : null}
              </button>
            ))}
          </div>
        ) : null}
        {quotes.length > 0 ? (
          <div className={styles.quoteBar}>
            {quotes.map((quote) => (
              <div key={quote.messageID} className={styles.quoteChip}>
                <span className={styles.quoteRole}>
                  {quote.role === 'user' ? t('agentQuoteYou') : t('agentQuoteAssistant')}
                </span>
                <span className={styles.quoteText}>{quoteAnchor(quote.text, quoteFull)}</span>
                <button
                  type="button"
                  className={styles.quoteRemove}
                  aria-label={t('agentQuoteRemove')}
                  onClick={() => removeQuote(quote.messageID)}
                >
                  ×
                </button>
              </div>
            ))}
            <button
              type="button"
              className={styles.quoteToggle}
              aria-pressed={quoteFull}
              onClick={() => setQuoteFull(!quoteFull)}
            >
              {quoteFull ? t('agentQuoteFullOn') : t('agentQuoteFull')}
            </button>
          </div>
        ) : null}
        <div className={styles.composerMain}>
          <textarea
            ref={inputRef}
            className={styles.composerInput}
            rows={1}
            placeholder={t('agentPlaceholderChat')}
            value={text}
            disabled={disabled}
            onChange={(event) => {
              const value = event.target.value
              setDraftText(value)
              const caret = event.target.selectionStart ?? value.length
              const needle = mentionQuery(value, caret)
              setMention(needle === null ? null : { query: needle, caret })
              if (needle !== null) setMentionActive(0)
            }}
            onKeyDown={(event) => {
              // @ 会话引用优先：它可以在句子中间触发，与行首的 / 命令不冲突
              if (mentionOpen) {
                if (event.key === 'ArrowDown') {
                  event.preventDefault()
                  setMentionActive((mentionIndex + 1) % mentionItems.length)
                  return
                }
                if (event.key === 'ArrowUp') {
                  event.preventDefault()
                  setMentionActive((mentionIndex - 1 + mentionItems.length) % mentionItems.length)
                  return
                }
                if (event.key === 'Escape') {
                  event.preventDefault()
                  setMentionDismissed(mention?.query ?? '')
                  return
                }
                if (
                  (event.key === 'Enter' || event.key === 'Tab') &&
                  !event.nativeEvent.isComposing
                ) {
                  event.preventDefault()
                  acceptMention(mentionIndex)
                  return
                }
              }
              if (menuOpen) {
                if (event.key === 'ArrowDown') {
                  event.preventDefault()
                  setActive((activeIndex + 1) % matches.length)
                  return
                }
                if (event.key === 'ArrowUp') {
                  event.preventDefault()
                  setActive((activeIndex - 1 + matches.length) % matches.length)
                  return
                }
                if (event.key === 'Escape') {
                  event.preventDefault()
                  setDismissed(query)
                  return
                }
                if (event.key === 'Tab' && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  accept(activeIndex)
                  return
                }
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  // 名字已经打全就当成"发送"，不必先选中再按第二次回车
                  const exact = query !== null && matches.some((item) => item.name === query.toLowerCase())
                  if (!exact) {
                    event.preventDefault()
                    accept(activeIndex)
                    return
                  }
                }
              }
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault()
                void submit()
              }
            }}
          />
        </div>
        {/* 与 Synergy 同构：选择器收在胶囊内部下沿，只影响"下一条消息怎么跑" */}
        <div className={styles.composerFoot}>
          <IconButton
            size="xs"
            icon={<IconPaperclipOutline16 />}
            tooltip={t('agentAttachmentAdd')}
            disabled={disabled || attachmentsUploading}
            onClick={() => fileInputRef.current?.click()}
          />
          <input
            ref={fileInputRef}
            type="file"
            multiple
            hidden
            accept={ACCEPT}
            onChange={(event) => {
              const files = Array.from(event.target.files ?? [])
              event.target.value = ''
              if (files.length === 0) return
              // 与聊天端同一套校验：扩展名白名单、单文件大小、数量
              const error = validateFiles(files, attachments.length)
              if (error) {
                showToast(error)
                return
              }
              void uploadFiles(files)
            }}
          />
          <Picker
            // 清单没拉到（或暂时为空）时也要把已选的名字显示出来：
            // 否则按钮退回「Agent」，看着像选择被重置了（用户 2026-12-14）
            label={agentsLoading ? t('agentPickerLoading') : shownAgent || t('agentPicker')}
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
          <Button
            variant="outlined"
            size="s"
            className={styles.composerAction}
            onClick={() => void stop()}
            aria-label={t('agentStop')}
          >
            <IconStopFill16 />
          </Button>
        ) : null}
        <Button
          size="s"
          className={styles.composerAction}
          disabled={disabled || !ready || !canSend || pending}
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
