import { describe, expect, it } from 'vitest'

import {
  describeFileTarget,
  buildFileQuery,
  decodeFileResponse,
  toDownloadPayload,
} from '../web/src/agent/files'

describe('相对文件链接的识别', () => {
  it('正文里的相对路径算文件目标', () => {
    expect(describeFileTarget('redesign-draft.md')).toEqual({ kind: 'workspace', path: 'redesign-draft.md' })
    expect(describeFileTarget('./docs/a.md')).toEqual({ kind: 'workspace', path: './docs/a.md' })
    expect(describeFileTarget('src/x.png')).toEqual({ kind: 'workspace', path: 'src/x.png' })
  })

  it('外链、邮件、页内锚点、协议地址都不拦（交给浏览器）', () => {
    for (const url of [
      'https://example.com/a.md',
      'http://example.com',
      'mailto:a@b.com',
      '#section',
      'data:text/plain,hi',
    ]) {
      expect(describeFileTarget(url), url).toEqual({ kind: 'external' })
    }
  })

  it('绝对路径不当文件目标：那不是工作区相对路径', () => {
    expect(describeFileTarget('/etc/passwd')).toEqual({ kind: 'external' })
  })

  it('空串与非串不认', () => {
    expect(describeFileTarget('')).toEqual({ kind: 'external' })
    expect(describeFileTarget(undefined as unknown as string)).toEqual({ kind: 'external' })
  })
})

describe('文件读取的查询串', () => {
  const workspace = { id: 'wsp_1', generation: 3 }

  it('三个必填参数齐全', () => {
    const query = buildFileQuery(workspace, 'docs/a.md', 'proj1')
    expect(query).toBe(
      'scopeID=proj1&workspaceID=wsp_1&workspaceGeneration=3&path=docs%2Fa.md',
    )
  })

  it('没有工作区时返回 null，不发出注定失败的请求', () => {
    expect(buildFileQuery(null, 'a.md', 'proj1')).toBeNull()
  })

  it('generation 为 0 也要带上（0 是合法值，不能被当成缺省）', () => {
    const query = buildFileQuery({ id: 'wsp_1', generation: 0 }, 'a.md', 'proj1')
    expect(query).toContain('workspaceGeneration=0')
  })
})

describe('文件读取结果的解码', () => {
  it('文本文件取出正文与文件名', () => {
    const result = decodeFileResponse(
      { kind: 'text', content: '# 标题', mimeType: 'text/markdown', path: 'docs/a.md' },
      'fallback.md',
    )
    expect(result).toEqual({
      kind: 'text',
      text: '# 标题',
      mimeType: 'text/markdown',
      filename: 'a.md',
      truncated: false,
    })
  })

  it('图片按 base64 取出', () => {
    const result = decodeFileResponse(
      { kind: 'image', content: 'aGk=', mimeType: 'image/png', path: 'x/y.png' },
      'f.png',
    )
    expect(result).toEqual({ kind: 'image', base64: 'aGk=', mimeType: 'image/png', filename: 'y.png' })
  })

  it('二进制不可预览时把原因带出来，不假装成功', () => {
    const result = decodeFileResponse(
      { kind: 'binary', totalBytes: 10, unsupportedReason: 'too large' },
      'a.bin',
    )
    expect(result).toEqual({ kind: 'unsupported', reason: 'too large' })
  })

  it('缺 path 时退回调用方给的名字', () => {
    const result = decodeFileResponse({ kind: 'text', content: 'x' }, 'fallback.md')
    expect(result.kind === 'text' && result.filename).toBe('fallback.md')
  })

  it('形状不认识时按 unsupported 处理，不抛异常', () => {
    expect(decodeFileResponse(null, 'a.md').kind).toBe('unsupported')
    expect(decodeFileResponse({ kind: 'weird' }, 'a.md').kind).toBe('unsupported')
  })
})

describe('下载载荷', () => {
  it('文本按 UTF-8 编码，文件名与类型保留', () => {
    const payload = toDownloadPayload({
      kind: 'text',
      text: '中文内容',
      mimeType: 'text/markdown',
      filename: 'a.md',
    })
    expect(payload.error).toBeUndefined()
    expect(payload).toMatchObject({ filename: 'a.md', mimeType: 'text/markdown' })
    if ('bytes' in payload) {
      expect(new TextDecoder().decode(payload.bytes)).toBe('中文内容')
    }
  })

  it('图片按 base64 还原成字节', () => {
    const payload = toDownloadPayload({
      kind: 'image',
      base64: 'aGk=',
      mimeType: 'image/png',
      filename: 'y.png',
    })
    if ('bytes' in payload) {
      expect(new TextDecoder().decode(payload.bytes)).toBe('hi')
    }
  })

  it('不可读的文件给出错误，而不是产出空文件', () => {
    const payload = toDownloadPayload({ kind: 'unsupported', reason: 'too large' })
    expect(payload).toEqual({ error: 'too large' })
  })
})
