/**
 * 输入框里的通用下拉选择器（Agent / 权限共用）。
 *
 * 与 ModelPicker 同构：先渲染浮动层、位置由钩子在挂载后补，且 portal 到 body，
 * 免得被输入区的容裁剪。区别是不带搜索框——Agent 只有 3 个、权限只有 3 条，
 * 加搜索反而多一层操作。
 */
import { useState } from 'react'
import { createPortal } from 'react-dom'

import { useAnchoredPosition, useDismiss } from '../../components/base/anchored.js'
import styles from './Agent.module.css'

export type PickerItem = {
  /** 稳定标识，用作 key 与选中比对 */
  value: string
  /** 主文案 */
  label: string
  /** 副文案（选填） */
  hint?: string
}

export const Picker = ({
  label,
  items,
  current,
  onPick,
  disabled = false,
  emptyText,
  title,
}: {
  /** 未选中时按钮上显示的兜底文字 */
  label: string
  items: PickerItem[]
  current: string
  onPick: (value: string) => void
  disabled?: boolean
  emptyText?: string
  title?: string
}) => {
  const [open, setOpen] = useState(false)
  const { anchorRef, floatingRef, position } = useAnchoredPosition<
    HTMLButtonElement,
    HTMLDivElement
  >(open, { side: 'top', align: 'start', maxHeight: 280, minSpace: 120 })
  useDismiss(open, [anchorRef, floatingRef], () => setOpen(false))

  const active = items.find((item) => item.value === current)

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className={styles.pickerTrigger}
        disabled={disabled}
        aria-expanded={open}
        title={title}
        onClick={() => setOpen(!open)}
      >
        <span className={styles.pickerTriggerText}>{active?.label ?? label}</span>
      </button>
      {open
        ? createPortal(
            <div ref={floatingRef} className={styles.pickerMenu} style={position ?? undefined}>
              {items.length === 0 ? (
                <div className={styles.pickerHint}>{emptyText ?? ''}</div>
              ) : null}
              {items.map((item) => {
                const isActive = item.value === current
                return (
                  <button
                    key={item.value}
                    type="button"
                    className={`${styles.pickerItem} ${isActive ? styles.pickerItemActive : ''}`}
                    onClick={() => {
                      onPick(item.value)
                      setOpen(false)
                    }}
                  >
                    <span className={styles.pickerItemLabel}>{item.label}</span>
                    {item.hint ? <span className={styles.pickerItemHint}>{item.hint}</span> : null}
                  </button>
                )
              })}
            </div>,
            document.body,
          )
        : null}
    </>
  )
}
