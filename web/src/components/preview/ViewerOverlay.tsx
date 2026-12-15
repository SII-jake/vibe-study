/**
 * 「在应用内打开」：全屏查看器，不跳外部浏览器。
 *
 * 为什么内置：手机上先下载、再去系统文件管理器里找、再挑一个 App 打开，三步之后
 * 才看到内容（用户 2026-12-15）。这里一步到位，返回/关闭就回到对话。
 *
 * 两种渲染方式：
 * - iframe：HTML、图片、SVG、音视频、纯文本——这些浏览器/WebView 自己会渲染；
 * - pdf.js：PDF 在 Android WebView 里没有内置阅读器，只能自己画。
 *
 * iframe 一律加 sandbox（不给 allow-same-origin）：里面的脚本拿不到我们的
 * localStorage / 连接令牌，和上游 raw 接口带的 sandbox CSP 同口径。
 */
import { createPortal } from 'react-dom'

import { useTranslate } from '../../i18n/index.js'
import { IconButton } from '../base/IconButton.js'
import { IconCloseOutline16 } from '../base/icons.js'
import { PdfView } from './PdfView.js'
import { viewerKindOf } from './viewer.js'
import styles from './PreviewLayer.module.css'

export const ViewerOverlay = ({
  url,
  filename,
  onClose,
}: {
  url: string
  filename: string
  onClose: () => void
}) => {
  const t = useTranslate()
  const kind = viewerKindOf(filename)
  return createPortal(
    <div
      className={styles.overlayViewer}
      data-file-viewer=""
      // 整个查看器都算可选区：iframe 里的长按事件不会冒泡到父文档，
      // 壳只能凭 activeElement（聚焦后会变成 iframe 元素）判断，
      // 标记挂在这一层，它才在 iframe 祖先链上找得到（用户 2026-12-15）
      data-select-text=""
      role="dialog"
      aria-modal="true"
      aria-label={filename}
    >
      <div className={styles.viewerBar}>
        <span className={styles.viewerName}>{filename}</span>
        <span className={styles.spacer} />
        <IconButton
          tone="primary"
          icon={<IconCloseOutline16 />}
          aria-label={t('close')}
          tooltip={t('close')}
          onClick={onClose}
        />
      </div>
      {kind === 'pdf' ? (
        <PdfView url={url} />
      ) : (
        <iframe
          className={styles.viewerFrame}
          data-viewer-frame=""
          src={url}
          title={filename}
          sandbox="allow-scripts allow-forms allow-popups allow-modals"
        />
      )}
    </div>,
    document.body,
  )
}
