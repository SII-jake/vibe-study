/**
 * 在应用内查看文件的短期令牌。
 *
 * 为什么不能只靠会话 Cookie：查看页是 sandbox iframe（不给 allow-same-origin，
 * 免得文件里的脚本碰到应用存储），文档成了不透明来源；安卓 WebView 上这类请求
 * 不带会话 Cookie，登录门卫直接回 401「未登录」——用户 2026-12-15 真机报的错。
 * pdf.js 拉原件同理（默认不带凭据）。
 *
 * 所以改由应用（已登录）换一枚短期令牌，放进查看地址的路径段：相对资源继承同一
 * 前缀，子请求天然带着它，不再依赖 Cookie 是否随不透明来源发出。
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

const DEFAULT_TTL_MS = 30 * 60_000

export function createViewTokens(ttlMs = DEFAULT_TTL_MS) {
  // 每次启动换密钥：旧链接自然失效，不需要额外的吊销表
  const secret = randomBytes(32)
  const sign = (exp) => createHmac('sha256', secret).update(String(exp)).digest('base64url')

  return {
    mint() {
      const exp = Date.now() + ttlMs
      return `${exp}.${sign(exp)}`
    },
    verify(token) {
      const raw = String(token ?? '')
      const dot = raw.indexOf('.')
      if (dot <= 0 || dot === raw.length - 1) return false
      const exp = Number(raw.slice(0, dot))
      if (!Number.isFinite(exp) || exp < Date.now()) return false
      const given = Buffer.from(raw.slice(dot + 1))
      const expected = Buffer.from(sign(exp))
      return given.length === expected.length && timingSafeEqual(given, expected)
    },
  }
}
