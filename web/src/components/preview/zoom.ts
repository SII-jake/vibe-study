/**
 * 图片预览的缩放/平移数学（用户 2026-12-14：手机端要能两指捏合放大缩小）。
 *
 * 坐标口径：偏移 (x, y) 相对「内容在可视区居中」的位置，单位 px；
 * scale 是相对「适应屏幕」的倍数，1 就是整张图刚好放得下。
 *
 * 三条硬约束：
 * 1. 捏合时手指中点下的内容不许动（否则放大后想看的部位立刻跑出屏幕）；
 * 2. 放大后能拖，但边缘不能被拖离可视区；
 * 3. 缩回 1 自动归位（偏移清零），不留下歪掉的图。
 */

export type ZoomState = { scale: number; x: number; y: number }
export type Size = { width: number; height: number }

export const MIN_SCALE = 1
export const MAX_SCALE = 5
/** 适应屏幕：不缩放、不偏移 */
export const IDENTITY_ZOOM: ZoomState = { scale: 1, x: 0, y: 0 }

/**
 * 夹住缩放系数。maxScale 默认 MAX_SCALE；1:1 原尺寸可能本来就超过 5 倍
 * （大图在窄屏上），调用方按内容抬高上限，免得点一下原尺寸又被夹回去。
 */
export const clampScale = (scale: number, maxScale: number = MAX_SCALE) =>
  Number.isFinite(scale) ? Math.min(maxScale, Math.max(MIN_SCALE, scale)) : MIN_SCALE

/** contain 后的显示尺寸（与 CSS object-fit: contain 同算法） */
export const containSize = (natural: Size, viewport: Size): Size => {
  if (natural.width <= 0 || natural.height <= 0) return { width: 0, height: 0 }
  if (viewport.width <= 0 || viewport.height <= 0) return { width: 0, height: 0 }
  const ratio = Math.min(viewport.width / natural.width, viewport.height / natural.height)
  return { width: natural.width * ratio, height: natural.height * ratio }
}

/** 该缩放下的最大可拖距离（内容比可视区小就不许拖那一维） */
export const panBounds = (zoom: ZoomState, viewport: Size, content: Size) => ({
  x: Math.max(0, (content.width * zoom.scale - viewport.width) / 2),
  y: Math.max(0, (content.height * zoom.scale - viewport.height) / 2),
})

/** 夹住缩放与偏移；scale 回到 1 时偏移一并归零 */
export const clampZoom = (
  zoom: ZoomState,
  viewport: Size,
  content: Size,
  maxScale: number = MAX_SCALE,
): ZoomState => {
  const scale = clampScale(zoom.scale, maxScale)
  if (scale <= MIN_SCALE) return IDENTITY_ZOOM
  const bounds = panBounds({ ...zoom, scale }, viewport, content)
  const limit = (value: number, max: number) =>
    Number.isFinite(value) ? Math.min(max, Math.max(-max, value)) : 0
  const x = limit(zoom.x, bounds.x)
  const y = limit(zoom.y, bounds.y)
  if (scale === zoom.scale && x === zoom.x && y === zoom.y) return zoom
  return { scale, x, y }
}

/** 两指捏合的缩放倍数：按起始距离等比换算 */
export const pinchScale = (
  startScale: number,
  startDistance: number,
  distance: number,
  maxScale: number = MAX_SCALE,
) => {
  if (startDistance <= 0 || distance <= 0) return clampScale(startScale, maxScale)
  return clampScale(startScale * (distance / startDistance), maxScale)
}

/**
 * 以某个点为锚点缩放到 nextScale。
 *
 * anchor 相对可视区中心；(anchor - offset) / scale 就是该点下的内容坐标，
 * 让它保持不变即得新偏移。
 */
export const zoomAt = (
  zoom: ZoomState,
  nextScale: number,
  anchor: { x: number; y: number },
  viewport: Size,
  content: Size,
  maxScale: number = MAX_SCALE,
): ZoomState => {
  const scale = clampScale(nextScale, maxScale)
  if (scale <= MIN_SCALE) return IDENTITY_ZOOM
  const current = clampScale(zoom.scale, maxScale)
  const x = anchor.x - ((anchor.x - zoom.x) / current) * scale
  const y = anchor.y - ((anchor.y - zoom.y) / current) * scale
  return clampZoom({ scale, x, y }, viewport, content, maxScale)
}

/** 按手指位移平移（只在放大后有效，边界由 clampZoom 夹住） */
export const panBy = (
  zoom: ZoomState,
  dx: number,
  dy: number,
  viewport: Size,
  content: Size,
  maxScale: number = MAX_SCALE,
): ZoomState => {
  if (zoom.scale <= MIN_SCALE) return IDENTITY_ZOOM
  return clampZoom({ scale: zoom.scale, x: zoom.x + dx, y: zoom.y + dy }, viewport, content, maxScale)
}
