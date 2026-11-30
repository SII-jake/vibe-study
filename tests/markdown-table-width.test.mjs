// 表格宽度（手机实测：表格只占屏幕约 2/3，左侧贴边、右侧留白）。
//
// 成因：.ds-markdown table 是 width: max-content —— 内容窄就缩到内容宽度，
// 容器的剩余空间全空在右边。口径改为撑满容器，同时保留横向滚动兜底。
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync('web/src/components/markdown/markdown.css', 'utf8')

describe('表格占满可用宽度', () => {
  it('表格不再按内容收窄', () => {
    expect(css).not.toContain('max-width: max-content')
  })

  it('表格宽度撑满容器', () => {
    const block = css.match(/\.ds-markdown table \{[^}]*\}/)
    expect(block).toBeTruthy()
    expect(block[0]).toContain('width: 100%')
  })

  it('外层容器仍可横向滚动（窄屏宽表不能被裁）', () => {
    const wrapper = css.match(/\.markdown-table-wrapper \{[^}]*\}/)
    expect(wrapper).toBeTruthy()
    expect(wrapper[0]).toContain('overflow-x: auto')
  })
})
