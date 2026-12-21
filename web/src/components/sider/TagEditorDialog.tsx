import { useMemo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { buildTagTree, flattenTagPaths, normalizeManualTags } from '../../services/chat/tags.js'
import { setSessionTags, useChatStore } from '../../services/chat/store.js'
import type { SessionSummary } from '../../services/chat/types.js'
import { Button } from '../base/Button.js'
import { IconCloseOutline16 } from '../base/icons.js'
import { Modal } from '../base/Modal.js'
import styles from './TagEditorDialog.module.css'

/**
 * 手动修正单个会话的标签（用户 2026-12-21）：删掉错的、补上对的，可从已有标签里挑。
 * 保存走 setSessionTags（落盘 + 同步，并把 taggedMessageCount 记为当前消息数，避免夜间自动打标签马上覆盖）。
 */
export const TagEditorDialog = ({
  session,
  onClose,
}: {
  session: SessionSummary
  onClose: () => void
}) => {
  const t = useTranslate()
  const sessions = useChatStore((state) => state.sessions)
  const [tags, setTags] = useState<string[]>(() => normalizeManualTags(session.tags ?? []))
  const [input, setInput] = useState('')
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)

  const existingPaths = useMemo(() => flattenTagPaths(buildTagTree(sessions)), [sessions])
  const suggestions = useMemo(() => {
    const needle = input.trim().toLowerCase()
    const chosen = new Set(tags.map((tag) => tag.toLowerCase()))
    return existingPaths
      .filter((path) => !chosen.has(path.toLowerCase()))
      .filter((path) => needle === '' || path.toLowerCase().includes(needle))
      .slice(0, 8)
  }, [existingPaths, input, tags])

  const addTag = (raw: string) => {
    const next = normalizeManualTags([...tags, raw])
    setTags(next)
    setInput('')
    setFailed(false)
  }

  const removeTag = (tag: string) => {
    setTags((current) => current.filter((item) => item !== tag))
  }

  const save = async () => {
    if (saving) return
    setSaving(true)
    setFailed(false)
    try {
      const ok = await setSessionTags(session.id, tags)
      if (ok) {
        onClose()
      } else {
        setFailed(true)
      }
    } catch {
      setFailed(true)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      title={t('sessionTagEditorTitle')}
      closable
      onClose={() => {
        if (!saving) onClose()
      }}
      footer={
        <>
          <Button variant="outlined" disabled={saving} onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button disabled={saving} onClick={() => void save()}>
            {t('confirm')}
          </Button>
        </>
      }
    >
      <div className={styles.editor} data-tag-editor>
        <div className={styles.chips}>
          {tags.length === 0 ? (
            <span className={styles.empty}>{t('sessionTagEditorEmpty')}</span>
          ) : (
            tags.map((tag) => (
              <span key={tag} className={styles.chip} data-tag-chip={tag}>
                {tag}
                <button
                  type="button"
                  className={styles.remove}
                  aria-label={`${t('sessionTagEditorRemove')} ${tag}`}
                  onClick={() => removeTag(tag)}
                >
                  <IconCloseOutline16 />
                </button>
              </span>
            ))
          )}
        </div>
        <div className={styles.inputRow}>
          <input
            className={styles.input}
            value={input}
            placeholder={t('sessionTagEditorPlaceholder')}
            aria-label={t('sessionTagEditorPlaceholder')}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault()
                if (input.trim() !== '') addTag(input)
              }
            }}
          />
          <Button
            variant="outlined"
            size="m"
            disabled={input.trim() === ''}
            onClick={() => addTag(input)}
          >
            {t('sessionTagEditorAdd')}
          </Button>
        </div>
        {suggestions.length > 0 ? (
          <div className={styles.suggestions}>
            <div className={styles.suggestionLabel}>{t('sessionTagEditorSuggestions')}</div>
            <div className={styles.suggestionList}>
              {suggestions.map((path) => (
                <button
                  key={path}
                  type="button"
                  className={styles.suggestion}
                  data-tag-suggestion={path}
                  onClick={() => addTag(path)}
                >
                  {path}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        {failed ? <div className={styles.error}>{t('sessionTagSaveFailed')}</div> : null}
      </div>
    </Modal>
  )
}
