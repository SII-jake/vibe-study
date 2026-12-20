/**
 * 全应用唯一的预览层：图片看大图、文本文件看正文、都能下载。
 *
 * 挂在 App 根上而不是各视图里：图片和文件的入口散在聊天视图与实验区两棵树，
 * 各挂一份会出现"同一个东西在不同视图点开行为不一样"，也会让两个全屏遮罩
 * 互相叠着抢返回手势。
 *
 * 用 portal 挂到 body：正文列有 overflow 与层叠上下文，就地渲染会被裁掉。
 */
import { useEffect, useId, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'

import { useTranslate } from '../../i18n/index.js'
import { IconButton } from '../base/IconButton.js'
import {
  IconCloseOutline16,
  IconDownloadOutline16,
  IconRightUpOutline14,
} from '../base/icons.js'
import { setOverlay } from '../../app/backGesture.js'
import { usePreviewState, type PreviewTarget } from './previewState.js'
import { downloadImageByUrl } from './imageDownload.js'
import { ViewerOverlay } from './ViewerOverlay.js'
import { mintViewToken } from '../../agent/api.js'
import { withViewToken } from '../../agent/files.js'
import { showToast } from '../base/toastState.js'
import {
  IDENTITY_ZOOM,
  MAX_SCALE,
  MIN_SCALE,
  containSize,
  panBy,
  pinchScale,
  zoomAt,
  type Size,
  type ZoomState,
} from './zoom.js'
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
 * 图片：默认适应屏幕；两指捏合自由缩放，放大后可拖动；点图切 1:1 原尺寸。
 *
 * 一定要有下载入口（用户 2026-12-01）：图片不只在应用里看，还要能存下来。
 * 调用方可以自带 download（字节已在手上时不重复请求），没带就按地址取。
 *
 * 缩放（用户 2026-12-14：手机端预览不能缩放，希望两指捏合）：手势数学在
 * zoom.ts 里，这里只负责指针取样与状态推进。捏合优先于"点一下切原尺寸"，
 * 因为捏合过程中也会先触发 pointerdown 与一次 click，不区分会跳到 1:1。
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
  const [zoom, setZoom] = useState<ZoomState>(IDENTITY_ZOOM)
  const overlayRef = useRef<HTMLDivElement | null>(null)
  const imgRef = useRef<HTMLImageElement | null>(null)
  /** 正在按下的指针：id → 最新坐标（两指就是两条） */
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  /** 捏合起点快照：起始缩放与两指距离 */
  const pinch = useRef<{ zoom: ZoomState; distance: number } | null>(null)
  /** 这一轮手势动过没有（动过就不再当成"点一下"） */
  const moved = useRef(false)
  const save = download ?? (() => void downloadImageByUrl(src, alt))

  // 换图（上一条消息的另一张）要从适应屏幕重新开始，不能带着上一张的偏移
  useEffect(() => {
    setZoom(IDENTITY_ZOOM)
    setActual(false)
  }, [src])

  /** 视口内容盒（去掉遮罩那圈 padding）：img 的 max-width:100% 就是按它算的 */
  const viewportSize = (): Size => {
    const element = overlayRef.current
    if (!element) return { width: 0, height: 0 }
    const style = getComputedStyle(element)
    const padX =
      (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0)
    const padY =
      (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0)
    return {
      width: Math.max(0, element.clientWidth - padX),
      height: Math.max(0, element.clientHeight - padY),
    }
  }

  /** scale=1 时图片的显示尺寸（= 捏合放大后的边界依据） */
  const contentSize = (): Size => {
    const viewport = viewportSize()
    const fitted = containSize(
      { width: imgRef.current?.naturalWidth ?? 0, height: imgRef.current?.naturalHeight ?? 0 },
      viewport,
    )
    return fitted.width > 0 && fitted.height > 0 ? fitted : viewport
  }

  /**
   * 1:1 原尺寸相对「适应屏幕」的倍数（自然宽 / 适应屏幕后的宽）。
   *
   * 点一下放大走的就是这个倍数，和捏合共用同一套 transform——以前点一下切的是
   * 另一套 CSS 布局，捏合起点却按 1 倍算，结果点开放大后捏合只能再放大、
   * 缩不回去（用户 2026-12-20 真机反馈）。
   */
  const naturalRatio = (): number => {
    const natural = imgRef.current?.naturalWidth ?? 0
    const fitted = contentSize()
    if (natural <= 0 || fitted.width <= 0) return MIN_SCALE
    return Math.max(MIN_SCALE, natural / fitted.width)
  }

  /** 缩放下限之外的上限：原尺寸可能本来就超过 5 倍（窄屏看大图） */
  const maxScale = (): number => Math.max(MAX_SCALE, naturalRatio())

  /** 指针坐标换算成"相对可视区中心"的偏移，作为缩放锚点 */
  const anchorOf = (point: { x: number; y: number }) => {
    const rect = overlayRef.current?.getBoundingClientRect()
    const viewport = viewportSize()
    return {
      x: point.x - ((rect?.left ?? 0) + viewport.width / 2),
      y: point.y - ((rect?.top ?? 0) + viewport.height / 2),
    }
  }

  const midpoint = () => {
    const [first, second] = [...pointers.current.values()]
    if (!first || !second) return { x: 0, y: 0 }
    return { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 }
  }

  const spread = () => {
    const [first, second] = [...pointers.current.values()]
    if (!first || !second) return 0
    return Math.hypot(first.x - second.x, first.y - second.y)
  }

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    // 动作按钮自己处理点击，不能算进手势
    if ((event.target as HTMLElement).closest('button')) return
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // jsdom / 旧浏览器没有指针捕获：不影响主流程，只是移出元素后会丢事件
    }
    if (pointers.current.size === 2) {
      // 捏合接管：先退出 1:1 模式，否则滚动容器会和 transform 打架
      setActual(false)
      pinch.current = { zoom, distance: spread() }
    }
    moved.current = false
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const previous = pointers.current.get(event.pointerId)
    if (!previous) return
    const next = { x: event.clientX, y: event.clientY }
    pointers.current.set(event.pointerId, next)

    if (pointers.current.size >= 2 && pinch.current) {
      const cap = maxScale()
      const factor = pinchScale(pinch.current.zoom.scale, pinch.current.distance, spread(), cap)
      const start = pinch.current.zoom
      setZoom(
        zoomAt(
          start,
          factor,
          anchorOf(midpoint()),
          viewportSize(),
          contentSize(),
          cap,
        ),
      )
      moved.current = true
      return
    }
    if (pointers.current.size === 1 && zoom.scale > MIN_SCALE) {
      const dx = next.x - previous.x
      const dy = next.y - previous.y
      if (Math.abs(dx) + Math.abs(dy) > 1) moved.current = true
      setZoom((current) => panBy(current, dx, dy, viewportSize(), contentSize(), maxScale()))
    }
  }

  const endPointer = (event: ReactPointerEvent<HTMLDivElement>) => {
    pointers.current.delete(event.pointerId)
    if (pointers.current.size < 2) pinch.current = null
  }

  // 滚轮缩放（桌面）：必须非 passive，否则 preventDefault 无效、页面会跟着滚
  useEffect(() => {
    const element = overlayRef.current
    if (!element) return
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY === 0) return
      event.preventDefault()
      setActual(false)
      setZoom((current) =>
        zoomAt(
          current,
          current.scale * Math.pow(1.0015, -event.deltaY),
          anchorOf({ x: event.clientX, y: event.clientY }),
          viewportSize(),
          contentSize(),
          maxScale(),
        ),
      )
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [])

  const zoomed = zoom.scale > MIN_SCALE
  return createPortal(
    <div
      ref={overlayRef}
      className={styles.overlayImage}
      data-image-preview=""
      data-actual={actual ? 'true' : undefined}
      data-zoom={zoomed ? zoom.scale.toFixed(2) : undefined}
      role="dialog"
      aria-modal="true"
      aria-label={alt}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endPointer}
      onPointerCancel={endPointer}
      // 只认遮罩本身：点在图片上不该关掉，否则放大就白点了；手势动过也不算点击
      onClick={(event) => {
        if (moved.current) {
          moved.current = false
          return
        }
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <OverlayActions onDownload={save} onClose={onClose} />
      <img
        ref={imgRef}
        className={styles.image}
        style={zoomed ? { transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})` } : undefined}
        src={src}
        alt={alt}
        draggable={false}
        onClick={() => {
          if (moved.current) {
            moved.current = false
            return
          }
          // 放大状态下点一下先归位，再点才到 1:1——否则手指会误碰到"跳原尺寸"
          if (zoomed) {
            setZoom(IDENTITY_ZOOM)
            setActual(false)
            return
          }
          if (actual) {
            setActual(false)
            return
          }
          // 1:1 原尺寸走缩放倍数（与捏合同一套），点开后仍能捏合缩小
          setActual(true)
          setZoom({ scale: naturalRatio(), x: 0, y: 0 })
        }}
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
  viewUrl,
  onClose,
}: {
  filename: string
  text: string
  truncated?: boolean
  download?: () => void
  note?: string
  /** 原件地址：HTML 用它在应用内按网页打开，才看得到效果而不是源码 */
  viewUrl?: string
  onClose: () => void
}) => {
  const t = useTranslate()
  /**
   * 查看器地址：点开时现换令牌再拼进去。
   *
   * 不在这里预先拼好——令牌有有效期，预览面板可能开着很久；而且 sandbox iframe
   * 里的请求不带会话 Cookie（安卓 WebView 上会 401「未登录」），只能靠这枚令牌。
   */
  const [viewerUrl, setViewerUrl] = useState<string | null>(null)
  const openViewer = () => {
    if (!viewUrl) return
    void mintViewToken()
      .then((token) => setViewerUrl(withViewToken(viewUrl, token)))
      .catch((cause: unknown) => showToast(cause instanceof Error ? cause.message : String(cause)))
  }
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
          {viewUrl ? (
            <IconButton
              icon={<IconRightUpOutline14 />}
              aria-label={t('previewOpenInApp')}
              tooltip={t('previewOpenInApp')}
              onClick={openViewer}
            />
          ) : null}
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
        {/* data-select-text：壳只在标了这个的区域放行系统复制菜单，
            不标则长按弹出的菜单会被壳立刻 finish（用户 2026-12-15：按钮闪一下就没了） */}
        {note === undefined ? (
          <pre className={styles.text} data-select-text="">
            {text}
          </pre>
        ) : null}
        {note !== undefined ? (
          <div className={styles.body}>
            <div className={styles.note} data-select-text="">
              {note}
            </div>
          </div>
        ) : null}
        {truncated ? (
          <div className={styles.note}>{t('agentFilePreviewTruncated')}</div>
        ) : null}
      </div>
      {viewerUrl ? (
        <ViewerOverlay url={viewerUrl} filename={filename} onClose={() => setViewerUrl(null)} />
      ) : null}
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
        viewUrl={target.viewUrl}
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
      viewUrl={target.viewUrl}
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
