import type { Image, Link as LinkNode } from 'mdast'
import { memo, type ReactNode } from 'react'
import { assetUrlToSrc } from '../../agent/attachments.js'
import { describeFileTarget } from '../../agent/files.js'
import { openPreview } from '../preview/previewState.js'
import { openPreviewFromUrl } from '../preview/fromFile.js'
import { useFileLink } from './fileLinkContext.js'

const sanitizeUrl = (url: string) => {
  // 如果URL没有协议，添加默认的https协议
  if (url && !url.match(/^[a-zA-Z]+:\/\//) && !url.startsWith('mailto:')) {
    url = `https://${url}`
  }

  try {
    const parsedUrl = new URL(url)
    if (['http:', 'https:', 'mailto:'].includes(parsedUrl.protocol)) {
      return parsedUrl.toString()
    }
    return undefined
  } catch {
    return undefined
  }
}


/** 资产链接的扩展名 → mime。图片要按图片预览，其余交给按扩展名判文本的逻辑。 */
const IMAGE_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
}

/** 从 ReactNode 里取纯文本（链接文字常是纯字符串，够用即可）。 */
const textOf = (children: ReactNode): string => {
  if (typeof children === 'string') return children
  if (typeof children === 'number') return String(children)
  if (Array.isArray(children)) return children.map(textOf).join('')
  return ''
}

/**
 * 资产链接的展示文件名。
 *
 * 优先用链接文字：`asset://<id>.md` 的末段是哈希，存下来认不出是什么。
 * 但扩展名必须保留——预览层靠它判断能不能当文本读。
 */
const assetFileName = (url: string, title: string | null | undefined, named: string) => {
  const fallback = url.split('/').filter(Boolean).pop() ?? 'asset'
  const ext = fallback.includes('.') ? fallback.slice(fallback.lastIndexOf('.')) : ''
  // title 是 markdown 里 []() 的标题属性，比链接文字更明确的文件名
  const name = (title ?? '').trim() || named.trim()
  if (name === '') return fallback
  return name.includes('.') ? name : `${name}${ext}`
}

/** 链接文字优先取 mdast 节点自己的 text：React children 不一定还原成纯文本。 */
const linkText = (node: LinkNode): string =>
  (node.children ?? [])
    .map((child) => ('value' in child && typeof child.value === 'string' ? child.value : ''))
    .join('')

const assetMime = (filename: string): string => {
  const ext = filename.split('.').pop()?.toLowerCase() ?? ''
  return IMAGE_MIME[ext] ?? ''
}

export const Link = memo(function Link({
  node,
  children,
}: {
  node: LinkNode
  children: ReactNode
}) {
  // 页内锚点显示链接文字。
  if (node.url.startsWith('#')) {
    return children
  }

  // 邮件地址显示链接文字。
  if (node.url.startsWith('mailto:')) {
    return children
  }

  // 资产文件（agent 上传或生成的附件）：asset:// 不是浏览器认得的协议，
  // sanitizeUrl 会把它清成 undefined，渲染出一个 href 为空的 <a>——点了毫无反应
  // （用户 2026-12-03：Markdown 文件既不能看也不能存）。交给全局预览层，
  // 与图片同一套体验：全屏、可返回、预览里有下载按钮。
  if (node.url.startsWith('asset://')) {
    const src = assetUrlToSrc(node.url)
    const filename = assetFileName(node.url, node.title, linkText(node))
    return (
      <button
        type="button"
        className="ds-file-link"
        title={node.title || filename}
        onClick={() => void openPreviewFromUrl(src, filename, assetMime(filename))}
      >
        {children}
      </button>
    )
  }

  // 相对路径在实验区指向宿主工作区的真实文件，浏览器打不开（会被拼成
  // https://x.md）。注入处理者时改成回调；未注入（聊天视图）保持原行为。
  const fileLink = useFileLink()
  const target = describeFileTarget(node.url)
  if (fileLink && target.kind === 'workspace') {
    return (
      <button
        type="button"
        className="ds-file-link"
        title={node.title || target.path}
        onClick={() => fileLink(target.path)}
      >
        {children}
      </button>
    )
  }

  // URL 解析失败时 href 为空，链接文字仍可显示。
  const href = sanitizeUrl(node.url)

  return (
    <a href={href} title={node.title || undefined} target="_blank" rel="noreferrer">
      {children}
    </a>
  )
})

/**
 * Markdown 图片一律渲染成真图片，点开看大图（用户 2026-12-01：所有图片都要能预览）。
 *
 * 原先这里把图片降级成链接：`asset://` 被 sanitizeUrl 清成 undefined，于是连一行字
 * 都没有（"生成了一张图但手机端根本看不到"）；http 图片虽然显示成链接，点开却跳出
 * 应用。两种表现都不符合"图片就该能看"。
 *
 * 现在统一成 <img>：资产图换成本服务的读取路径，其余照原地址渲染。点击交给全局
 * 预览层，聊天视图与实验区行为一致。
 */
export function ImageAsLink({ node }: { node: Image }) {
  const src = node.url.startsWith('asset://')
    ? assetUrlToSrc(node.url)
    : (sanitizeUrl(node.url) ?? node.url)
  // 取不到可用地址时不渲染空 <img>：宁可什么都不显示，也不要一个破图占位
  if (src === '') return null
  const alt = node.alt ?? ''

  return (
    <img
      className="ds-markdown-image"
      src={src}
      alt={alt}
      loading="lazy"
      role="button"
      tabIndex={0}
      onClick={() => openPreview({ kind: 'image', src, alt })}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          openPreview({ kind: 'image', src, alt })
        }
      }}
    />
  )
}
