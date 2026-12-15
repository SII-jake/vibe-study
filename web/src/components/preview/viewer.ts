/**
 * 「在应用内打开」的判定：该用 PDF 渲染器还是直接给 iframe。
 *
 * iframe 只对浏览器/WebView 自带的渲染能力有效：HTML、图片、SVG、音视频、纯文本都行；
 * PDF 在桌面浏览器里能看，但 Android WebView 没有内置 PDF 阅读器，只能用 pdf.js 自己画。
 */
export type ViewerKind = 'pdf' | 'frame'

const PDF_EXT = /\.pdf$/i

/** 文件名优先（扩展名最可靠），mime 兜底 */
export const viewerKindOf = (filename: string, mime?: string): ViewerKind => {
  if (PDF_EXT.test(filename.trim())) return 'pdf'
  if ((mime ?? '').toLowerCase() === 'application/pdf') return 'pdf'
  return 'frame'
}
