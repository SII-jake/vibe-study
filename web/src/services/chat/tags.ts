import type { SessionSummary } from './types.js'

/**
 * 会话标签树（用户 2026-12-21）：标签是层级路径（如「编程/前端」），
 * 侧栏快捷筛选按树节点选父即覆盖整棵子树。
 */
export type TagTreeNode = {
  path: string
  name: string
  /** 带该标签或其子标签的会话数 */
  count: number
  children: TagTreeNode[]
}

/** 由会话摘要的标签路径构建标签树（父节点计数覆盖整棵子树） */
export const buildTagTree = (sessions: SessionSummary[]): TagTreeNode[] => {
  const counts = new Map<string, Set<string>>()
  for (const session of sessions) {
    for (const tag of session.tags ?? []) {
      if (typeof tag !== 'string') continue
      const segments = tag
        .split('/')
        .map((segment) => segment.trim())
        .filter(Boolean)
      for (let index = 1; index <= segments.length; index += 1) {
        const path = segments.slice(0, index).join('/')
        if (!counts.has(path)) counts.set(path, new Set())
        counts.get(path)!.add(session.id)
      }
    }
  }
  const nodes = new Map<string, TagTreeNode>()
  for (const path of counts.keys()) {
    nodes.set(path, { path, name: path.split('/').at(-1) ?? path, count: 0, children: [] })
  }
  const roots: TagTreeNode[] = []
  for (const [path, node] of nodes) {
    node.count = counts.get(path)!.size
    const slash = path.lastIndexOf('/')
    const parent = slash >= 0 ? nodes.get(path.slice(0, slash)) : undefined
    if (parent) parent.children.push(node)
    else roots.push(node)
  }
  const sortNodes = (list: TagTreeNode[]) => {
    list.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-Hans-CN'))
    for (const node of list) sortNodes(node.children)
  }
  sortNodes(roots)
  return roots
}

export const findTagNode = (tree: TagTreeNode[], path: string | null): TagTreeNode | null => {
  if (!path) return null
  for (const node of tree) {
    if (node.path === path) return node
    const child = findTagNode(node.children, path)
    if (child) return child
  }
  return null
}

/** 会话是否带该标签或其子标签；tag 为 null 时匹配全部 */
export const sessionMatchesTag = (session: SessionSummary, tag: string | null): boolean => {
  if (!tag) return true
  return (session.tags ?? []).some((item) => item === tag || item.startsWith(`${tag}/`))
}

/** 手动编辑标签时的规整：斜杠层级、去空白与井号、最多 3 级、去重（大小写不敏感） */
export const normalizeManualTags = (raw: string[]): string[] => {
  const tags: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const segments = item
      .trim()
      .replace(/^#+/, '')
      .replace(/／/g, '/')
      .replace(/\s+/g, ' ')
      .split('/')
      .map((segment) => segment.trim())
      .filter(Boolean)
      .slice(0, 3)
    const tag = segments.join('/').slice(0, 32)
    if (tag === '') continue
    const key = tag.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    tags.push(tag)
  }
  return tags
}

/** 标签树 → 全部路径（供编辑标签时提示已有标签） */
export const flattenTagPaths = (tree: TagTreeNode[]): string[] => {
  const paths: string[] = []
  const visit = (nodes: TagTreeNode[]) => {
    for (const node of nodes) {
      paths.push(node.path)
      visit(node.children)
    }
  }
  visit(tree)
  return paths
}
