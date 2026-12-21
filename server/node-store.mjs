/**
 * 对话节点服务端仓库：多设备同步的唯一事实源。
 *
 * 数据形态是前端问答树的节点数组整棵快照，写入方是各端浏览器的
 * 防抖上传。整棵替换的语义下用版本号做乐观锁：PUT 必须带自己基于的
 * baseVersion，与当前版本不一致即拒绝并回最新数据，避免旧设备拿
 * 过期快照覆盖新设备刚写的内容。
 *
 * 落盘是单 JSON 文件写后替换：写临时文件再 rename，读者不会读到
 * 写了一半的文件；个人自用规模不需要数据库。文件损坏按空库起步，
 * 不让一次坏盘把整个服务拖死。
 */

import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const DEFAULT_NODE_FILE = 'server/data/learn-nodes.json'

/** 服务端备份保留份数：每次导入前备份一份，多了没意义还占盘。 */
const BACKUP_KEEP = 20

function readSnapshot(filePath) {
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
    if (typeof parsed !== 'object' || parsed === null) throw new Error('bad snapshot')
    return {
      version: Number.isInteger(parsed.version) && parsed.version >= 0 ? parsed.version : 0,
      nodes: Array.isArray(parsed.nodes) ? parsed.nodes : [],
    }
  } catch {
    return { version: 0, nodes: [] }
  }
}

function persistSnapshot(filePath, snapshot) {
  mkdirSync(dirname(filePath), { recursive: true })
  const tempPath = `${filePath}.tmp`
  writeFileSync(tempPath, JSON.stringify(snapshot), 'utf8')
  renameSync(tempPath, filePath)
}

export function createNodeStore({ filePath = DEFAULT_NODE_FILE } = {}) {
  let snapshot = readSnapshot(filePath)

  return {
    filePath,
    getVersion: () => snapshot.version,
    getNodes: () => snapshot.nodes,
    getNode: (id) => snapshot.nodes.find((node) => node.id === id) ?? null,

    /**
     * 基于 baseVersion 整棵替换节点数组。
     * 返回 { ok: true, version } 或 { ok: false, version, nodes }（冲突时的最新数据）。
     */
    save(nodes, baseVersion) {
      if (baseVersion !== snapshot.version) {
        return { ok: false, version: snapshot.version, nodes: snapshot.nodes }
      }
      snapshot = { version: snapshot.version + 1, nodes }
      persistSnapshot(filePath, snapshot)
      return { ok: true, version: snapshot.version }
    },

    /**
     * 把当前快照另存一份到数据文件旁的 backups/ 下（导入历史对话前的服务端备份）。
     * 只保留最近 BACKUP_KEEP 份；返回备份文件名。
     */
    backup(now = new Date()) {
      const dir = join(dirname(filePath), 'backups')
      mkdirSync(dir, { recursive: true })
      const stamp = now.toISOString().replace(/[:.]/g, '-')
      const name = `learn-nodes-${stamp}.json`
      writeFileSync(join(dir, name), JSON.stringify(snapshot), 'utf8')
      const files = readdirSync(dir)
        .filter((entry) => entry.startsWith('learn-nodes-') && entry.endsWith('.json'))
        .sort()
      for (const old of files.slice(0, Math.max(0, files.length - BACKUP_KEEP))) {
        rmSync(join(dir, old), { force: true })
      }
      return { name, version: snapshot.version }
    },
  }
}

/**
 * 节点负载的轻量校验：不是深校验，只挡下会把同步事实源写坏的明显坏形状。
 * 口径为通用对象（id 非空串 + messages 数组）——旧 LearnNode 形状与 chat-demo
 * 基座的 Session 形状都满足；同步协议从此与具体前端形状解耦。
 */
export function isValidNodesPayload(nodes) {
  if (!Array.isArray(nodes)) return false
  return nodes.every(
    (node) =>
      typeof node === 'object' &&
      node !== null &&
      typeof node.id === 'string' &&
      node.id !== '' &&
      Array.isArray(node.messages),
  )
}

/**
 * 会话摘要（列表同步用）：只含列表展示与合并需要的轻量字段，不含消息正文。
 * 完整内容走按 id 的详情接口，避免每次拉取都传整库消息。
 */
export const toNodeSummary = (node) => ({
  id: node.id,
  title: typeof node.title === 'string' ? node.title : '',
  createdAt: typeof node.createdAt === 'number' ? node.createdAt : 0,
  updatedAt: typeof node.updatedAt === 'number' ? node.updatedAt : 0,
  ...(Array.isArray(node.tags) && node.tags.length > 0 ? { tags: node.tags } : {}),
  ...(Number.isInteger(node.taggedMessageCount) ? { taggedMessageCount: node.taggedMessageCount } : {}),
})
