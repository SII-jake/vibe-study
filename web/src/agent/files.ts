/**
 * 正文里的文件链接。
 *
 * agent 回"文件给你"时，通常只是在回答里写一个相对路径（如 `[x.md](x.md)`）。
 * 那不是附件 part，浏览器也打不开——相对地址会被拼成 https://x.md。
 * 这里负责识别这种链接，并把它翻译成"读工作区文件"的请求参数。
 */

import { getActiveConn } from './api.js'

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

/**
 * 原件下载地址：PDF、Word、Excel 这类只能整份拿走。
 *
 * 不能复用上面的读取接口——/workspace/files/read 对二进制只回元数据，
 * 不带字节，拿它当下载地址等于点了没反应。服务端的 files/raw 转发到上游
 * 的 raw 路由，回的是原始字节加 attachment 头。
 */
export function buildRawFileUrl(
  workspace: AgentWorkspaceRef,
  path: string,
  scopeID: string,
): string | null {
  if (!workspace || workspace.id === '') return null
  const params = new URLSearchParams({
    scopeID,
    workspaceID: workspace.id,
    workspaceGeneration: String(workspace.generation),
    path,
  })
  // 下载地址会被原生壳/浏览器直接请求，带不了 X-Study-Conn：把连接放进查询串，
  // 否则多连接下永远打到默认后端，别的后端的文件下不了（用户 2026-12-06）。
  const conn = getActiveConn()
  if (conn !== '') params.set('conn', conn)
  return `/api/agent/files/raw?${params.toString()}`
}

/**
 * 在应用内查看的地址（路径式）。
 *
 * 为什么不是一条 ?path=... 的查询地址：HTML 里写 `<link href="style.css">`、
 * `<img src="./a.png">` 很常见，查询串没有目录语义，这些引用会解析到应用根、
 * 全部 404。路径式地址让相对引用自然落到同一前缀，逐条再走一遍转发。
 *
 * 连接放在路径段里：相对 URL 不继承查询串，放 ?conn= 的话子资源会打到默认后端。
 */
export function buildFileViewUrl(
  workspace: AgentWorkspaceRef,
  path: string,
  scopeID: string,
): string | null {
  if (!workspace || workspace.id === '') return null
  const active = getActiveConn()
  const conn = active === '' ? '_' : active
  const segments = path.split('/').map(encodeURIComponent)
  return [
    '/api/agent/files/view',
    encodeURIComponent(conn),
    encodeURIComponent(scopeID),
    encodeURIComponent(workspace.id),
    String(workspace.generation),
    ...segments,
  ].join('/')
}

/** 把令牌插进查看地址：后端按路径段校验，相对资源会继承同一前缀 */
export const withViewToken = (url: string, token: string): string =>
  url.replace('/files/view/', `/files/view/${encodeURIComponent(token)}/`)

// ---------- 读取结果的解码 ----------

export type FileContent =
  | { kind: 'text'; text: string; mimeType: string; filename: string; truncated: boolean }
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
      // 上游按行数上限截断大文件，只给前若干行。不把这个标记带出来，
      // 用户会以为整个文件就这么长——预览必须能说明"只显示了开头"。
      truncated: record.truncated === true,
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

// ---------- 手机壳下载通道 ----------

/**
 * 壳注入的下载桥（android/.../MainActivity.java 的 DownloadBridge）。
 *
 * 为什么要它：Android WebView 不自行处理下载——没有 setDownloadListener 时
 * `<a download>` 的 download 属性被忽略，blob:/data: 也不落盘，点击既不报错
 * 也没有任何动作。桌面浏览器会自己处理，所以同一套代码"桌面上好、手机上点了没反应"。
 *
 * 分块而不是一次传整个文件：跨桥的字符串要过 JS↔Java 的序列化，
 * 几十 MB 的 PDF 一次性塞过去会让 WebView 主线程卡死甚至 OOM。
 */
type NativeDownloadBridge = {
  saveUrl(url: string, filename: string): boolean
  beginSave(filename: string, mimeType: string): string
  appendSave(token: string, base64: string): boolean
  finishSave(token: string): boolean
  cancelSave(token: string): void
}

declare global {
  interface Window {
    VibeDownload?: NativeDownloadBridge
  }
}

/** 每块字节数。base64 后约 341KB，留在跨桥序列化的安全范围内。 */
const NATIVE_CHUNK_BYTES = 256 * 1024

/** 取下载桥；纯浏览器环境返回 null，调用方走既有锚点路径。 */
const nativeDownloadBridge = (): NativeDownloadBridge | null => {
  if (typeof window === 'undefined') return null
  const bridge = window.VibeDownload
  return bridge && typeof bridge.saveUrl === 'function' ? bridge : null
}

/** 字节 → base64。按 8KB 步长拼二进制串，避免 apply 参数过多导致栈溢出。 */
const bytesToBase64 = (bytes: Uint8Array): string => {
  let binary = ''
  const step = 8192
  for (let offset = 0; offset < bytes.length; offset += step) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + step))
  }
  return btoa(binary)
}

/**
 * 让壳把字节写成文件。
 *
 * @returns 是否已交给壳并成功落盘；false 表示调用方应退回锚点下载
 */
const saveBytesNative = (filename: string, mimeType: string, bytes: Uint8Array): boolean => {
  const bridge = nativeDownloadBridge()
  if (!bridge) return false
  let token = ''
  try {
    token = bridge.beginSave(filename, mimeType)
    if (token === '') return false
    for (let offset = 0; offset < bytes.length; offset += NATIVE_CHUNK_BYTES) {
      const chunk = bytes.subarray(offset, offset + NATIVE_CHUNK_BYTES)
      if (!bridge.appendSave(token, bytesToBase64(chunk))) {
        bridge.cancelSave(token)
        return false
      }
    }
    return bridge.finishSave(token)
  } catch {
    if (token !== '') bridge.cancelSave(token)
    return false
  }
}

/**
 * 让壳按地址取字节并存盘。原生取字节带着 WebView 的登录 Cookie，
 * 也不受 CORS 限制，所以跨域图同样能落盘。
 *
 * 走这条路而不是"页面 fetch 成字节再搬过桥"：几十 MB 的图搬两遍纯属浪费。
 *
 * @returns 是否已交给壳；false 表示调用方应退回锚点路径
 */
export const nativeDownloadByUrl = (src: string, filename: string): boolean => {
  if (src === '') return false
  const bridge = nativeDownloadBridge()
  if (!bridge) return false
  // blob:/data: 原生侧取不到，得由页面读成字节再走分块桥
  if (src.startsWith('blob:') || src.startsWith('data:')) return false
  try {
    // 原生按绝对地址取字节：WebView 里的相对地址没有可解析的基准
    return bridge.saveUrl(new URL(src, window.location.href).href, filename)
  } catch {
    return false
  }
}

// ---------- 应用内预览 ----------

/**
 * 预览用的内容形状。
 *
 * 与 FileContent 分开：那边是"读回来的原始结果"，这边是"能直接塞进界面的东西"。
 * 图片在这一步就拼成 data URL——预览层不该关心 base64 怎么还原。
 */
export type FilePreviewContent =
  | { kind: 'text'; filename: string; text: string; truncated: boolean }
  | { kind: 'image'; filename: string; src: string }
  | { kind: 'unsupported'; reason: string }

/**
 * 读取结果 → 可预览内容。
 *
 * 读不了的类型原样透传成 unsupported，绝不降级成"空文件"：用户点开看到一片
 * 空白，会分不清是文件坏了还是实现没做。
 */
export function toPreview(content: FileContent): FilePreviewContent {
  if (content.kind === 'text') {
    return {
      kind: 'text',
      filename: content.filename,
      text: content.text,
      truncated: content.truncated,
    }
  }
  if (content.kind === 'image') {
    return {
      kind: 'image',
      filename: content.filename,
      src: `data:${content.mimeType};base64,${content.base64}`,
    }
  }
  return { kind: 'unsupported', reason: content.reason }
}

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
  // 手机壳优先：WebView 不落盘，必须交给原生写
  if (saveBytesNative(payload.filename, payload.mimeType, payload.bytes)) return
  // 先复制进新数组：bytes 可能是更大 buffer 的视图，且 TS 的 BlobPart 不接受
  // ArrayBufferLike 的视图类型；复制一份既贴合语义也让类型收敛
  const blob = new Blob([new Uint8Array(payload.bytes)], { type: payload.mimeType })
  const url = URL.createObjectURL(blob)
  anchorDownload(url, payload.filename)
  // 立刻 revoke 会让部分浏览器取消下载，延后回收
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/**
 * 让浏览器把某个地址当文件存下来。
 *
 * 与上面的 triggerDownload 是两条路：那边字节在我们手上（建 Blob 自己命名），
 * 这边只有一个地址，字节交给浏览器去取。用在两处：跨域取不到字节时的退路，
 * 以及工作区原件（raw 地址本身就带 attachment 头，不必再取一遍）。
 */
export function downloadByUrl(src: string, filename: string): void {
  if (src === '') return
  // blob:/data: 原生侧取不到，先由页面读成字节再走分块桥
  if (nativeDownloadBridge() && (src.startsWith('blob:') || src.startsWith('data:'))) {
    void fetch(src)
      .then((response) => (response.ok ? response.blob() : Promise.reject(new Error())))
      .then(async (blob) => {
        const bytes = new Uint8Array(await blob.arrayBuffer())
        if (!saveBytesNative(filename, blob.type || 'application/octet-stream', bytes)) {
          anchorDownload(src, filename)
        }
      })
      .catch(() => anchorDownload(src, filename))
    return
  }
  if (nativeDownloadByUrl(src, filename)) return
  anchorDownload(src, filename)
}

/** 页面侧唯一的锚点下载出口，原生桥不在或失败时兜底。 */
const anchorDownload = (href: string, filename: string) => {
  const anchor = document.createElement('a')
  anchor.href = href
  anchor.download = filename
  anchor.rel = 'noopener'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
}
