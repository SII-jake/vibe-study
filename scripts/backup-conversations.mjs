#!/usr/bin/env node
/**
 * 每晚把 Chat 模式的整棵快照备份到独立 git 仓库。
 *
 * 为什么不直接拷整份 `server/data/learn-nodes.json`：那是 6.9 MB 的整棵 JSON，
 * 每天一份进 git，一年就是几百 MB，而且任何一处改动都会重存整个 blob。
 *
 * 这里拆成「每个会话一个文件 + 一份索引」：
 * - `nodes/<id>.json`：单个会话，键名排序 + 固定缩进 + 末尾换行（稳定序列化），
 *   内容没变时与上一版字节级一致，git 不会产生新 blob；
 * - `index.json`：快照版本 + 会话清单（不放生成时间，否则每晚都多一次纯索引提交）。
 *
 * 每晚的提交通常只包含当天真正变过的会话，增量从 6.9 MB 降到几百 KB 甚至几 KB。
 *
 * 用法：
 *   node scripts/backup-conversations.mjs [--source <快照路径>] [--target <备份仓库>] [--push] [--dry-run]
 *
 * 默认 source 为 `server/data/learn-nodes.json`，target 为
 * `$HOME/workspace/vibe-study-conversations`（需提前 clone）。
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)
const argOf = (name, fallback) => {
  const index = args.indexOf(name)
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback
}

const source = argOf('--source', join('server', 'data', 'learn-nodes.json'))
const target = argOf('--target', join(process.env.HOME ?? '.', 'workspace', 'vibe-study-conversations'))
const shouldPush = args.includes('--push')
const dryRun = args.includes('--dry-run')

/** 递归按键名排序：同一份数据每次序列化结果一致，未变的文件才不会天天变。 */
const sortValue = (value) => {
  if (Array.isArray(value)) return value.map(sortValue)
  if (value && typeof value === 'object') {
    const out = {}
    for (const key of Object.keys(value).sort()) out[key] = sortValue(value[key])
    return out
  }
  return value
}
const stable = (value) => `${JSON.stringify(sortValue(value), null, 2)}\n`

const readIfExists = (file) => {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

const snapshot = JSON.parse(readFileSync(source, 'utf8'))
const nodes = Array.isArray(snapshot.nodes) ? snapshot.nodes : []
if (nodes.length === 0) {
  console.error(`[backup] ${source} 里没有会话节点，放弃本次备份`)
  process.exit(1)
}

const nodesDir = join(target, 'nodes')
mkdirSync(nodesDir, { recursive: true })

let written = 0
const kept = new Set()
for (const node of nodes) {
  const id = String(node?.id ?? '').trim()
  if (id === '') continue
  const file = join(nodesDir, `${id}.json`)
  const body = stable(node)
  kept.add(`${id}.json`)
  if (readIfExists(file) === body) continue
  if (!dryRun) writeFileSync(file, body)
  written += 1
}

let removed = 0
for (const entry of readdirSync(nodesDir)) {
  if (!entry.endsWith('.json') || kept.has(entry)) continue
  if (!dryRun) rmSync(join(nodesDir, entry))
  removed += 1
}

const index = {
  version: Number.isInteger(snapshot.version) ? snapshot.version : 0,
  nodes: nodes
    .map((node) => ({
      id: node.id,
      title: node.title ?? '',
      updatedAt: node.updatedAt ?? null,
      messages: Array.isArray(node.messages) ? node.messages.length : 0,
    }))
    .sort((a, b) => String(a.id).localeCompare(String(b.id))),
}
const indexFile = join(target, 'index.json')
const indexBody = stable(index)
const indexChanged = readIfExists(indexFile) !== indexBody
if (indexChanged && !dryRun) writeFileSync(indexFile, indexBody)

if (dryRun) {
  console.log(
    `[backup] dry-run：会话 ${nodes.length} 个，需写入 ${written} 个文件，删除 ${removed} 个，索引${indexChanged ? '有变化' : '未变'}`,
  )
  process.exit(0)
}

const git = (...argv) => execFileSync('git', argv, { cwd: target, stdio: 'pipe' }).toString().trim()
const changed = git('status', '--porcelain') !== ''
if (!changed) {
  console.log(`[backup] v${index.version} 没有变化，跳过提交`)
  process.exit(0)
}

const day = new Date().toISOString().slice(0, 10)
git('add', '-A')
git('commit', '-m', `backup: v${index.version} ${day} (${nodes.length} nodes)`)
// 定期让 git 自己打包松散对象，避免仓库目录越滚越大
git('gc', '--auto', '--quiet')
console.log(
  `[backup] v${index.version} 已提交：写入 ${written} 个会话文件，删除 ${removed} 个，索引${indexChanged ? '已更新' : '未变'}`,
)

if (shouldPush) {
  git('push', 'origin', 'HEAD')
  console.log('[backup] 已推送到 origin')
}