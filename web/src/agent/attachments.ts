/**
 * 实验区的附件：上传后的资产 → 发消息时的 attachment part → 消息里的呈现。
 *
 * 上游把附件当成消息的 part 传（`parts` 里和 text 并列），不是消息的独立字段；
 * 三个必填是 `type`/`mime`/`url`，`url` 形如 `asset://<id>`。
 */

import { getActiveConn } from './api.js'

/** 上传成功后上游返回的资产信息（`POST /asset`）。 */
export type AgentAsset = { id: string; url: string; mime: string; size: number }

/** 一条待发送的附件：资产 + 用户本地文件名（上游把 filename 存进 part）。 */
export type DraftAttachment = { asset: AgentAsset; filename: string }

/** 发消息时的 part 形态，与上游 `TextPartInput | AttachmentPartInput` 对齐。 */
export type MessagePartInput =
  | { type: 'text'; text: string }
  | { type: 'attachment'; mime: string; url: string; filename?: string }

/**
 * 组装 parts。
 *
 * 文字为空时不留空 text part：上游会把一个空 text 当成一句空话，模型会疑惑
 * "用户什么都没说"。只有附件时 parts 就该只有附件。
 */
export function buildMessageParts(
  text: string,
  attachments: DraftAttachment[],
): MessagePartInput[] {
  const parts: MessagePartInput[] = []
  const trimmed = text.trim()
  if (trimmed !== '') parts.push({ type: 'text', text: trimmed })
  for (const item of attachments) {
    if (!item || !item.asset) continue
    parts.push({
      type: 'attachment',
      mime: item.asset.mime,
      url: item.asset.url,
      ...(item.filename ? { filename: item.filename } : {}),
    })
  }
  return parts
}

/**
 * 把上游的 `asset://` 地址换成本服务的读取路径。
 *
 * `asset://` 不是浏览器认得的协议，直接塞进 <img src> 会加载失败；必须经
 * 转发层的 /api/agent/assets/{id} 取字节（那里会带上服务端 token）。
 */
export function assetUrlToSrc(url: string | undefined | null): string {
  if (typeof url !== 'string' || url === '') return ''
  if (url.startsWith('asset://')) {
    const id = url.slice('asset://'.length).replace(/^\/+/, '')
    // `<img src>` 带不了自定义头：把连接放进查询串，否则永远打到默认后端，
    // 别的后端上的图就成了裂图（用户 2026-12-05）。
    const conn = getActiveConn()
    const suffix = conn === '' ? '' : `?conn=${encodeURIComponent(conn)}`
    return `/api/agent/assets/${encodeURIComponent(id)}${suffix}`
  }
  return url
}

export type AttachmentView = { kind: 'image' | 'file'; filename: string; src: string }

/**
 * 消息里怎么呈现一条附件。
 *
 * 文件名缺失时从 url 末段取——上游的 filename 是可选字段，缺失时不能留空标题。
 */
export function describeAttachment(part: {
  mime?: string
  url?: string
  filename?: string
}): AttachmentView {
  const src = assetUrlToSrc(part.url)
  const fromUrl = (part.url ?? '').split('/').filter(Boolean).at(-1) ?? ''
  const filename = (part.filename ?? '').trim() || fromUrl || '附件'
  const mime = part.mime ?? ''
  return { kind: mime.startsWith('image/') ? 'image' : 'file', filename, src }
}
