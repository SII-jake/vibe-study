// @vitest-environment jsdom
/**
 * 输入框里的斜杠命令（用户 2026-12-03：加 /compact，顺便给几个常用命令做下拉）。
 *
 * 三条纯逻辑先定契约：什么时候弹菜单、输入过滤、什么算"一条合法命令"。
 * 这几条决定"打普通消息不能误弹、命令名打错不能当命令发"。
 */
import { describe, expect, it } from 'vitest'

import {
  filterSlashCommands,
  parseSlashCommand,
  pickSlashCommands,
  slashQuery,
  type SlashCommand,
} from '../web/src/agent/slash.js'

const COMMANDS: SlashCommand[] = [
  { name: 'compact', description: '压缩会话历史' },
  { name: 'commit', description: '提交改动' },
  { name: 'continue', description: '继续上次' },
]

describe('slashQuery：决定菜单弹不弹', () => {
  it('不在行首的斜杠不算命令', () => {
    expect(slashQuery('看下 a/b 这个路径')).toBeNull()
    expect(slashQuery('  /compact')).toBeNull()
  })

  it('打普通文字不弹', () => {
    expect(slashQuery('帮我看看这个报错')).toBeNull()
    expect(slashQuery('')).toBeNull()
  })

  it('行首一个斜杠就开始匹配，空字符串代表刚敲下斜杠', () => {
    expect(slashQuery('/')).toBe('')
    expect(slashQuery('/co')).toBe('co')
  })

  it('已经用空格进到参数里，菜单收起', () => {
    expect(slashQuery('/commit -m "x"')).toBeNull()
    expect(slashQuery('/compact ')).toBeNull()
  })
})

describe('filterSlashCommands：按前缀筛', () => {
  it('空前缀给全部', () => {
    expect(filterSlashCommands(COMMANDS, '')).toHaveLength(3)
  })

  it('前缀匹配且大小写不敏感', () => {
    expect(filterSlashCommands(COMMANDS, 'co').map((item) => item.name)).toEqual(['compact', 'commit', 'continue'])
    expect(filterSlashCommands(COMMANDS, 'COM').map((item) => item.name)).toEqual(['compact', 'commit'])
    expect(filterSlashCommands(COMMANDS, 'cont').map((item) => item.name)).toEqual(['continue'])
  })

  it('匹配不上就是空列表，不是全部', () => {
    expect(filterSlashCommands(COMMANDS, 'zzz')).toEqual([])
  })
})

describe('parseSlashCommand：什么算命令', () => {
  const names = new Set(COMMANDS.map((item) => item.name))

  it('不认识的斜杠文本不当命令，照常发出去', () => {
    expect(parseSlashCommand('/nope', names)).toBeNull()
    expect(parseSlashCommand('/compactx', names)).toBeNull()
  })

  it('普通消息一律不是命令', () => {
    expect(parseSlashCommand('帮我压缩一下', names)).toBeNull()
    expect(parseSlashCommand('', names)).toBeNull()
  })

  it('认识的就拆成名与参数，参数保留原样', () => {
    expect(parseSlashCommand('/compact', names)).toEqual({ name: 'compact', args: '' })
    expect(parseSlashCommand('  /commit -m "fix x"  ', names)).toEqual({
      name: 'commit',
      args: '-m "fix x"',
    })
  })
})
describe('pickSlashCommands：只留几条常用的', () => {
  const compact = { name: 'compact', description: '压缩会话历史' }
  const listed: SlashCommand[] = [
    { name: 'init', description: 'a' },
    { name: 'review', description: 'b' },
    { name: 'commit', description: 'c' },
    { name: 'rmslop', description: 'd' },
    { name: 'note', description: 'e' },
    { name: 'start', description: 'f' },
    { name: 'image-gen', description: 'g' },
  ]

  it('compact 永远第一，其余按固定优先序取交集', () => {
    const picked = pickSlashCommands(listed, compact, { preferred: ['commit', 'init'] })
    expect(picked.map((item) => item.name)).toEqual(['compact', 'commit', 'init'])
  })

  it('不把整份清单铺进来', () => {
    const picked = pickSlashCommands(listed, compact, { preferred: ['commit'] })
    expect(picked).toHaveLength(2)
    expect(picked.map((item) => item.name)).not.toContain('image-gen')
  })

  it('交集为空时退回上游清单前几条，不给空菜单', () => {
    const picked = pickSlashCommands(listed, compact, { preferred: ['nope'], fallbackLimit: 3 })
    expect(picked.map((item) => item.name)).toEqual(['compact', 'init', 'review', 'commit'])
  })

  it('上游已经带 compact 时不重复', () => {
    const picked = pickSlashCommands([compact, ...listed], compact, { preferred: ['commit'] })
    expect(picked.filter((item) => item.name === 'compact')).toHaveLength(1)
  })
})

describe('默认清单只留 compact 与 continue', () => {
  it('不传 preferred 时只有这两条（用户 2026-12-03：其余从不用）', () => {
    const compact = { name: 'compact', description: '压缩' }
    const listed: SlashCommand[] = [
      { name: 'init', description: 'a' },
      { name: 'review', description: 'b' },
      { name: 'commit', description: 'c' },
      { name: 'note', description: 'd' },
      { name: 'continue', description: 'e' },
    ]
    expect(pickSlashCommands(listed, compact).map((item) => item.name)).toEqual(['compact', 'continue'])
  })
})
