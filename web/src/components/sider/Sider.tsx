import clsx from 'clsx'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { setSiderCollapsed } from '../../services/settings.js'
import { groupSessions } from '../../services/chat/sessionGroups.js'
import { searchChatSessions, type ChatSearchHit } from '../../services/chat/search.js'
import { buildTagTree, findTagNode, sessionMatchesTag } from '../../services/chat/tags.js'
import {
  newChat,
  removeSession,
  selectSession,
  useChatStore,
} from '../../services/chat/store.js'
import type { SessionSummary } from '../../services/chat/types.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { IconCloseOutline16, IconSearchOutline16 } from '../base/icons.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { requestMessageReveal } from '../session/messageRevealState.js'
import { closeMobileSider, useMobileSider } from './mobileSiderState.js'
import { SessionItem } from './SessionItem.js'
import { TagEditorDialog } from './TagEditorDialog.js'
import { SiderShell } from './SiderShell.js'
import styles from './Sider.module.css'

/** 搜索词空白折叠，与 search.ts 的匹配口径一致（高亮不错位） */
const searchNeedle = (query: string) => query.replace(/\s+/g, ' ').trim().toLowerCase()

/** 把文本里的命中词包成 <mark>；大小写不敏感 */
const highlightText = (text: string, query: string): ReactNode => {
  const needle = searchNeedle(query)
  if (needle === '') return text
  const lower = text.toLowerCase()
  const parts: ReactNode[] = []
  let cursor = 0
  let index = lower.indexOf(needle)
  while (index >= 0) {
    if (index > cursor) parts.push(text.slice(cursor, index))
    parts.push(
      <mark key={index} className={styles.searchMark}>
        {text.slice(index, index + needle.length)}
      </mark>,
    )
    cursor = index + needle.length
    index = lower.indexOf(needle, cursor)
  }
  if (cursor < text.length) parts.push(text.slice(cursor))
  return parts
}

/** 聊天的会话列表；外壳（应用名/新建/设置）由 SiderShell 提供，与实验区侧栏共用同一份骨架 */
export const Sider = ({ mobile = false }: { mobile?: boolean }) => {
  const t = useTranslate()
  const sessions = useChatStore((state) => state.sessions)
  const activeId = useChatStore((state) => state.activeId)
  const [now, setNow] = useState(Date.now)
  const [deleting, setDeleting] = useState<SessionSummary | null>(null)
  const [deletePending, setDeletePending] = useState(false)
  const [editingTags, setEditingTags] = useState<SessionSummary | null>(null)
  // 聊天搜索（用户 2026-12-21）：标题 + 正文；输入防抖 150ms，结果只在侧栏内展示。
  // 默认收起成顶栏搜索图标，点开才显示输入框（用户 2026-12-21）。
  const [searchOpen, setSearchOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<ChatSearchHit[] | null>(null)
  const trimmedQuery = query.trim()
  const searchInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (searchOpen) searchInputRef.current?.focus()
  }, [searchOpen])

  const toggleSearch = () => {
    if (searchOpen) {
      setSearchOpen(false)
      setQuery('')
    } else {
      setSearchOpen(true)
    }
  }
  // 标签快捷筛选（用户 2026-12-21）：标签是树状路径，选父标签覆盖其整棵子树
  const [activeTag, setActiveTag] = useState<string | null>(null)
  const tagTree = useMemo(() => buildTagTree(sessions), [sessions])
  const activeNode = useMemo(() => findTagNode(tagTree, activeTag), [tagTree, activeTag])
  const effectiveTag = activeNode ? activeTag : null
  const visibleSessions = useMemo(
    () =>
      effectiveTag
        ? sessions.filter((session) => sessionMatchesTag(session, effectiveTag))
        : sessions,
    [sessions, effectiveTag],
  )
  const groups = useMemo(
    () => groupSessions(visibleSessions, now, t),
    [visibleSessions, now, t],
  )
  const visibleResults = useMemo(
    () =>
      results === null
        ? null
        : effectiveTag
          ? results.filter((hit) => sessionMatchesTag(hit.session, effectiveTag))
          : results,
    [results, effectiveTag],
  )
  const parentTagPath = (path: string) => {
    const slash = path.lastIndexOf('/')
    return slash >= 0 ? path.slice(0, slash) : null
  }
  // 第二行：当前标签有子标签就展示子标签；是叶子就展示同级兄弟（含自己，便于点回父级）
  const childRowNodes = activeNode
    ? activeNode.children.length > 0
      ? activeNode.children
      : (() => {
          const parent = parentTagPath(activeNode.path)
          return parent ? (findTagNode(tagTree, parent)?.children ?? []) : []
        })()
    : []

  useEffect(() => {
    if (trimmedQuery === '') {
      setResults(null)
      return
    }
    let cancelled = false
    const timer = setTimeout(() => {
      void searchChatSessions(trimmedQuery)
        .then((hits) => {
          if (!cancelled) setResults(hits)
        })
        .catch(() => {
          if (!cancelled) setResults([])
        })
    }, 150)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [trimmedQuery, sessions])

  const tagFilter =
    tagTree.length > 0 ? (
      <div className={styles.tagFilter} data-session-tag-filter>
        <div className={styles.tagRow}>
          {effectiveTag ? (
            <button
              type="button"
              className={styles.tagChip}
              data-session-tag-all
              onClick={() => setActiveTag(null)}
            >
              {t('sessionTagFilterAll')}
            </button>
          ) : null}
          {tagTree.map((node) => {
            const active =
              effectiveTag === node.path || (effectiveTag?.startsWith(`${node.path}/`) ?? false)
            return (
              <button
                key={node.path}
                type="button"
                className={clsx(styles.tagChip, active && styles.tagChipActive)}
                aria-pressed={active}
                data-session-tag-chip={node.path}
                onClick={() => setActiveTag((current) => (current === node.path ? null : node.path))}
              >
                {node.name}
                <span className={styles.tagCount}>{node.count}</span>
              </button>
            )
          })}
        </div>
        {childRowNodes.length > 0 ? (
          <div className={styles.tagRow} data-session-tag-children>
            {childRowNodes.map((node) => {
              const active = effectiveTag === node.path
              return (
                <button
                  key={node.path}
                  type="button"
                  className={clsx(styles.tagChip, active && styles.tagChipActive)}
                  aria-pressed={active}
                  data-session-tag-chip={node.path}
                  onClick={() =>
                    setActiveTag((current) =>
                      current === node.path ? parentTagPath(node.path) : node.path,
                    )
                  }
                >
                  {node.name}
                  <span className={styles.tagCount}>{node.count}</span>
                </button>
              )
            })}
          </div>
        ) : null}
      </div>
    ) : null

  const searchButton = (
    <IconButton
      size="m"
      icon={<IconSearchOutline16 />}
      tooltip={t('sessionSearchToggle')}
      tooltipPlacement="bottom"
      aria-expanded={searchOpen}
      onClick={toggleSearch}
    />
  )

  const searchSlot =
    searchOpen || tagTree.length > 0 ? (
      <div className={styles.searchWrap}>
        {searchOpen ? (
          <div className={styles.searchBox}>
            <span className={styles.searchIcon}>
              <IconSearchOutline16 />
            </span>
            <input
              ref={searchInputRef}
              className={styles.searchInput}
              value={query}
              placeholder={t('sessionSearchPlaceholder')}
              aria-label={t('sessionSearchPlaceholder')}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Escape') return
                event.stopPropagation()
                if (query !== '') setQuery('')
                else setSearchOpen(false)
              }}
            />
            {query ? (
              <button
                type="button"
                className={styles.searchClear}
                aria-label={t('sessionSearchClear')}
                onClick={() => setQuery('')}
              >
                <IconCloseOutline16 />
              </button>
            ) : null}
          </div>
        ) : null}
        {tagFilter}
      </div>
    ) : null

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const refresh = () => {
      clearTimeout(timer)
      const time = Date.now()
      setNow(time)
      const midnight = new Date(time).setHours(24, 0, 0, 0)
      timer = setTimeout(refresh, midnight - time)
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        refresh()
      }
    }
    refresh()
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('focus', refresh)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('focus', refresh)
    }
  }, [])

  return (
    <>
      <SiderShell
        mobile={mobile}
        search={searchSlot}
        topAction={searchButton}
        onCollapse={() => (mobile ? closeMobileSider() : setSiderCollapsed(true))}
        onNewChat={() => {
          newChat()
          closeMobileSider()
        }}
      >
        {trimmedQuery === '' ? (
          groups.map((group) => (
            <div key={group.key} className={styles.section}>
              <div className={styles.sectionHeader}>{group.label}</div>
              {group.sessions.map((session) => (
                <SessionItem
                  key={session.id}
                  session={session}
                  active={session.id === activeId}
                  onDelete={() => setDeleting(session)}
                  onEditTags={() => setEditingTags(session)}
                />
              ))}
            </div>
          ))
        ) : visibleResults === null ? null : visibleResults.length === 0 ? (
          <div className={styles.searchEmpty} data-session-search-empty>
            {t('sessionSearchNoResult')}
          </div>
        ) : (
          <div className={styles.searchResults} data-session-search-results>
            {visibleResults.map((hit) => (
              <button
                key={hit.session.id}
                type="button"
                className={styles.searchItem}
                data-session-search-hit={hit.session.id}
                onClick={() => {
                  selectSession(hit.session.id)
                  if (hit.messageId) {
                    requestMessageReveal(hit.session.id, hit.messageId)
                  }
                  closeMobileSider()
                }}
              >
                <div className={styles.searchTitle}>
                  {highlightText(hit.session.title || t('untitledChat'), trimmedQuery)}
                </div>
                {hit.messageId && hit.snippet ? (
                  <div className={styles.searchSnippet}>
                    <span className={styles.searchRole}>
                      {hit.role === 'user'
                        ? t('sessionSearchUserLabel')
                        : t('sessionSearchAssistantLabel')}
                    </span>
                    <span>{highlightText(hit.snippet, trimmedQuery)}</span>
                  </div>
                ) : null}
              </button>
            ))}
          </div>
        )}
      </SiderShell>
      {deleting ? (
        <Modal
          title={t('deleteSessionModalContentTitle')}
          onClose={() => {
            if (!deletePending) {
              setDeleting(null)
            }
          }}
          footer={
            <>
              <Button variant="outlined" disabled={deletePending} onClick={() => setDeleting(null)}>
                {t('cancel')}
              </Button>
              <Button
                variant="danger"
                disabled={deletePending}
                onClick={async () => {
                  setDeletePending(true)
                  try {
                    if (await removeSession(deleting.id)) {
                      setDeleting(null)
                    } else {
                      showToast({ key: 'sessionDeleteFailed', type: 'error' })
                    }
                  } finally {
                    setDeletePending(false)
                  }
                }}
              >
                {t('delete')}
              </Button>
            </>
          }
        >
          {t('deleteSessionWithFilesDescription')}
        </Modal>
      ) : null}
      {editingTags ? (
        <TagEditorDialog session={editingTags} onClose={() => setEditingTags(null)} />
      ) : null}
    </>
  )
}

/** 移动端抽屉：浮在页面上方，点空白区域关闭。 */
export const MobileSider = () => {
  const open = useMobileSider((state) => state.open)
  if (!open) {
    return null
  }
  return (
    <>
      <div className={styles.drawerMask} onClick={closeMobileSider} />
      <div className={styles.drawer}>
        <Sider mobile />
      </div>
    </>
  )
}
