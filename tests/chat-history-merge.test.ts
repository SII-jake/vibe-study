// @vitest-environment jsdom
/**
 * 聊天记录导入改为增量（用户 2026-12-21：去掉覆盖，只做增量）。
 *
 * 原来导入会用 ZIP 里的会话替换本地全部会话与图片原件；现在只补本地没有的，
 * 已有会话、草稿、当前打开的会话都不动。
 *
 * 导入前还会先把当前全部历史自动导出成 ZIP 下载下来当备份（用户 2026-12-21），
 * 备份失败就中止导入。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const dbMock = vi.hoisted(() => ({
  saveSession: vi.fn(async () => {}),
  loadSession: vi.fn(async () => undefined),
  loadAllSessions: vi.fn(async () => []),
  loadSessionSummaries: vi.fn(async () => []),
  deleteSession: vi.fn(async () => {}),
  renameSession: vi.fn(async () => {}),
  saveFiles: vi.fn(async () => {}),
  loadFile: vi.fn(async () => undefined),
  clearStaging: vi.fn(async () => {}),
  addStagingSession: vi.fn(async () => {}),
  saveStagingFiles: vi.fn(async () => {}),
  updateStagingFileTypes: vi.fn(async () => {}),
  commitStaging: vi.fn(async () => []),
  mergeStaging: vi.fn(async () => []),
  reportStorageError: vi.fn(() => () => {}),
}))
vi.mock('../web/src/services/chat/db.js', () => dbMock)

vi.mock('../web/src/services/api/client.js', () => ({
  streamMessage: vi.fn(async function* () {}),
  readTask: vi.fn(async () => null),
  streamTaskEvents: vi.fn(async function* () {}),
  cancelTask: vi.fn(async () => {}),
  ApiError: class ApiError extends Error {},
}))

const archiveMock = vi.hoisted(() => ({
  checkArchiveFormat: vi.fn(async () => {}),
  importArchive: vi.fn(async () => {}),
}))
vi.mock('../web/src/services/chat/history/importArchive.js', () => archiveMock)

const exportMock = vi.hoisted(() => ({
  exportArchive: vi.fn(async () => new Blob(['zip-backup'], { type: 'application/zip' })),
}))
vi.mock('../web/src/services/chat/history/exportArchive.js', () => exportMock)

const { mergeHistory, useChatStore } = await import('../web/src/services/chat/store.js')
const { BackupError, importHistory } = await import('../web/src/services/chat/backup.js')
const { getDraft, setDraftText } = await import('../web/src/services/chat/drafts.js')

const oldSummary = { id: 'old', title: '已有的对话', createdAt: 1, updatedAt: 10 }
const newSummary = { id: 'new', title: '导入的对话', createdAt: 2, updatedAt: 20 }
const oldSession = {
  id: 'old',
  title: '已有的对话',
  createdAt: 1,
  updatedAt: 10,
  rootMessageId: null,
  messages: [],
}

/** 浏览器路径的下载观测：记录 <a download> 的文件名。 */
const watchDownloads = () => {
  const downloads: string[] = []
  const realClick = HTMLAnchorElement.prototype.click
  const realCreate = URL.createObjectURL
  const realRevoke = URL.revokeObjectURL
  URL.createObjectURL = () => 'blob:stub'
  URL.revokeObjectURL = () => {}
  HTMLAnchorElement.prototype.click = function () {
    downloads.push(this.download)
  }
  return {
    downloads,
    restore: () => {
      HTMLAnchorElement.prototype.click = realClick
      URL.createObjectURL = realCreate
      URL.revokeObjectURL = realRevoke
    },
  }
}

let downloads: ReturnType<typeof watchDownloads>

beforeEach(() => {
  vi.clearAllMocks()
  exportMock.exportArchive.mockResolvedValue(new Blob(['zip-backup'], { type: 'application/zip' }))
  delete (window as unknown as { VibeDownload?: unknown }).VibeDownload
  downloads = watchDownloads()
  useChatStore.setState({
    ready: true,
    initError: false,
    importingHistory: false,
    sessions: [oldSummary],
    sessionCache: { old: oldSession },
    sessionLoadErrors: {},
    sessionSaveErrors: {},
    activeId: 'old',
    streaming: {},
  })
})

afterEach(() => {
  downloads.restore()
  delete (window as unknown as { VibeDownload?: unknown }).VibeDownload
})

describe('增量导入历史对话', () => {
  it('只把本地没有的会话补进来，已有的保持不动', async () => {
    dbMock.mergeStaging.mockResolvedValue([newSummary])

    const added = await mergeHistory(async () => {})

    expect(added).toBe(1)
    const state = useChatStore.getState()
    expect(state.sessions.map((s) => s.id)).toEqual(['new', 'old'])
    expect(state.activeId, '当前打开的会话不动').toBe('old')
    expect(state.importingHistory).toBe(false)
    expect(dbMock.commitStaging, '不再走整库替换').not.toHaveBeenCalled()
  })

  it('导入后草稿保留', async () => {
    setDraftText('old', '还没发出去的话')
    dbMock.mergeStaging.mockResolvedValue([newSummary])

    await mergeHistory(async () => {})

    expect(getDraft('old').text).toBe('还没发出去的话')
  })

  it('没有新对话时列表不变，状态提示为 0', async () => {
    dbMock.mergeStaging.mockResolvedValue([])

    const added = await mergeHistory(async () => {})

    expect(added).toBe(0)
    expect(useChatStore.getState().sessions.map((s) => s.id)).toEqual(['old'])
  })

  it('导入失败时清空暂存，原有会话不变', async () => {
    dbMock.mergeStaging.mockResolvedValue([newSummary])
    const boom = new Error('坏文件')

    await expect(mergeHistory(async () => { throw boom })).rejects.toThrow('坏文件')

    expect(useChatStore.getState().sessions.map((s) => s.id)).toEqual(['old'])
    expect(dbMock.mergeStaging, '解析失败就不该提交').not.toHaveBeenCalled()
    expect(dbMock.clearStaging, '开始前清一次、失败后再清一次').toHaveBeenCalledTimes(2)
  })

  it('importHistory 走增量合并，不走整库替换', async () => {
    dbMock.mergeStaging.mockResolvedValue([newSummary])
    const file = new File(['zip'], 'deepseek_data.zip', { type: 'application/zip' })

    const count = await importHistory(file)

    expect(count).toBe(1)
    expect(archiveMock.checkArchiveFormat).toHaveBeenCalledWith(file)
    expect(archiveMock.importArchive).toHaveBeenCalledWith(file)
    expect(dbMock.mergeStaging).toHaveBeenCalledTimes(1)
    expect(dbMock.commitStaging).not.toHaveBeenCalled()
  })
})

describe('导入前自动备份当前历史', () => {
  it('先把当前全部历史导出成 ZIP 下载，再做合并', async () => {
    dbMock.mergeStaging.mockResolvedValue([newSummary])
    const order: string[] = []
    exportMock.exportArchive.mockImplementation(async () => {
      order.push('export')
      return new Blob(['zip-backup'], { type: 'application/zip' })
    })
    dbMock.mergeStaging.mockImplementation(async () => {
      order.push('merge')
      return [newSummary]
    })

    await importHistory(new File(['zip'], 'deepseek_data.zip', { type: 'application/zip' }))

    expect(order, '备份必须先于合并').toEqual(['export', 'merge'])
    expect(exportMock.exportArchive).toHaveBeenCalledTimes(1)
    expect(downloads.downloads).toHaveLength(1)
    expect(downloads.downloads[0]).toMatch(/^deepseek_data-\d{4}-\d{2}-\d{2}-before-import\.zip$/)
  })

  it('备份失败则中止导入，不写任何数据', async () => {
    exportMock.exportArchive.mockRejectedValue(new Error('磁盘已满'))

    const error = await importHistory(
      new File(['zip'], 'deepseek_data.zip', { type: 'application/zip' }),
    ).catch((cause: unknown) => cause)

    expect(error).toBeInstanceOf(BackupError)
    expect((error as { key: string }).key).toBe('historyBackupFailed')
    expect(dbMock.mergeStaging, '备份失败就不该合并').not.toHaveBeenCalled()
    expect(dbMock.clearStaging).not.toHaveBeenCalled()
  })

  it('文件格式不对时不做备份，也不合并', async () => {
    archiveMock.checkArchiveFormat.mockRejectedValueOnce(new BackupError('backupUnrecognized'))

    await expect(
      importHistory(new File(['bad'], 'bad.zip', { type: 'application/zip' })),
    ).rejects.toThrow()

    expect(exportMock.exportArchive).not.toHaveBeenCalled()
    expect(dbMock.mergeStaging).not.toHaveBeenCalled()
  })

  it('手机壳里有下载桥时，备份走原生保存而不是 <a download>', async () => {
    const saved: Array<{ filename: string; mimeType: string }> = []
    ;(window as unknown as { VibeDownload: unknown }).VibeDownload = {
      saveUrl: () => false,
      beginSave: (filename: string, mimeType: string) => {
        saved.push({ filename, mimeType })
        return 'tok'
      },
      appendSave: () => true,
      finishSave: () => true,
      cancelSave: () => {},
    }
    dbMock.mergeStaging.mockResolvedValue([newSummary])

    await importHistory(new File(['zip'], 'deepseek_data.zip', { type: 'application/zip' }))

    expect(saved).toHaveLength(1)
    expect(saved[0]!.filename).toMatch(/-before-import\.zip$/)
    expect(saved[0]!.mimeType).toBe('application/zip')
    expect(downloads.downloads, '走桥时不再点 <a download>').toHaveLength(0)
  })
})
