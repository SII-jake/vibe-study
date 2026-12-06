// @vitest-environment jsdom
/**
 * 工作区文件下载地址要带连接（用户 2026-12-06）。
 *
 * 现场：GPU4090 会话里的视频，手机上下载不了。下载地址
 * `/api/agent/files/raw?...` 由原生壳/浏览器直接请求，带不了 X-Study-Conn，
 * 于是永远打到默认连接——那个文件在 GPU4090 上，返回 404。
 *
 * 与图片（asset://）同一类问题，修法也一样：把连接放进查询串。
 */
import { describe, expect, it } from 'vitest'

import { setActiveConn } from '../web/src/agent/api.js'
import { buildRawFileUrl } from '../web/src/agent/files.js'

const workspace = { id: 'wsp_x', generation: 3 }

describe('工作区文件下载地址的连接参数', () => {
  it('选中非默认连接时带 conn', () => {
    setActiveConn('gpu4090')
    expect(buildRawFileUrl(workspace, 'a.mp4', 'proj1')).toBe(
      '/api/agent/files/raw?scopeID=proj1&workspaceID=wsp_x&workspaceGeneration=3&path=a.mp4&conn=gpu4090',
    )
    setActiveConn('')
  })

  it('默认连接不带参数', () => {
    setActiveConn('')
    expect(buildRawFileUrl(workspace, 'a.mp4', 'proj1')).toBe(
      '/api/agent/files/raw?scopeID=proj1&workspaceID=wsp_x&workspaceGeneration=3&path=a.mp4',
    )
  })
})