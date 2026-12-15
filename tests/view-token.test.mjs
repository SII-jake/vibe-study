/**
 * 查看令牌（用户 2026-12-15：预览报「未登录」）。
 *
 * sandbox iframe 里的文档是不透明来源，安卓 WebView 上它的请求不带会话 Cookie；
 * 改成短期令牌后才不需要依赖 Cookie。
 */
import { describe, expect, it } from 'vitest'

import { createViewTokens } from '../server/view-token.mjs'

describe('查看令牌', () => {
  it('自己签的自己认', () => {
    const tokens = createViewTokens()
    expect(tokens.verify(tokens.mint())).toBe(true)
  })

  it('过期的令牌不认', () => {
    const tokens = createViewTokens(-1)
    expect(tokens.verify(tokens.mint())).toBe(false)
  })

  it('改一个字符就不认（签名覆盖有效期）', () => {
    const tokens = createViewTokens()
    const token = tokens.mint()
    const tampered = token.slice(0, -2) + (token.endsWith('aa') ? 'bb' : 'aa')
    expect(tokens.verify(tampered)).toBe(false)
    // 把有效期改大也无效：签名是对有效期算的
    const [exp, sig] = token.split('.')
    expect(tokens.verify(`${Number(exp) + 60_000}.${sig}`)).toBe(false)
  })

  it('空值、乱码不抛错', () => {
    const tokens = createViewTokens()
    expect(tokens.verify('')).toBe(false)
    expect(tokens.verify('abc')).toBe(false)
    expect(tokens.verify(undefined)).toBe(false)
  })

  it('换一个实例签的令牌不认（密钥随进程）', () => {
    const a = createViewTokens()
    const b = createViewTokens()
    expect(b.verify(a.mint())).toBe(false)
  })
})
