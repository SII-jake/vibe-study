/**
 * 实验区的输入框。
 *
 * 发送不禁用：会话忙时上游会自己排队（返回 status: "queued"），客户端只要把
 * "已排队"标出来，不需要另外造锁——那样反而会出现"我看它空着但发不出去"。
 */
import { useRef, useState } from 'react'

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
import { ImagePreview } from './ImagePreview.js'
import { resolveAgentChoice } from '../parts.js'
import { assetUrlToSrc } from '../attachments.js'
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
  /** 正在放大的那张草稿图；null 表示没有预览 */
  const [preview, setPreview] = useState<{ src: string; alt: string } | null>(null)

  // 草稿按会话取：切到别的会话时这里自然换成那一份，不会把文字带过去
  const draftKey = draftKeyOf({ sessionID, draft, scopeID: useAgentStore.getState().scopeID })
  const text = draftKey === '' ? '' : drafts[draftKey]?.text ?? ''
  const attachments = draftKey === '' ? [] : drafts[draftKey]?.attachments ?? []

  // 草稿态（点了新建但还没发消息）必须能输入，否则永远发不出第一条
  const disabled = sessionID === '' && !draft

  // 只有附件、没有文字也是一条合法消息
  const canSend = text.trim() !== '' || attachments.length > 0
  // 新对话还没选项目：发不出去（建会话必须知道归属项目），先让用户在上方选
  const ready = sessionID !== '' || scopeID !== ''

  const submit = async () => {
    if (disabled || !ready || !canSend || pending) return
    setPending(true)
    await send(text, attachments)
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
                    onClick={() => setPreview({ src: assetUrlToSrc(item.asset.url), alt: item.filename })}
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
        <div className={styles.composerMain}>
          <textarea
          className={styles.composerInput}
        rows={1}
        placeholder={t('agentPlaceholderChat')}
        value={text}
        disabled={disabled}
        onChange={(event) => setDraftText(event.target.value)}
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
            accept="image/*"
            onChange={(event) => {
              const files = Array.from(event.target.files ?? [])
              event.target.value = ''
              if (files.length > 0) void uploadFiles(files)
            }}
          />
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
      {preview ? (
        <ImagePreview src={preview.src} alt={preview.alt} onClose={() => setPreview(null)} />
      ) : null}
    </div>
  )
}
