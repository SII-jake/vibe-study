/**
 * 正文里的文件链接。
 *
 * agent 回"文件给你"时，通常只是在回答里写一个相对路径（如 `[x.md](x.md)`）。
 * 那不是附件 part，浏览器也打不开——相对地址会被拼成 https://x.md。
 * 这里负责识别这种链接，并把它翻译成"读工作区文件"的请求参数。
 */

/** 工作区身份：读文件的三要素之一。 */
export type AgentWorkspaceRef = { id: string; generation: number } | null

export type FileTarget = { kind: 'workspace'; path: string } | { kind: 'external' }

const EXTERNAL = { kind: 'external' } as const

/** 带协议的地址（http:、https:、mailto:、data: 等）一律交给浏览器。 */
const HAS_SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/

/**
 * 判断一段链接是不是"工作区里的相对文件"。
 *
 * 只认相对路径：绝对路径（/etc/passwd）不属于工作区相对引用，页内锚点与协议地址
 * 都该由浏览器处理，不能拦。
 */
export function describeFileTarget(url: string | undefined | null): FileTarget {
  if (typeof url !== 'string') return EXTERNAL
  const trimmed = url.trim()
  if (trimmed === '') return EXTERNAL
  if (trimmed.startsWith('#')) return EXTERNAL
  if (trimmed.startsWith('/')) return EXTERNAL
  if (HAS_SCHEME.test(trimmed)) return EXTERNAL
  return { kind: 'workspace', path: trimmed }
}

/**
 * 组装读文件的查询串。三个参数都是上游必填，缺一个就打不通。
 * 没有工作区时返回 null —— 与其发一个注定失败的请求，不如让调用方直接提示。
 */
export function buildFileQuery(
  workspace: AgentWorkspaceRef,
  path: string,
  scopeID: string,
): string | null {
  if (!workspace || workspace.id === '') return null
  const params = new URLSearchParams({
    scopeID,
    workspaceID: workspace.id,
    // 0 是合法代号，不能因为 falsy 就当成缺省丢掉
    workspaceGeneration: String(workspace.generation),
    path,
  })
  return params.toString()
}

// ---------- 读取结果的解码 ----------

export type FileContent =
  | { kind: 'text'; text: string; mimeType: string; filename: string }
  | { kind: 'image'; base64: string; mimeType: string; filename: string }
  | { kind: 'unsupported'; reason: string }

/** 从路径里取最后一段当文件名；取不到就用调用方给的兜底名。 */
const baseName = (path: unknown, fallback: string): string => {
  if (typeof path !== 'string' || path === '') return fallback
  const name = path.split('/').filter(Boolean).at(-1)
  return name && name !== '' ? name : fallback
}

/**
 * 把 /workspace/files/read 的返回翻译成可展示的内容。
 *
 * 三种 kind 的语义不同：text 直接给正文，image 是 base64，binary 只有"不给看"
 * 的原因——不认识的形状一律落 unsupported，绝不假装成功，否则用户点开会看到
 * 一片空白却不知道是文件坏了还是实现没做。
 */
export function decodeFileResponse(body: unknown, fallbackName: string): FileContent {
  if (typeof body !== 'object' || body === null) {
    return { kind: 'unsupported', reason: 'unknown' }
  }
  const record = body as Record<string, unknown>

  if (record.kind === 'text' && typeof record.content === 'string') {
    return {
      kind: 'text',
      text: record.content,
      mimeType: typeof record.mimeType === 'string' ? record.mimeType : 'text/plain',
      filename: baseName(record.path, fallbackName),
    }
  }

  if (record.kind === 'image' && typeof record.content === 'string') {
    return {
      kind: 'image',
      base64: record.content,
      mimeType: typeof record.mimeType === 'string' ? record.mimeType : 'image/png',
      filename: baseName(record.path, fallbackName),
    }
  }

  if (record.kind === 'binary') {
    return {
      kind: 'unsupported',
      reason:
        typeof record.unsupportedReason === 'string' && record.unsupportedReason !== ''
          ? record.unsupportedReason
          : 'binary',
    }
  }

  return { kind: 'unsupported', reason: 'unknown' }
}

// ---------- 下载载荷 ----------

export type DownloadPayload =
  | { filename: string; mimeType: string; bytes: Uint8Array }
  | { error: string }

/** base64 → 字节。图片走这条，文本按 UTF-8 编码，两者最终都变成同一个 Blob。 */
const decodeBase64 = (value: string): Uint8Array => {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

/**
 * 把读取结果变成可直接下载的字节。
 *
 * 不能只拼 data URL：大文件在手机浏览器上会被长度限制截断，且 Safari 支持不佳。
 * 这里统一出字节，交给调用方建 Blob。
 */
export function toDownloadPayload(content: FileContent): DownloadPayload {
  if (content.kind === 'text') {
    return {
      filename: content.filename,
      mimeType: content.mimeType,
      bytes: new TextEncoder().encode(content.text),
    }
  }
  if (content.kind === 'image') {
    return {
      filename: content.filename,
      mimeType: content.mimeType,
      bytes: decodeBase64(content.base64),
    }
  }
  return { error: content.reason }
}

/**
 * 触发浏览器下载。
 *
 * 只有这一小段碰 DOM：纯逻辑（判断目标、组装参数、解码）都在上面的纯函数里，
 * 便于单测覆盖。用 Blob + <a download> 而非 data URL——后者在手机上受长度限制。
 */
export function triggerDownload(payload: { filename: string; mimeType: string; bytes: Uint8Array }) {
  // 先复制进新数组：bytes 可能是更大 buffer 的视图，且 TS 的 BlobPart 不接受
  // ArrayBufferLike 的视图类型；复制一份既贴合语义也让类型收敛
  const blob = new Blob([new Uint8Array(payload.bytes)], { type: payload.mimeType })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = payload.filename
  anchor.rel = 'noopener'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  // 立刻 revoke 会让部分浏览器取消下载，延后回收
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
