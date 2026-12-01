/**
 * 图片的下载：预览层里那张图也要能拿走（用户 2026-12-01）。
 *
 * 与文本不同，图片的字节不一定在手上：正文里的图只有一个地址（可能是外链、
 * 可能是本服务的资产读取路径）。所以这里先按地址取字节，取不到再退回
 * "让浏览器直接存那个地址"——跨域没开 CORS 时 fetch 会失败，但 <a download>
 * 指向该地址仍能存下来，什么都不做才是最差的结果。
 */
import { triggerDownload } from '../../agent/files.js'

/**
 * 给下载取一个像样的文件名。
 *
 * 顺序：地址末段 → alt → 兜底。前端要的是"存下来能认出来是什么"，
 * 所以宁可退到 alt 拼个 .png，也不要落到一个没有扩展名的名字。
 */
export function imageFileName(src: string, alt: string): string {
  const fallback = 'image.png'

  let fromUrl = ''
  try {
    // 用 URL 解析而不是切字符串：带查询串的地址（?w=800）不能把参数拼进文件名
    const parsed = new URL(src, 'http://localhost')
    fromUrl = parsed.pathname.split('/').filter(Boolean).at(-1) ?? ''
  } catch {
    fromUrl = ''
  }

  if (fromUrl !== '' && fromUrl.includes('.')) return fromUrl

  const fromAlt = alt.trim().replace(/[/\\:*?"<>|]/g, '-')
  if (fromAlt !== '') return `${fromAlt}.png`
  return fromUrl !== '' ? `${fromUrl}.png` : fallback
}

/** 让浏览器自己把地址当文件存下来（拿不到字节时的退路）。 */
const saveByUrl = (src: string, filename: string) => {
  const anchor = document.createElement('a')
  anchor.href = src
  anchor.download = filename
  anchor.rel = 'noopener'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
}

/**
 * 按地址下载一张图。
 *
 * 优先取字节走 Blob：这样文件名由我们决定，跨域开了 CORS 的图也不会被浏览器
 * 改名或直接在新标签里打开。取不到就退回直链下载。
 */
export async function downloadImageByUrl(src: string, alt: string): Promise<void> {
  if (src === '') return
  const filename = imageFileName(src, alt)

  try {
    const response = await fetch(src)
    if (!response.ok) throw new Error(String(response.status))
    const blob = await response.blob()
    const bytes = new Uint8Array(await blob.arrayBuffer())
    triggerDownload({ filename, mimeType: blob.type || 'image/png', bytes })
  } catch {
    saveByUrl(src, filename)
  }
}
