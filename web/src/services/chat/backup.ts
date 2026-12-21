import { formatDate } from '../../utils/format.js'
import * as db from './db.js'
import { flushPush } from './sync.js'
import { mergeHistory, replaceHistory, useChatStore } from './store.js'
import type { Session } from './types.js'

import { BackupError } from './history/errors.js'
export { BackupError } from './history/errors.js'

// 导入、导出与全部删除串行处理，避免读取归档时数据被清空或两个替换事务交错。
let backupQueue: Promise<unknown> = Promise.resolve()

const enqueueBackup = <T>(run: () => Promise<T>): Promise<T> => {
  const task = backupQueue.then(run)
  backupQueue = task.catch(() => {})
  return task
}

const backupFileName = (date: Date) => `deepseek_data-${formatDate(date)}.zip`

/** 把当前全部历史打成导出格式的 ZIP（不排队，调用方自己持有队列）。 */
const buildExport = async (): Promise<{ name: string; blob: Blob }> => {
  // 列表和已加载内容保留导出开始时的快照；未打开的会话逐条读取，不填满详情缓存。
  const { sessions, sessionCache } = useChatStore.getState()
  async function* readSessions(): AsyncGenerator<Session> {
    for (const summary of sessions) {
      const session = Object.hasOwn(sessionCache, summary.id)
        ? sessionCache[summary.id]
        : await db.loadSession(summary.id)
      if (!session) {
        throw new Error(`History session disappeared during export: ${summary.id}`)
      }
      // 详情读取期间可能重命名，归档标题与开始时的列表保持一致。
      yield { ...session, ...summary }
    }
  }
  const { exportArchive } = await import('./history/exportArchive.js')
  const now = new Date()
  const blob = await exportArchive(readSessions())
  return { name: backupFileName(now), blob }
}

/** 导出为历史会话导出格式的 ZIP，可再次导入。 */
export const exportHistory = (): Promise<{ name: string; blob: Blob }> =>
  enqueueBackup(buildExport)

/**
 * 导入前自动备份：只在服务端另存一份当前同步快照，不向本地下载任何文件。
 * 先把待推送的本地改动冲刷上去，服务端快照才是「导入前」的完整历史；
 * 再请服务端把快照落成备份文件。失败时抛 BackupError('historyBackupFailed')，由 importHistory 中止本次导入。
 */
const backupBeforeImport = async (): Promise<void> => {
  try {
    await flushPush()
    const response = await fetch('/api/nodes/backup', { method: 'POST' })
    if (!response.ok) throw new Error(`backup failed: ${response.status}`)
  } catch {
    // 备份做不出来就不导入：没有兜底的情况下继续合并，用户等于没有退路
    throw new BackupError('historyBackupFailed')
  }
}

/**
 * 增量导入：先检查 ZIP 格式与版本；通过后先在服务端备份当前同步快照
 * （失败则中止导入），再从 ZIP 流式写入暂存，成功才把本地没有的
 * 会话与图片原件并入，已有会话与草稿保持不变。返回本次新增的会话数。
 */
export const importHistory = (file: File): Promise<number> =>
  enqueueBackup(async () => {
    const { checkArchiveFormat, importArchive } = await import('./history/importArchive.js')
    await checkArchiveFormat(file)
    await backupBeforeImport()
    return mergeHistory(() => importArchive(file))
  })

/** 确认删除后调用：以空历史原子替换全部本地会话与附件，保留 API Key 和其他设置。 */
export const clearHistory = (): Promise<void> =>
  enqueueBackup(async () => {
    await replaceHistory(async () => {})
  })
