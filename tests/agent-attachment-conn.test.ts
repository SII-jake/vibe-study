// @vitest-environment jsdom
/**
 * 图片地址要带上连接（用户 2026-12-05）。
 *
 * 现场：切到 GPU4090 后，消息里的图全是裂图。图片是 `<img src="/api/agent/assets/x">`
 * 由浏览器直接请求的，带不了 X-Study-Conn 自定义头——于是永远打到默认连接，
 * 别的后端上的资产自然取不到。把连接放进查询串，代理再按 `?conn=` 选后端。
 */
import { describe, expect, it } from 'vitest'

import { setActiveConn } from '../web/src/agent/api.js'
import { assetUrlToSrc } from '../web/src/agent/attachments.js'

describe('图片地址的连接参数', () => {
  it('选中非默认连接时带 ?conn=', () => {
    setActiveConn('gpu4090')
    expect(assetUrlToSrc('asset://a b.png')).toBe('/api/agent/assets/a%20b.png?conn=gpu4090')
    setActiveConn('')
  })

  it('默认连接不带参数', () => {
    setActiveConn('')
    expect(assetUrlToSrc('asset://a.png')).toBe('/api/agent/assets/a.png')
  })
})