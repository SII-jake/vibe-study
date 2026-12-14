/**
 * 实验区顶栏标题（用户 2026-12-14）。
 *
 * 两个现象：
 * 1. 新建会话后顶栏一直是「New session - 2026-12-14 21:33:12 (UTC+08:00)」，
 *    这是上游的占位标题（`createDefaultTitle`），真实标题要等第一轮跑完才生成；
 * 2. 别的会话顶栏只显示「Agent」——因为标题只从当前项目的 sessions 列表里找，
 *    从「最近」进来的会话不在那份列表里。
 *
 * 口径：占位标题一律当没有标题（回落到「Agent」），真实标题取最新的一份来源。
 */
import { describe, expect, it } from 'vitest'

import { isDefaultTitle, titleOf } from '../web/src/agent/title.js'

const placeholder = 'New session - 2026-12-14 21:33:12 (UTC+08:00)'

describe('上游占位标题识别', () => {
  it('父会话占位标题', () => {
    expect(isDefaultTitle(placeholder)).toBe(true)
  })

  it('子会话占位标题', () => {
    expect(isDefaultTitle('Child session - 2026-12-14 21:33:12 (UTC+08:00)')).toBe(true)
  })

  it('真实标题不是占位', () => {
    expect(isDefaultTitle('作业图片转Word文档')).toBe(false)
    expect(isDefaultTitle('New session planning notes')).toBe(false)
  })

  it('空标题不算占位（由调用方按空处理）', () => {
    expect(isDefaultTitle('')).toBe(false)
  })
})

describe('顶栏标题取值', () => {
  it('占位标题当作没有标题', () => {
    expect(titleOf({ recent: placeholder, sessionTitle: '', sessions: placeholder })).toBe('')
  })

  it('recent 的真实标题优先（每轮结束后会刷新，最新）', () => {
    expect(
      titleOf({ recent: '作业图片转Word文档', sessionTitle: placeholder, sessions: placeholder }),
    ).toBe('作业图片转Word文档')
  })

  it('recent 没有时用会话详情的标题', () => {
    expect(titleOf({ recent: '', sessionTitle: '文档转换', sessions: placeholder })).toBe('文档转换')
  })

  it('都没有时回落到列表标题', () => {
    expect(titleOf({ recent: '', sessionTitle: '', sessions: '旧标题' })).toBe('旧标题')
  })

  it('全是占位时返回空串，界面显示「Agent」', () => {
    expect(titleOf({ recent: placeholder, sessionTitle: placeholder, sessions: placeholder })).toBe('')
  })
})
