/**
 * 自动打标签的客户端入口（用户 2026-12-21）：手动按钮触发服务端批量打标签，
 * 轮询进度，完成后把服务端快照里的标签拉回本地。
 */
import { translate } from '../../i18n/index.js'
import * as db from './db.js'
import { flushPush, pushSessionsNow } from './sync.js'
import { pullFromServer } from './store.js'

export type AutoTagLastResult = {
  reason?: string
  finishedAt?: number
  total?: number
  tagged?: number
  skipped?: number
  failed?: number
  error?: string | null
}

export type AutoTagStatus = {
  running: boolean
  total: number
  done: number
  tagged: number
  skipped: number
  failed: number
  lastRunAt: number | null
  lastResult: AutoTagLastResult | null
}

const TAGS_URL = '/api/nodes/tags'

const readStatus = async (response: Response): Promise<AutoTagStatus> => {
  if (!response.ok) throw new Error(`自动打标签接口失败：${response.status}`)
  return (await response.json()) as AutoTagStatus
}

export const fetchAutoTagStatus = async (): Promise<AutoTagStatus> =>
  readStatus(await fetch(TAGS_URL))

/** 先把本地最新快照推给服务端（打标签作用于服务端同步快照），再触发一次手动运行；推送失败则中止 */
export const startAutoTag = async (): Promise<AutoTagStatus> => {
  await flushPush()
  const sessions = await db.loadAllSessions()
  if (sessions.length > 0) {
    const synced = await pushSessionsNow(sessions)
    if (!synced) throw new Error(translate('autoTagSyncFailed'))
  }
  return readStatus(await fetch(TAGS_URL, { method: 'POST' }))
}

/** 轮询服务端进度直到运行结束 */
export const waitForAutoTag = async (
  options: { pollMs?: number; onStatus?: (status: AutoTagStatus) => void; signal?: AbortSignal } = {},
): Promise<AutoTagStatus> => {
  const { pollMs = 800, onStatus, signal } = options
  let status = await fetchAutoTagStatus()
  onStatus?.(status)
  while (status.running) {
    await new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new DOMException('aborted', 'AbortError'))
        return
      }
      const onAbort = () => {
        clearTimeout(timer)
        reject(new DOMException('aborted', 'AbortError'))
      }
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort)
        resolve()
      }, pollMs)
      signal?.addEventListener('abort', onAbort, { once: true })
    })
    status = await fetchAutoTagStatus()
    onStatus?.(status)
  }
  return status
}

/** 手动打标签全流程：推本地快照 → 触发服务端运行 → 等结束 → 拉回标签 */
export const runAutoTag = async (
  options: {
    onStatus?: (status: AutoTagStatus) => void
    signal?: AbortSignal
    pollMs?: number
  } = {},
): Promise<AutoTagStatus> => {
  const started = await startAutoTag()
  options.onStatus?.(started)
  const final = started.running
    ? await waitForAutoTag({ onStatus: options.onStatus, signal: options.signal, pollMs: options.pollMs })
    : started
  await pullFromServer()
  return final
}
