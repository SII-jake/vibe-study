/**
 * 对话备份脚本的回归：全量 → 幂等 → 单会话增量。
 *
 * 这套脚本的核心承诺是「每天只把真正变过的会话写进 git」。如果序列化不稳定，
 * 每晚都会重写全部文件、仓库体积按天线性膨胀——所以这三条必须锁住。
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const script = join(process.cwd(), 'scripts', 'backup-conversations.mjs')
const node = process.execPath

const tempDirs = []
const makeDir = (prefix) => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}
const git = (repo, ...argv) => execFileSync('git', argv, { cwd: repo }).toString().trim()

const makeRepo = () => {
  const repo = makeDir('backup-repo-')
  git(repo, 'init', '-q')
  git(repo, 'config', 'user.email', 'test@example.com')
  git(repo, 'config', 'user.name', 'test')
  return repo
}

const message = (id, content) => ({
  id,
  role: 'user',
  content,
  files: [],
  createdAt: 1,
  parentId: null,
  selectedChildId: null,
})

const snapshot = () => ({
  version: 7,
  nodes: [
    {
      id: 'session-a',
      title: '会话 A',
      createdAt: 1,
      updatedAt: 1,
      rootMessageId: null,
      messages: [message('m1', 'hi')],
    },
    {
      id: 'session-b',
      title: '会话 B',
      createdAt: 1,
      updatedAt: 1,
      rootMessageId: null,
      messages: [message('m2', 'hello')],
    },
  ],
})

const run = (source, target) =>
  execFileSync(node, [script, '--source', source, '--target', target]).toString()

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop(), { recursive: true, force: true })
})

describe('对话备份', () => {
  it('首次全量、二次幂等、单会话改动只产生一个会话文件的增量', () => {
    const source = join(makeDir('backup-src-'), 'learn-nodes.json')
    const repo = makeRepo()
    writeFileSync(source, JSON.stringify(snapshot()))

    const first = run(source, repo)
    expect(first).toContain('写入 2 个会话文件')
    expect(git(repo, 'log', '--oneline').split('\n')).toHaveLength(1)

    // 内容没变：不写文件、不提交
    const second = run(source, repo)
    expect(second).toContain('没有变化')
    expect(git(repo, 'log', '--oneline').split('\n')).toHaveLength(1)

    // 只改一个会话：提交里只出现它和索引
    const mutated = snapshot()
    mutated.nodes[0].title = '会话 A（改过）'
    writeFileSync(source, JSON.stringify(mutated))
    const third = run(source, repo)
    expect(third).toContain('写入 1 个会话文件')

    const stat = git(repo, 'show', '--stat', '--oneline', 'HEAD')
    expect(stat).toContain('nodes/session-a.json')
    expect(stat).not.toContain('nodes/session-b.json')
    expect(git(repo, 'log', '--oneline').split('\n')).toHaveLength(2)
  })
})