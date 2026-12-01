/**
 * 全应用唯一的预览层：图片看大图、文本文件看正文、都能下载。
 *
 * 挂在 App 根上而不是各视图里：图片和文件的入口散在聊天视图与实验区两棵树，
 * 各挂一份会出现"同一个东西在不同视图点开行为不一样"，也会让两个全屏遮罩
 * 互相叠着抢返回手势。
 *
 * 用 portal 挂到 body：正文列有 overflow 与层叠上下文，就地渲染会被裁掉。
 */
import { useEffect, useId, useState } from 'react'
import { createPortal } from 'react-dom'

import { useTranslate } from '../../i18n/index.js'
import { IconButton } from '../base/IconButton.js'
import { IconCloseOutline16, IconDownloadOutline16 } from '../base/icons.js'
import { setOverlay } from '../../app/backGesture.js'
import { usePreviewState, type PreviewTarget } from './previewState.js'
import { downloadImageByUrl } from './imageDownload.js'
import styles from './PreviewLayer.module.css'

/** 返回手势先收这一层：预览盖满屏且层级比侧栏抽屉高，不注册会在它背后开抽屉。 */
const usePreviewOverlay = (open: boolean, close: () => void) => {
  const overlayKey = useId()
  useEffect(() => {
    setOverlay(overlayKey, open ? close : null)
    return () => setOverlay(overlayKey, null)
  }, [overlayKey, open, close])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open, close])
}

/** 全屏层右上角的动作区：下载与关闭并排，避免各自定位互相压住。 */
const OverlayActions = ({
  onDownload,
  onClose,
}: {
  onDownload?: () => void
  onClose: () => void
}) => {
  const t = useTranslate()
  return (
    <div className={styles.actionsOnDark}>
      {onDownload ? (
        <IconButton
          tone="primary"
          icon={<IconDownloadOutline16 />}
          aria-label={t('agentFilePreviewDownload')}
          tooltip={t('agentFilePreviewDownload')}
          onClick={onDownload}
        />
      ) : null}
      <IconButton
        tone="primary"
        icon={<IconCloseOutline16 />}
        aria-label={t('close')}
        onClick={onClose}
      />
    </div>
  )
}

/**
 * 图片：默认适应屏幕，点图切 1:1 原尺寸并可拖动查看。
 *
 * 一定要有下载入口（用户 2026-12-01）：图片不只在应用里看，还要能存下来。
 * 调用方可以自带 download（字节已在手上时不重复请求），没带就按地址取。
 */
const ImagePreviewBody = ({
  src,
  alt,
  download,
  onClose,
}: {
  src: string
  alt: string
  download?: () => void
  onClose: () => void
}) => {
  const [actual, setActual] = useState(false)
  const save = download ?? (() => void downloadImageByUrl(src, alt))
  return createPortal(
    <div
      className={`${styles.overlayImage} ${actual ? styles.overlayImageActual : ''}`}
      data-image-preview=""
      data-actual={actual ? 'true' : undefined}
      role="dialog"
      aria-modal="true"
      aria-label={alt}
      // 只认遮罩本身：点在图片上不该关掉，否则放大就白点了
      onClick={(event) => event.target === event.currentTarget && onClose()}
    >
      <OverlayActions onDownload={save} onClose={onClose} />
      <img
        className={`${styles.image} ${actual ? styles.imageActual : ''}`}
        src={src}
        alt={alt}
        onClick={() => setActual((value) => !value)}
      />
    </div>,
    document.body,
  )
}

/** 文本文件：正文原样摊开（等宽、保留换行），下载是次要动作。 */
const TextPreviewBody = ({
  filename,
  text,
  truncated,
  download,
  note,
  onClose,
}: {
  filename: string
  text: string
  truncated?: boolean
  download?: () => void
  note?: string
  onClose: () => void
}) => {
  const t = useTranslate()
  return createPortal(
    <div
      className={styles.overlayFile}
      data-file-preview=""
      role="dialog"
      aria-modal="true"
      aria-label={filename}
      // 只认遮罩本身：点在面板上不该关掉预览
      onClick={(event) => event.target === event.currentTarget && onClose()}
    >
      <div className={styles.panel}>
        <div className={styles.header}>
          <span className={styles.name}>{filename}</span>
          <span className={styles.spacer} />
          {download ? (
            <IconButton
              icon={<IconDownloadOutline16 />}
              aria-label={t('agentFilePreviewDownload')}
              tooltip={t('agentFilePreviewDownload')}
              onClick={download}
            />
          ) : null}
          <IconButton
            icon={<IconCloseOutline16 />}
            aria-label={t('close')}
            tooltip={t('close')}
            onClick={onClose}
          />
        </div>
        {note === undefined ? <pre className={styles.text}>{text}</pre> : null}
        {note !== undefined ? (
          <div className={styles.body}>
            <div className={styles.note}>{note}</div>
          </div>
        ) : null}
        {truncated ? (
          <div className={styles.note}>{t('agentFilePreviewTruncated')}</div>
        ) : null}
      </div>
    </div>,
    document.body,
  )
}

const PreviewBody = ({ target, onClose }: { target: PreviewTarget; onClose: () => void }) => {
  if (target.kind === 'image') {
    return (
      <ImagePreviewBody
        src={target.src}
        alt={target.alt}
        download={target.download}
        onClose={onClose}
      />
    )
  }
  if (target.kind === 'text') {
    return (
      <TextPreviewBody
        filename={target.filename}
        text={target.text}
        truncated={target.truncated}
        download={target.download}
        onClose={onClose}
      />
    )
  }
  return (
    <TextPreviewBody
      filename={target.filename}
      text=""
      note={target.note}
      download={target.download}
      onClose={onClose}
    />
  )
}

export const PreviewLayer = () => {
  const target = usePreviewState((state) => state.current)
  const close = usePreviewState((state) => state.close)
  usePreviewOverlay(target !== null, close)
  if (target === null) return null
  return <PreviewBody target={target} onClose={close} />
}
