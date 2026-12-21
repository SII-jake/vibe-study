/**
 * 客户端标签工具与同步合并（用户 2026-12-21）：
 * 标签树筛选口径、多端合并时标签保留规则。
 */
import { describe, expect, it } from 'vitest'
import type { Session } from '../web/src/services/chat/types.js'
import { buildTagTree, findTagNode, sessionMatchesTag } from '../web/src/services/chat/tags.js'
import { mergeSessions, remoteSessionDiffers } from '../web/src/services/chat/sync.js'

const summary = (id: string, tags?: string[]) => ({
  id,
  title: id,
  createdAt: 1,
  updatedAt: 1,
  ...(tags ? { tags } : {}),
})

const session = (id: string, updatedAt: number, extra: Partial<Session> = {}): Session => ({
  id,
  title: id,
  createdAt: 1,
  updatedAt,
  messages: [],
  ...extra,
})

describe('buildTagTree / sessionMatchesTag', () => {
  const sessions = [
    summary('s1', ['编程/前端/React']),
    summary('s2', ['编程/前端']),
    summary('s3', ['学习/数学']),
    summary('s4'),
  ]

  it('按路径建树，父节点计数覆盖整棵子树', () => {
    const tree = buildTagTree(sessions)
    const code = tree.find((node) => node.path === '编程')
    expect(code?.count).toBe(2)
    expect(code?.children.map((node) => node.path)).toEqual(['编程/前端'])
    expect(code?.children[0].count).toBe(2)
    expect(findTagNode(tree, '编程/前端/React')?.name).toBe('React')
    expect(findTagNode(tree, '不存在')).toBeNull()
  })

  it('选父标签匹配其所有子标签；空筛选匹配全部', () => {
    expect(sessionMatchesTag(sessions[0], '编程')).toBe(true)
    expect(sessionMatchesTag(sessions[0], '编程/前端')).toBe(true)
    expect(sessionMatchesTag(sessions[0], '学习')).toBe(false)
    expect(sessionMatchesTag(sessions[3], '编程')).toBe(false)
    expect(sessionMatchesTag(sessions[3], null)).toBe(true)
    expect(sessionMatchesTag(sessions[1], '编')).toBe(false)
  })
})

describe('同步合并保留标签', () => {
  it('同 updatedAt 时远端（服务端打标签后的）标签生效', () => {
    const local = session('s1', 10)
    const remote = session('s1', 10, { tags: ['学习/数学'], taggedMessageCount: 2 })
    const merged = mergeSessions([local], [remote])
    expect(merged[0]?.tags).toEqual(['学习/数学'])
    expect(merged[0]?.taggedMessageCount).toBe(2)
  })

  it('本地内容更新但没标签时沿用远端的标签', () => {
    const local = session('s1', 20, { title: '本地新标题' })
    const remote = session('s1', 10, { tags: ['学习/数学'], taggedMessageCount: 2 })
    const merged = mergeSessions([local], [remote])
    expect(merged[0]?.title).toBe('本地新标题')
    expect(merged[0]?.updatedAt).toBe(20)
    expect(merged[0]?.tags).toEqual(['学习/数学'])
  })

  it('本地更新且有自己标签时不拿远端旧标签', () => {
    const local = session('s1', 20, { tags: ['新标签'] })
    const remote = session('s1', 10, { tags: ['旧标签'] })
    const merged = mergeSessions([local], [remote])
    expect(merged[0]?.tags).toEqual(['新标签'])
  })

  it('remoteSessionDiffers 能识别标签/标题/updatedAt 差异', () => {
    const local = session('s1', 10, { tags: ['学习'] })
    expect(remoteSessionDiffers(undefined, local)).toBe(true)
    expect(remoteSessionDiffers(local, { ...local })).toBe(false)
    expect(remoteSessionDiffers(local, { ...local, tags: ['学习', '数学'] })).toBe(true)
    expect(remoteSessionDiffers(local, { ...local, title: '改了名' })).toBe(true)
    expect(remoteSessionDiffers(local, { ...local, updatedAt: 11 })).toBe(true)
  })
})
