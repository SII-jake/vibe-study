/**
 * 工作区文件地址：下载与内嵌查看是两个地址（用户 2026-12-15）。
 *
 * 下载必须带 attachment（否则手机上点下载变成在浏览器里打开一堆乱码），
 * 内嵌查看必须不带（带了 X-Frame-Options: DENY，iframe 与 PDF 渲染器都拿不到内容）。
 */
import { describe, expect, it } from 'vitest'

import { buildFileViewUrl, buildRawFileUrl } from '../web/src/agent/files.js'

const workspace = { id: 'wsp_1', generation: 3 }

describe('原件地址', () => {
  it('默认是下载地址：不带 inline 参数', () => {
    const url = buildRawFileUrl(workspace, 'docs/a.pdf', 'proj1')
    expect(url).toContain('/api/agent/files/raw?')
    expect(url).toContain('path=docs%2Fa.pdf')
    expect(url).not.toContain('inline=1')
  })

  it('查看地址是路径式：HTML 里的相对资源才能按目录解析', () => {
    const url = buildFileViewUrl(workspace, 'docs/a.html', 'proj1')
    // 目录结构原样保留在路径里，兄弟资源请求同一前缀
    expect(url).toBe('/api/agent/files/view/_/proj1/wsp_1/3/docs/a.html')
  })

  it('查看地址里文件名要编码（中文、空格）', () => {
    const url = buildFileViewUrl(workspace, '资料/季度 报告.html', 'proj1')
    expect(url).toContain(encodeURIComponent('资料'))
    expect(url).toContain(encodeURIComponent('季度 报告.html'))
  })

  it('没有工作区就没有地址', () => {
    expect(buildRawFileUrl({ id: '', generation: 0 }, 'a.pdf', 'proj1')).toBeNull()
  })
})
