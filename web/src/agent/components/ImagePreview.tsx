/**
 * 图片全屏预览。
 *
 * 消息里的图缩到 320px 封顶、草稿区的缩略图只有 56×56，截屏发出去之后
 * 自己都看不清写了什么（用户 2026-11-30）。点遮罩或按 Esc 退出。
 *
 * 只"铺满屏幕"不够：手机 390 宽时正文里的图已经铺满整行了，全屏反而更小
 * （实测预览 342×257 < 缩略图 368×277）。截图里的字要看清，得能给 1:1 原尺寸，
 * 所以默认适应屏幕、点图切到原尺寸并允许拖动查看，再点回到适应。
 *
 * 用 portal 挂到 body：正文列有 overflow 与层叠上下文，就地渲染会被裁掉。
 */
import { useEffect, useId, useState } from 'react'
import { createPortal } from 'react-dom'

import { useTranslate } from '../../i18n/index.js'
import { IconButton } from '../../components/base/IconButton.js'
import { IconCloseOutline16 } from '../../components/base/icons.js'
import { setOverlay } from '../../app/backGesture.js'
import styles from './Agent.module.css'

export const ImagePreview = ({
  src,
  alt,
  onClose,
}: {
  src: string
  alt: string
  onClose: () => void
}) => {
  const t = useTranslate()
  /** 是否按 1:1 原尺寸显示；默认适应屏幕 */
  const [actual, setActual] = useState(false)

  // 返回手势要先收这一层：预览是全屏的、层级 1000，比侧栏抽屉（800）高，
  // 抽屉若在它背后打开，用户看到的仍是"划了没反应"。
  const overlayKey = useId()
  useEffect(() => {
    setOverlay(overlayKey, onClose)
    return () => setOverlay(overlayKey, null)
  }, [overlayKey, onClose])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  return createPortal(
    <div
      className={`${styles.previewOverlay} ${actual ? styles.previewOverlayActual : ''}`}
      data-image-preview=""
      data-actual={actual ? 'true' : undefined}
      role="dialog"
      aria-modal="true"
      aria-label={alt}
      // 只认遮罩本身：点在图片上不该关掉，否则放大就白点了
      onClick={(event) => event.target === event.currentTarget && onClose()}
    >
      <IconButton
        className={styles.previewClose}
        tone="primary"
        icon={<IconCloseOutline16 />}
        aria-label={t('close')}
        onClick={onClose}
      />
      {/* 点图本身切换原尺寸；图片不参与"点遮罩关闭" */}
      <img
        className={`${styles.previewImage} ${actual ? styles.previewImageActual : ''}`}
        src={src}
        alt={alt}
        onClick={() => setActual((value) => !value)}
      />
    </div>,
    document.body,
  )
}
