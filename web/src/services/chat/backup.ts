import { formatDate } from '../../utils/format.js'
import { triggerDownload } from '../../agent/files.js'
import * as db from './db.js'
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
/** 导入前的自动备份另起一个名字：与手动导出的文件区分开 */
const preImportBackupName = (name: string) => name.replace(/\.zip$/, '-before-import.zip')

/** Blob → 字节：优先 arrayBuffer，旧环境（jsdom）退回 FileReader。 */
const blobToBytes = (blob: Blob): Promise<Uint8Array> =>
  typeof blob.arrayBuffer === 'function'
    ? blob.arrayBuffer().then((buffer) => new Uint8Array(buffer))
    : new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer))
        reader.onerror = () => reject(reader.error ?? new Error('读取备份失败'))
        reader.readAsArrayBuffer(blob)
      })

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
 * 导入前自动备份：把当前全部历史导出成 ZIP 并触发下载。
 * 失败时抛 BackupError('historyBackupFailed')，由 importHistory 中止本次导入。
 */
const backupBeforeImport = async (): Promise<void> => {
  let exported: { name: string; blob: Blob }
  let bytes: Uint8Array
  try {
    exported = await buildExport()
    bytes = await blobToBytes(exported.blob)
  } catch {
    // 备份做不出来就不导入：没有兜底的情况下继续合并，用户等于没有退路
    throw new BackupError('historyBackupFailed')
  }
  triggerDownload({
    filename: preImportBackupName(exported.name),
    mimeType: 'application/zip',
    bytes,
  })
}

/**
 * 增量导入：先检查 ZIP 格式与版本；通过后先把当前全部历史自动导出成 ZIP 下载
 * （导入前的备份，失败则中止导入），再从 ZIP 流式写入暂存，成功才把本地没有的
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
