import { describe, expect, it } from 'vitest'

import {
  applyAgentEvent,
  createAgentSessionState,
  describeToolState,
  buildQuestionAnswers,
} from '../web/src/agent/parts'
import type { AgentEvent } from '../web/src/agent/types'

const SESSION = 'ses_abc'

const textPart = (id: string, messageID: string, text: string) => ({
  id,
  sessionID: SESSION,
  messageID,
  type: 'text' as const,
  text,
})

const toolPart = (id: string, messageID: string, state: Record<string, unknown>) => ({
  id,
  sessionID: SESSION,
  messageID,
  type: 'tool' as const,
  tool: 'bash',
  callID: 'call_1',
  workBrief: '查看仓库结构',
  state,
})

const event = (type: string, properties: Record<string, unknown>): AgentEvent => ({
  type,
  properties,
})

describe('实验区事件归约', () => {
  it('同一 part 的流式更新按 id 覆盖，不追加重复条目', () => {
    let state = createAgentSessionState(SESSION)
    state = applyAgentEvent(state, event('message.part.updated', { part: textPart('p1', 'm1', '你') }))
    state = applyAgentEvent(state, event('message.part.updated', { part: textPart('p1', 'm1', '你好') }))

    expect(state.order).toEqual(['p1'])
    expect(state.parts.p1.text).toBe('你好')
  })

  it('多个 part 保持首次出现顺序，后到的流式更新不打乱', () => {
    let state = createAgentSessionState(SESSION)
    state = applyAgentEvent(state, event('message.part.updated', { part: textPart('p1', 'm1', '甲') }))
    state = applyAgentEvent(state, event('message.part.updated', { part: toolPart('p2', 'm1', { status: 'running', input: {} }) }))
    state = applyAgentEvent(state, event('message.part.updated', { part: textPart('p1', 'm1', '甲乙') }))

    expect(state.order).toEqual(['p1', 'p2'])
    expect(state.parts.p1.text).toBe('甲乙')
  })

  it('工具状态就地更新为完成态并带上输出', () => {
    let state = createAgentSessionState(SESSION)
    state = applyAgentEvent(state, event('message.part.updated', { part: toolPart('p2', 'm1', { status: 'running', input: {} }) }))
    state = applyAgentEvent(
      state,
      event('message.part.updated', {
        part: toolPart('p2', 'm1', { status: 'completed', input: {}, output: '总共 12 个文件', outputTruncated: true }),
      }),
    )

    expect(state.order).toEqual(['p2'])
    expect(state.parts.p2.state.status).toBe('completed')
    expect(state.parts.p2.state.output).toBe('总共 12 个文件')
  })

  it('part 被移除时同时从顺序表里摘掉', () => {
    let state = createAgentSessionState(SESSION)
    state = applyAgentEvent(state, event('message.part.updated', { part: textPart('p1', 'm1', '甲') }))
    state = applyAgentEvent(state, event('message.part.updated', { part: textPart('p2', 'm2', '乙') }))
    state = applyAgentEvent(state, event('message.part.removed', { sessionID: SESSION, messageID: 'm1', partID: 'p1' }))

    expect(state.order).toEqual(['p2'])
    expect(state.parts.p1).toBeUndefined()
  })

  it('其它会话的事件一律忽略，不污染当前会话', () => {
    let state = createAgentSessionState(SESSION)
    const foreign = { ...textPart('p9', 'm9', '别的会话'), sessionID: 'ses_other' }
    state = applyAgentEvent(state, event('message.part.updated', { part: foreign }))
    state = applyAgentEvent(state, event('session.status', { sessionID: 'ses_other', status: { type: 'busy' } }))

    expect(state.order).toEqual([])
    expect(state.status).toBe('idle')
  })

  it('session.status 驱动状态条，支持 retry 与 paused', () => {
    let state = createAgentSessionState(SESSION)
    state = applyAgentEvent(state, event('session.status', { sessionID: SESSION, status: { type: 'busy' } }))
    expect(state.status).toBe('busy')
    state = applyAgentEvent(state, event('session.status', { sessionID: SESSION, status: { type: 'retry' } }))
    expect(state.status).toBe('retry')
    state = applyAgentEvent(state, event('session.status', { sessionID: SESSION, status: { type: 'idle' } }))
    expect(state.status).toBe('idle')
  })

  it('提问出现与消失：replied / rejected / timed_out 都要收卡片', () => {
    const asked = {
      id: 'que_1',
      sessionID: SESSION,
      questions: [{ header: '选择', question: '用哪个方案？', options: [{ label: '甲', description: '先做简单版' }] }],
    }
    let state = createAgentSessionState(SESSION)
    state = applyAgentEvent(state, event('question.asked', asked))
    expect(state.questions.que_1).toBeTruthy()

    for (const type of ['question.replied', 'question.rejected', 'question.timed_out']) {
      const closed = applyAgentEvent(state, event(type, { sessionID: SESSION, requestID: 'que_1' }))
      expect(closed.questions.que_1, type).toBeUndefined()
    }
  })

  it('权限申请出现与消失', () => {
    const asked = {
      id: 'per_1',
      sessionID: SESSION,
      permission: 'bash',
      patterns: ['rm -rf *'],
      metadata: {},
    }
    let state = createAgentSessionState(SESSION)
    state = applyAgentEvent(state, event('permission.asked', asked))
    expect(state.permissions.per_1.patterns).toEqual(['rm -rf *'])

    state = applyAgentEvent(state, event('permission.replied', { sessionID: SESSION, requestID: 'per_1' }))
    expect(state.permissions.per_1).toBeUndefined()
  })

  it('会话报错记进 state，切会话后不清空到别的会话', () => {
    let state = createAgentSessionState(SESSION)
    state = applyAgentEvent(state, event('session.error', { sessionID: SESSION, error: { message: '上游超时' } }))
    expect(state.error).toContain('上游超时')
  })

  it('未知事件不改变状态', () => {
    const state = createAgentSessionState(SESSION)
    expect(applyAgentEvent(state, event('file.edited', { sessionID: SESSION }))).toEqual(state)
  })
})

describe('工具卡片的状态文案', () => {
  it('完成态标出已截断', () => {
    const view = describeToolState({ status: 'completed', output: 'x', outputTruncated: true })
    expect(view.tone).toBe('ok')
    expect(view.key).toBe('done')
    expect(view.truncated).toBe(true)
  })

  it('取消不算失败，文案区分开', () => {
    const cancelled = describeToolState({ status: 'error', error: 'x', reason: 'cancelled' })
    expect(cancelled.tone).toBe('muted')
    expect(cancelled.key).toBe('cancelled')

    const failed = describeToolState({ status: 'error', error: '退出码 1' })
    expect(failed.tone).toBe('error')
    expect(failed.key).toBe('failed')
    // 错误正文不放进状态视图：出错时它作为 output 在展开区展示，避免两处各存一份
  })

  it('运行中与准备中分别有文案', () => {
    expect(describeToolState({ status: 'running' }).key).toBe('running')
    expect(describeToolState({ status: 'pending' }).key).toBe('prepare')
    expect(describeToolState({ status: 'generating' }).key).toBe('prepare')
  })
})

describe('提问的答案组装', () => {
  const questions = [
    { header: '方案', question: '选哪个？', options: [{ label: '甲', description: '' }, { label: '乙', description: '' }], multiple: true },
    { header: '补充', question: '还有什么？', options: [], allow_custom: true },
  ]

  it('按题序逐题给数组，多选题保留多个标签', () => {
    const answers = buildQuestionAnswers(questions, [['甲', '乙'], ['先看文档']])
    expect(answers).toEqual([['甲', '乙'], ['先看文档']])
  })

  it('未作答的题仍占位为空数组，不能错位', () => {
    const answers = buildQuestionAnswers(questions, [['甲'], []])
    expect(answers).toEqual([['甲'], []])
  })

  it('自由输入作为该题的一个标签回传', () => {
    const answers = buildQuestionAnswers(questions, [[], ['自定义答案']])
    expect(answers[1]).toEqual(['自定义答案'])
  })
})
