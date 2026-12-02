// @vitest-environment jsdom
/**
 * Agent 正文要能「选中一段文字再复制」（用户 2026-12-02）。
 *
 * 手机壳在 MainActivity#onActionModeStarted 里，只要页面没报"可放行"就
 * mode.finish()——选区连同系统菜单一起被掐掉。页面侧的上报由
 * services/selectionGuard.ts 决定，它现在只认输入框，正文一律报"不可编辑"，
 * 于是长按正文选了也白选。
 *
 * 期望：标了 data-select-text 的正文区，选中后就上报放行，让系统菜单
 * （复制/全选）正常出现；其它区域维持原样，不能把抑制一并放掉。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { installSelectionGuard } = await import('../web/src/services/selectionGuard.js')

let reported: boolean[]
let teardown: () => void

const dispatchSelectionChange = () => {
  document.dispatchEvent(new Event('selectionchange'))
}

/** 把选区放到某个元素的内容上（非折叠，模拟长按选中整段） */
const selectContents = (element: Element) => {
  const range = document.createRange()
  range.selectNodeContents(element)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  return selection
}

beforeEach(() => {
  reported = []
  Object.defineProperty(window, 'VibeSelectionGuard', {
    configurable: true,
    value: { setEditableFocused: (focused: boolean) => reported.push(focused) },
  })
  document.body.innerHTML = ''
  teardown = installSelectionGuard()
})

afterEach(() => {
  teardown()
  window.getSelection()?.removeAllRanges()
  delete (window as { VibeSelectionGuard?: unknown }).VibeSelectionGuard
})

describe('正文选区要放行系统复制菜单', () => {
  it('选中 agent 正文的一段，上报放行', () => {
    const body = document.createElement('div')
    body.setAttribute('data-select-text', '')
    body.textContent = '这是一段可以被选中复制的正文'
    document.body.append(body)

    selectContents(body)
    dispatchSelectionChange()

    expect(reported.at(-1), '正文选区必须放行，否则壳会把选择菜单掐掉').toBe(true)
  })

  it('选中普通区域（没标记可复制）仍上报抑制', () => {
    const plain = document.createElement('div')
    plain.textContent = '按钮附近的装饰文字'
    document.body.append(plain)

    selectContents(plain)
    dispatchSelectionChange()

    expect(reported.at(-1), '未标记的区域要保持原有抑制，不能一并放掉').toBe(false)
  })

  it('焦点在输入框时照旧放行（粘贴菜单）', () => {
    const input = document.createElement('textarea')
    document.body.append(input)
    input.focus()

    expect(document.activeElement).toBe(input)
    dispatchSelectionChange()

    expect(reported.at(-1), '输入框行为不能回归').toBe(true)
  })
})