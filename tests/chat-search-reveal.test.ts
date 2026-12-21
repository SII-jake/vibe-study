/**
 * 搜索命中消息的定位（用户 2026-12-21）：点结果要能看到并滚到那条消息。
 *
 * 命中消息可能不在当前可见链上（兄弟版本未选中、追问分支不在视口）——
 * selectMessagePath 负责把它切到可见链，messageLaneRoot 负责给出该消息所在的 lane 根。
 */
import { describe, expect, it } from 'vitest'
import type { Session } from '../web/src/services/chat/types.js'
import { selectMessagePath } from '../web/src/services/chat/branches.js'
import { messageLaneRoot } from '../web/src/services/chat/rootedConversation.js'

const user = (
  id: string,
  parentId: string | null,
  selectedChildId?: string,
  ask?: { anchorText: string; anchorMessageId: string },
) =>
  ({
    id,
    role: 'user' as const,
    content: ask ? `你在回答中写过这段内容：\n\n> ${ask.anchorText}\n\n我的追问：${id}` : id,
    files: [],
    createdAt: 1,
    parentId,
    selectedChildId,
    ...(ask ? { ask } : {}),
  }) as never

const assistant = (id: string, parentId: string, text: string, selectedChildId?: string) =>
  ({
    id,
    role: 'assistant' as const,
    createdAt: 2,
    model: null,
    prefix: true,
    status: 'done' as const,
    parentId,
    selectedChildId,
    blocks: [{ type: 'text' as const, text }],
  }) as never

/**
 * 主线：u1 → a1 → u2 → a2（a1 另有一个未选中的兄弟版本 a1b → u2b）
 * 追问分支：q1（挂在 a1 下）→ r1；r1 另有未选中的兄弟版本 r1b
 * 嵌套追问：q2（挂在 r1 下）→ r2
 */
const buildSession = (): Session => ({
  id: 's1',
  title: '主线',
  createdAt: 1,
  updatedAt: 1,
  rootMessageId: 'u1',
  messages: [
    user('u1', null, 'a1'),
    assistant('a1', 'u1', '主线回答一', 'u2'),
    assistant('a1b', 'u1', '回答一的另一版本', 'u2b'),
    user('u2', 'a1', 'a2'),
    assistant('a2', 'u2', '主线回答二'),
    user('u2b', 'a1b', 'a2b'),
    user('q1', 'a1', 'r1', { anchorText: '主线回答一', anchorMessageId: 'a1' }),
    assistant('r1', 'q1', '追问回答', 'r1b'),
    assistant('r1b', 'q1', '追问回答另一版本'),
    user('q2', 'r1', 'r2', { anchorText: '追问回答', anchorMessageId: 'r1' }),
    assistant('r2', 'q2', '嵌套追问回答'),
  ],
})

describe('selectMessagePath', () => {
  it('消息已在可见链上时原样返回（同一引用）', () => {
    const session = buildSession()
    expect(selectMessagePath(session, 'a1')).toBe(session)
    expect(selectMessagePath(session, 'u2')).toBe(session)
  })

  it('未选中的兄弟版本：把父节点的 selectedChildId 指过去，其余不动', () => {
    const session = buildSession()
    const next = selectMessagePath(session, 'a1b')
    expect(next).not.toBe(session)
    expect(next.messages.find((m) => m.id === 'u1')?.selectedChildId).toBe('a1b')
    // 其他节点的选择保持不变
    expect(next.messages.find((m) => m.id === 'q1')?.selectedChildId).toBe('r1')
  })

  it('追问分支里的消息：只改该 lane 内的选择，不动主线', () => {
    const session = buildSession()
    const next = selectMessagePath(session, 'r1b')
    expect(next.messages.find((m) => m.id === 'q1')?.selectedChildId).toBe('r1b')
    // 主线挂载点 u1/a1 的选择保持原样
    expect(next.messages.find((m) => m.id === 'u1')?.selectedChildId).toBe('a1')
    expect(next.messages.find((m) => m.id === 'a1')?.selectedChildId).toBe('u2')
  })

  it('目标在根级另一版本时切换 rootMessageId 并沿路径选中', () => {
    const session: Session = {
      ...buildSession(),
      messages: [
        ...buildSession().messages,
        user('u1b', null, 'a1c'),
        assistant('a1c', 'u1b', '根级另一版本的回答'),
      ],
    }
    const next = selectMessagePath(session, 'a1c')
    expect(next.rootMessageId).toBe('u1b')
    expect(next.messages.find((m) => m.id === 'u1b')?.selectedChildId).toBe('a1c')
  })

  it('未知消息原样返回', () => {
    const session = buildSession()
    expect(selectMessagePath(session, 'nope')).toBe(session)
  })
})

describe('messageLaneRoot', () => {
  it('主线消息返回主线根', () => {
    expect(messageLaneRoot(buildSession(), 'u2')).toBe('u1')
  })

  it('追问分支里的消息返回该追问的 lane 根', () => {
    expect(messageLaneRoot(buildSession(), 'r1')).toBe('q1')
    expect(messageLaneRoot(buildSession(), 'r1b')).toBe('q1')
  })

  it('嵌套追问返回最深的 lane 根', () => {
    expect(messageLaneRoot(buildSession(), 'r2')).toBe('q2')
  })

  it('根级另一版本返回自身', () => {
    const session: Session = {
      ...buildSession(),
      messages: [...buildSession().messages, user('u1b', null, 'a1c')],
    }
    expect(messageLaneRoot(session, 'u1b')).toBe('u1b')
  })
})
