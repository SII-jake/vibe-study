/**
 * 实验区上传附件。
 *
 * 用户口径：能在对话里传一张图片。两条链路要成立——上传走 /asset（multipart），
 * 发消息时把附件作为 attachment part 带进 parts 数组。
 */
import { describe, expect, it } from 'vitest'

import { buildMessageParts, assetUrlToSrc, describeAttachment } from '../web/src/agent/attachments'

describe('把已上传资产组装成 attachment part', () => {
  const asset = { id: '3c6ed5fc.png', url: 'asset://3c6ed5fc.png', mime: 'image/png', size: 14 }

  it('只带上游必填的三项（type/mime/url）与文件名', () => {
    const parts = buildMessageParts('看这张图', [
      { asset, filename: 'shot.png' },
    ])
    expect(parts).toEqual([
      { type: 'text', text: '看这张图' },
      { type: 'attachment', mime: 'image/png', url: 'asset://3c6ed5fc.png', filename: 'shot.png' },
    ])
  })

  it('只有附件没有文字时不留空 text part（空 part 会被上游当成一句空话）', () => {
    const parts = buildMessageParts('   ', [{ asset, filename: 'a.png' }])
    expect(parts).toEqual([
      { type: 'attachment', mime: 'image/png', url: 'asset://3c6ed5fc.png', filename: 'a.png' },
    ])
  })

  it('没有附件时就只有文字', () => {
    expect(buildMessageParts('你好', [])).toEqual([{ type: 'text', text: '你好' }])
  })

  it('附件列表为空的下标不该出现在结果里', () => {
    expect(buildMessageParts('你好', [null, undefined] as never)).toHaveLength(1)
  })
})

describe('附件地址转可访问 src', () => {
  it('asset:// 走代理读取端点', () => {
    expect(assetUrlToSrc('asset://abc.png')).toBe('/api/agent/assets/abc.png')
  })

  it('http/https 原样返回', () => {
    expect(assetUrlToSrc('https://x/y.png')).toBe('https://x/y.png')
  })

  it('不是字符串时返回空串，不抛', () => {
    expect(assetUrlToSrc(undefined as unknown as string)).toBe('')
  })
})

describe('附件在消息里的呈现信息', () => {
  it('图片按图片呈现，并给出可读文件名', () => {
    const d = describeAttachment({ type: 'attachment', mime: 'image/png', url: 'asset://a.png', filename: '' })
    expect(d).toEqual({ kind: 'image', filename: 'a.png', src: '/api/agent/assets/a.png' })
  })

  it('非图片按文件呈现', () => {
    const d = describeAttachment({ type: 'attachment', mime: 'application/pdf', url: 'asset://d.pdf', filename: 'd.pdf' })
    expect(d).toEqual({ kind: 'file', filename: 'd.pdf', src: '/api/agent/assets/d.pdf' })
  })
})
