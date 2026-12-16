/**
 * 译文浮层（用户 2026-12-16）：结果显示在浮层里，点别处关闭。
 *
 * 位置贴着被翻译的那段原文（下方放得下就放下方，否则放上方）；原文上的记号
 * 点一下能重开——译文存在 translateState 里，不随浮层关闭而丢。
 */
import { useEffect } from 'react'

import { useTranslateStore } from './translateState.js'
import styles from './TranslatePopover.module.css'

/** 浮层高度的保守估计：只用来决定放上方还是下方 */
const POPOVER_HEIGHT = 180
const MAX_WIDTH = 360
const EDGE_GAP = 8

export function TranslatePopover() {
  const activeId = useTranslateStore((state) => state.activeId)
  const rect = useTranslateStore((state) => state.activeRect)
  const anchor = useTranslateStore(
    (state) => state.anchors.find((item) => item.id === state.activeId) ?? null,
  )
  const result = useTranslateStore((state) =>
    state.activeId ? state.results[state.activeId] : undefined,
  )
  const close = useTranslateStore((state) => state.close)

  useEffect(() => {
    if (activeId === null) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [activeId, close])

  if (activeId === null || anchor === null || rect === null) return null

  // 中心点 clamp 时给浮层留半宽，否则贴边一侧被视口裁切
  const width = Math.min(MAX_WIDTH, window.innerWidth - EDGE_GAP * 2)
  const half = width / 2
  const left = Math.min(
    Math.max(rect.left + rect.width / 2, EDGE_GAP + half),
    window.innerWidth - EDGE_GAP - half,
  )
  const fitsBelow = window.innerHeight - rect.bottom >= POPOVER_HEIGHT
  const style = fitsBelow
    ? { top: `${rect.bottom + EDGE_GAP}px`, left: `${left}px`, width: `${width}px` }
    : { bottom: `${window.innerHeight - rect.top + EDGE_GAP}px`, left: `${left}px`, width: `${width}px` }

  const failed = result?.status === 'error'
  const pending = result === undefined || (result.status === 'loading' && result.translation === '')

  return (
    // 无遮罩：layer 只做点外关闭的事件捕获，正文与原文上的记号都还看得见
    <div className={styles.layer} data-translate-layer="" onClick={close}>
      <div
        className={styles.popover}
        data-translate-popover=""
        style={style}
        onClick={(event) => event.stopPropagation()}
      >
        <div className={styles.head}>译为 {anchor.target}</div>
        <div className={styles.anchor}>“{anchor.anchorText}”</div>
        {/* data-select-text：手机壳只在标了这个的区域放行系统复制菜单 */}
        <div className={styles.body} data-select-text="">
          {failed ? <span className={styles.error}>{result?.error}</span> : null}
          {!failed && pending ? <span className={styles.pending}>翻译中…</span> : null}
          {!failed && !pending ? result?.translation : null}
        </div>
      </div>
    </div>
  )
}
