// 浮层水平钳位（手机实测：Full Access 菜单左半边飞到窗口外）。
//
// 成因：maxHeight 分支用 right 定位且没做左缘钳位。300px 宽的浮层挂在靠左的
// 锚点上时，右缘对齐锚点右缘会把左缘算成负数。
import { describe, expect, it } from 'vitest'

import { alignLeft, clampLeft, VIEWPORT_PADDING } from '../web/src/components/base/anchored'

const VW = 390

describe('浮层水平钳位', () => {
  it('锚点靠左、浮层比可用宽度窄时，左缘贴锚点且整块在视口内', () => {
    const left = alignLeft({ left: 40, width: 20, right: 60 }, 200, 'start', 0, VW)
    expect(left).toBeGreaterThanOrEqual(VIEWPORT_PADDING)
    expect(left + 200).toBeLessThanOrEqual(VW - VIEWPORT_PADDING)
  })

  it('按右缘对齐时不把左缘推到视口外（手机实测的飞出场景）', () => {
    // 锚点右缘在 60，浮层宽 300：直接算 left 会是 -240
    const left = alignLeft({ left: 40, width: 20, right: 60 }, 300, 'end', 0, VW)
    expect(left).toBe(VIEWPORT_PADDING)
    expect(left + 300).toBeLessThanOrEqual(VW - VIEWPORT_PADDING)
  })

  it('锚点靠右时右缘也不越界', () => {
    const left = alignLeft({ left: 370, width: 20, right: 390 }, 300, 'start', 0, VW)
    expect(left + 300).toBeLessThanOrEqual(VW - VIEWPORT_PADDING)
  })

  it('浮层比视口还宽时退到左内边距，不出现负值', () => {
    const left = clampLeft(-500, 500, VW)
    expect(left).toBe(VIEWPORT_PADDING)
  })

  it('居中对齐同样受两端钳位约束', () => {
    const left = alignLeft({ left: 0, width: 10, right: 10 }, 300, 'center', 0, VW)
    expect(left).toBe(VIEWPORT_PADDING)
    const right = alignLeft({ left: 380, width: 10, right: 390 }, 300, 'center', 0, VW)
    expect(right + 300).toBeLessThanOrEqual(VW - VIEWPORT_PADDING)
  })
})
