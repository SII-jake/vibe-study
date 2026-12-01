// @vitest-environment jsdom
/**
 * 下载出口要认手机壳（用户 2026-12-01：「手机端还有问题」）。
 *
 * Android WebView 不自行处理下载：没有 setDownloadListener 时，<a download> 的
 * download 属性被忽略，blob:/data: 地址不落盘，点击既不报错也不产生任何动作。
 * 桌面浏览器会自己处理，所以同一套代码桌面上好、手机上"点了没反应"。
 *
 * 壳因此注入 VibeDownload 桥，由原生侧落盘并给反馈。这里钉住：
 * 有桥就走桥（且不再走 anchor），没桥保持既有 <a download> 行为，
 * 桥报失败要退回 anchor 而不是静默丢。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { triggerDownload, downloadByUrl } = await import('../web/src/agent/files')
const { downloadImageByUrl } = await import('../web/src/components/preview/imageDownload.js')

/** 记录 anchor 点击次数与地址：浏览器路径的观测点。 */
const watchAnchors = () => {
  const clicks: string[] = []
  const realClick = HTMLAnchorElement.prototype.click
  const realCreate = URL.createObjectURL
  const realRevoke = URL.revokeObjectURL
  URL.createObjectURL = () => 'blob:stub'
  URL.revokeObjectURL = () => {}
  HTMLAnchorElement.prototype.click = function () {
    clicks.push(`${this.download}|${this.href}`)
  }
  return {
    clicks,
    restore: () => {
      HTMLAnchorElement.prototype.click = realClick
      URL.createObjectURL = realCreate
      URL.revokeObjectURL = realRevoke
    },
  }
}

type BridgeCall =
  | { kind: 'saveUrl'; url: string; filename: string }
  | { kind: 'begin'; token: string; filename: string; mimeType: string }
  | { kind: 'append'; token: string; base64: string }
  | { kind: 'finish'; token: string }

/** 假桥：按调用顺序记录，便于断言分块拼回的字节。 */
const installBridge = (opts: { accept?: boolean } = {}) => {
  const calls: BridgeCall[] = []
  let seq = 0
  const windows = new Map<string, string[]>()
  ;(window as unknown as { VibeDownload: unknown }).VibeDownload = {
    saveUrl: (url: string, filename: string) => {
      calls.push({ kind: 'saveUrl', url, filename })
      return opts.accept !== false
    },
    beginSave: (filename: string, mimeType: string) => {
      const token = `t${seq++}`
      calls.push({ kind: 'begin', token, filename, mimeType })
      windows.set(token, [])
      return opts.accept === false ? '' : token
    },
    appendSave: (token: string, base64: string) => {
      calls.push({ kind: 'append', token, base64 })
      windows.get(token)?.push(base64)
      return opts.accept !== false
    },
    finishSave: (token: string) => {
      calls.push({ kind: 'finish', token })
      return opts.accept !== false
    },
    cancelSave: (token: string) => {
      windows.delete(token)
    },
  }
  return { calls, windows }
}

const removeBridge = () => {
  delete (window as unknown as { VibeDownload?: unknown }).VibeDownload
}

beforeEach(() => {
  removeBridge()
})

afterEach(() => {
  removeBridge()
  vi.unstubAllGlobals()
})

describe('浏览器：没有原生桥时保持既有行为', () => {
  it('按地址下载仍点 <a download>', () => {
    const w = watchAnchors()
    try {
      downloadByUrl('/api/agent/files/raw?path=a.pdf', 'a.pdf')
      // anchor.href 读的是解析后的绝对地址（相对地址在 DOM 里本就会被解析）
      expect(w.clicks).toEqual([`a.pdf|${new URL('/api/agent/files/raw?path=a.pdf', window.location.href).href}`])
    } finally {
      w.restore()
    }
  })

  it('按字节下载仍建 blob 再点 <a download>', () => {
    const w = watchAnchors()
    try {
      triggerDownload({ filename: 'a.txt', mimeType: 'text/plain', bytes: new Uint8Array([1, 2]) })
      expect(w.clicks[0]).toMatch(/^a\.txt\|blob:/)
    } finally {
      w.restore()
    }
  })
})

describe('手机壳：有原生桥时交给原生落盘', () => {
  it('按地址下载走桥，且不再点 anchor（WebView 点了不落盘）', () => {
    const w = watchAnchors()
    const bridge = installBridge()
    try {
      downloadByUrl('/api/agent/files/raw?path=%E6%8A%A5%E8%A1%A8.pdf', '年度报表.pdf')
      expect(bridge.calls).toEqual([
        {
          kind: 'saveUrl',
          // 原生侧要绝对地址：WebView 里相对地址没有可解析的基准
          url: new URL('/api/agent/files/raw?path=%E6%8A%A5%E8%A1%A8.pdf', window.location.href).href,
          filename: '年度报表.pdf',
        },
      ])
      expect(w.clicks, '走了桥就不该再点 anchor').toEqual([])
    } finally {
      w.restore()
    }
  })

  it('按字节下载分块交给桥，拼回来与原始字节一致', () => {
    const w = watchAnchors()
    const bridge = installBridge()
    try {
      // 跨过分块边界（分块 256KB），确保拼接逻辑真的被走到
      const bytes = new Uint8Array(600 * 1024)
      for (let i = 0; i < bytes.length; i += 1) bytes[i] = i % 251
      triggerDownload({ filename: 'big.bin', mimeType: 'application/octet-stream', bytes })

      const begun = bridge.calls.filter((c) => c.kind === 'begin')
      expect(begun).toHaveLength(1)
      expect(begun[0]).toMatchObject({ filename: 'big.bin', mimeType: 'application/octet-stream' })

      const token = (begun[0] as { token: string }).token
      const appended = bridge.calls.filter((c) => c.kind === 'append') as { base64: string }[]
      expect(appended.length, '大文件必须分块，不能一次塞一个几十 MB 的字符串').toBeGreaterThan(1)

      const joined = appended.map((c) => atob(c.base64)).join('')
      expect(joined.length).toBe(bytes.length)
      for (let i = 0; i < bytes.length; i += 1) {
        if (joined.charCodeAt(i) !== bytes[i]) throw new Error(`第 ${i} 字节不一致`)
      }
      expect(bridge.calls.at(-1)).toEqual({ kind: 'finish', token })
      expect(w.clicks, '走了桥就不该再建 blob').toEqual([])
    } finally {
      w.restore()
    }
  })

  it('桥报失败时退回 anchor，不静默丢文件', () => {
    const w = watchAnchors()
    installBridge({ accept: false })
    try {
      downloadByUrl('/api/agent/files/raw?path=a.pdf', 'a.pdf')
      expect(w.clicks, '原生失败要有兜底').toEqual([
        `a.pdf|${new URL('/api/agent/files/raw?path=a.pdf', window.location.href).href}`,
      ])
    } finally {
      w.restore()
    }
  })

  it('图片按地址下载也走桥（预览层的那颗下载按钮）', async () => {
    const bridge = installBridge()
    try {
      await downloadImageByUrl('/api/agent/assets/abc.png', '橘猫')
      const saved = bridge.calls.filter((c) => c.kind === 'saveUrl' || c.kind === 'begin')
      expect(saved, '图片不落盘正是用户报的 bug').toHaveLength(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
