/**
 * 输入框的斜杠命令（用户 2026-12-03）。
 *
 * 只做三件纯事，UI 与网络各自负责自己的部分：
 * - `slashQuery`：当前该不该弹菜单、拿什么前缀去筛
 * - `filterSlashCommands`：按前缀筛
 * - `parseSlashCommand`：这条文本到底算不算一条已注册命令
 *
 * 判"算不算命令"必须对着已注册清单来。上游只认自己知道的命令名，
 * 打错的 `/compcat` 当普通消息发出去更符合预期——它至少会得到一句回复，
 * 而不是一个静默失败的请求。
 */

export type SlashCommand = {
  /** 命令名，不含斜杠 */
  name: string
  /** 一句话说明，下拉里显示 */
  description: string
}

/**
 * 输入框里正在敲命令名时返回待匹配前缀，否则 null。
 *
 * 规则：必须在行首、且还没出现空白。已经进到参数区（`/commit -m "x"`）
 * 就把菜单收起——否则用户打字时菜单一直盖在上面。
 */
export const slashQuery = (text: string): string | null => {
  if (!text.startsWith('/')) return null
  const rest = text.slice(1)
  if (/\s/.test(rest)) return null
  return rest
}

/** 按前缀筛命令，大小写不敏感；空前缀给全部。 */
export const filterSlashCommands = <T extends SlashCommand>(
  items: readonly T[],
  query: string,
): T[] => {
  const prefix = query.trim().toLowerCase()
  if (prefix === '') return [...items]
  return items.filter((item) => item.name.toLowerCase().startsWith(prefix))
}

/**
 * 把一条完整文本解析成命令；不是已注册命令就返回 null（交给普通发送）。
 *
 * 允许前后有空白（用户可能粘贴带空格的文本），参数保留原样不再拆。
 */
export const parseSlashCommand = (
  text: string,
  names: ReadonlySet<string>,
): { name: string; args: string } | null => {
  const trimmed = text.trim()
  if (!trimmed.startsWith('/')) return null
  const [rawName, ...rest] = trimmed.slice(1).split(/\s+/)
  const name = (rawName ?? '').toLowerCase()
  if (name === '' || !names.has(name)) return null
  return { name, args: rest.join(' ').trim() }
}
/**
 * 从上游命令清单里挑出要放进下拉的那几条（用户 2026-12-03：只要几个有用的）。
 *
 * 上游会把项目里定义的全部命令都给回来（本仓库 14 条），全铺进手机上的小菜单
 * 反而不好找。这里按固定优先序取交集，只留常用的几条；`compact` 上游不返回，
 * 由调用方作为内置项传进来，永远排第一。
 *
 * 交集为空（比如换了个没写这些命令的项目）就退回上游清单的前若干条——
 * 宁可多几条，也不要给一个空菜单。
 */
export const pickSlashCommands = (
  listed: readonly SlashCommand[],
  builtin: SlashCommand,
  options: { preferred?: readonly string[]; fallbackLimit?: number } = {},
): SlashCommand[] => {
  // 用户 2026-12-03：其余几条他从来不用，只留 continue（compact 由调用方传入）
  const preferred = options.preferred ?? ['continue']
  const limit = options.fallbackLimit ?? 8
  const rest = listed.filter((item) => item.name !== builtin.name)
  const picked = preferred.flatMap((name) => rest.filter((item) => item.name === name))
  const others = picked.length > 0 ? picked : rest.slice(0, limit)
  return [builtin, ...others]
}
