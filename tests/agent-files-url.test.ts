/**
 * 工作区文件地址：下载与内嵌查看是两个地址（用户 2026-12-15）。
 *
 * 下载必须带 attachment（否则手机上点下载变成在浏览器里打开一堆乱码），
 * 内嵌查看必须不带（带了 X-Frame-Options: DENY，iframe 与 PDF 渲染器都拿不到内容）。
 */
import { describe, expect, it } from 'vitest'

import { buildRawFileUrl } from '../web/src/agent/files.js'

const workspace = { id: 'wsp_1', generation: 3 }

describe('原件地址', () => {
  it('默认是下载地址：不带 inline 参数', () => {
    const url = buildRawFileUrl(workspace, 'docs/a.pdf', 'proj1')
    expect(url).toContain('/api/agent/files/raw?')
    expect(url).toContain('path=docs%2Fa.pdf')
    expect(url).not.toContain('inline=1')
  })

  it('inline 时带 inline=1，服务端据此去掉 attachment 头', () => {
    const url = buildRawFileUrl(workspace, 'docs/a.html', 'proj1', { inline: true })
    expect(url).toContain('inline=1')
  })

  it('没有工作区就没有地址', () => {
    expect(buildRawFileUrl({ id: '', generation: 0 }, 'a.pdf', 'proj1')).toBeNull()
  })
})
