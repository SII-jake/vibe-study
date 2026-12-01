/**
 * 把"已经拿到的东西"或"只有地址的东西"翻译成预览层能显示的目标。
 *
 * 两个入口来源不同：
 * - 工作区文件：上游回了结构化内容（text / image / binary），走 content 那条；
 * - 上传的附件与资产：手上只有一个地址，要按 mime 与扩展名判断能不能当文本读。
 */
import {
  toPreview,
  toDownloadPayload,
  triggerDownload,
  type FileContent,
} from '../../agent/files.js'
import { translate } from '../../i18n/index.js'
import { openPreview } from './previewState.js'

/**
 * 取扩展名（小写、不含点）。
 *
 * 不复用 services/attachments 里的同功能函数：那个模块顶层会读构建期注入的
 * __API_ORIGIN__，把它拖进预览链会让纯渲染测试在加载阶段就炸（jsdom 里没有
 * 这个全局，实测 5 个测试文件直接 Invalid）。取扩展名是纯字符串处理，
 * 不值得付那个代价。
 */
const extOf = (name: string): string => {
  const index = name.lastIndexOf('.')
  return index > 0 && index < name.length - 1 ? name.slice(index + 1).toLowerCase() : ''
}

/** 让浏览器把某个地址当文件存下来（附件没有字节，只能交给浏览器自己取）。 */
const downloadByUrl = (src: string, filename: string) => {
  const anchor = document.createElement('a')
  anchor.href = src
  anchor.download = filename
  anchor.rel = 'noopener'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
}

/**
 * 工作区文件：内容已在手上，直接开预览；下载走同一条解码路径，不重复请求。
 *
 * rawUrl 用在两种情况下，都是因为手上这份内容不等于原件：
 * - 二进制（PDF、Word、Excel）：读取接口只回元数据，不带字节，
 *   不指向原件就是"按钮在、点下去什么都不发生"；
 * - 被截断的大文本：手上只是开头，拿它编码会存出一个静默残缺的文件——
 *   比看不到更坏，用户会以为拿到了全部。
 */
export function openPreviewFromContent(
  content: FileContent,
  fallbackName: string,
  rawUrl?: string | null,
): void {
  const preview = toPreview(content)
  const fromBytes = () => {
    const payload = toDownloadPayload(content)
    if (!('error' in payload)) triggerDownload(payload)
  }
  const fromRaw = rawUrl ? () => downloadByUrl(rawUrl, fallbackName) : null

  if (preview.kind === 'text') {
    openPreview({
      kind: 'text',
      filename: preview.filename,
      text: preview.text,
      truncated: preview.truncated,
      // 截断的那份不能当成品交出去；拿不到原件宁可先不给下载
      download: preview.truncated ? (fromRaw ?? undefined) : fromBytes,
    })
    return
  }
  if (preview.kind === 'image') {
    openPreview({ kind: 'image', src: preview.src, alt: preview.filename, download: fromBytes })
    return
  }
  // 看不了的类型：说人话（上游的英文原因只有开发者看得懂），能拿到原件就走原件
  openPreview({
    kind: 'unsupported',
    filename: fallbackName,
    note: translate('agentFilePreviewBinaryHint'),
    // 没有原件就没有可下载的东西：给个死按钮比不给更让人困惑
    download: fromRaw ?? undefined,
  })
}

/** 当文本读的扩展名。代码、配置、数据表都算——用户要的是"能看"，不是"只认 md"。 */
const TEXT_EXTS = new Set([
  'txt', 'md', 'markdown', 'json', 'jsonl', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf',
  'csv', 'tsv', 'log', 'xml', 'html', 'htm', 'css', 'js', 'jsx', 'ts', 'tsx', 'py',
  'sh', 'bash', 'rb', 'go', 'rs', 'java', 'c', 'h', 'cpp', 'sql',
])

/** mime 优先，其次扩展名。mime 常为空串（导入的历史附件），所以两条都要看。 */
export const isTextLike = (mime: string, filename: string): boolean => {
  if (mime.startsWith('text/')) return true
  if (mime === 'application/json' || mime === 'application/xml') return true
  return TEXT_EXTS.has(extOf(filename))
}

/**
 * 附件 / 资产：只有地址。
 *
 * 图片直接交给预览层（地址本身就能给 <img>）；文本取回后摊开；其余如实说明
 * 看不了，但仍给下载入口——至少能让用户拿走原件。
 */
export async function openPreviewFromUrl(
  src: string,
  filename: string,
  mime: string,
): Promise<void> {
  if (src === '') return

  if (mime.startsWith('image/')) {
    openPreview({ kind: 'image', src, alt: filename, download: () => downloadByUrl(src, filename) })
    return
  }

  if (!isTextLike(mime, filename)) {
    openPreview({
      kind: 'unsupported',
      filename,
      note: translate('agentFilePreviewBinaryHint'),
      download: () => downloadByUrl(src, filename),
    })
    return
  }

  try {
    const response = await fetch(src)
    if (!response.ok) throw new Error(String(response.status))
    const text = await response.text()
    openPreview({
      kind: 'text',
      filename,
      text,
      download: () => downloadByUrl(src, filename),
    })
  } catch {
    // 读不回来也别让人空手：降级成"看不了但能下载"
    openPreview({
      kind: 'unsupported',
      filename,
      note: translate('agentFilePreviewBinaryHint'),
      download: () => downloadByUrl(src, filename),
    })
  }
}
