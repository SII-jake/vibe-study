/**
 * 会话自动打标签（用户 2026-12-21）。
 *
 * 服务端按 /api/nodes 同步快照批量打标签：只读取用户消息（省 token），
 * 每个会话最多一次模型请求；标签是树状路径（如「编程/前端」），提示词带上
 * 已有标签树尽量复用。没有标签的会话要打，有标签的只有新增 ≥3 条消息才重打；
 * 每晚（Asia/Shanghai 22:00 起）自动跑一次。
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export const RETAG_MIN_NEW_MESSAGES = 3
export const MAX_TAGS_PER_SESSION = 3
const MAX_TAG_DEPTH = 3
const MAX_TAG_LENGTH = 32
const MAX_TEXT_MESSAGES = 6
const MAX_CHARS_PER_MESSAGE = 160
const MAX_TEXT_TOTAL = 1200
const NIGHTLY_HOUR = 22
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000

/** 追问消息的提问本体（与前端 laneTitle.askQuestionText 同口径，不含协议前缀） */
export const askQuestionText = (message) => {
  const content = typeof message?.content === 'string' ? message.content : ''
  if (!message?.ask) return content
  return content.split('我的追问：').at(-1)?.trim() ?? content
}

/**
 * 只收集用户消息里的提问文本：每条截断、总量封顶；消息很多时取前几条 + 最后 2 条。
 */
export const collectUserTexts = (
  session,
  {
    maxMessages = MAX_TEXT_MESSAGES,
    maxCharsPerMessage = MAX_CHARS_PER_MESSAGE,
    maxTotal = MAX_TEXT_TOTAL,
  } = {},
) => {
  const all = []
  for (const message of Array.isArray(session?.messages) ? session.messages : []) {
    if (message?.role !== 'user') continue
    const text = askQuestionText(message).replace(/\s+/g, ' ').trim()
    if (text !== '') all.push(text)
  }
  const picked =
    all.length <= maxMessages ? all : [...new Set([...all.slice(0, maxMessages - 2), ...all.slice(-2)])]
  const texts = []
  let total = 0
  for (const text of picked) {
    const clipped = text.length > maxCharsPerMessage ? `${text.slice(0, maxCharsPerMessage)}…` : text
    if (texts.length > 0 && total + clipped.length > maxTotal) break
    texts.push(clipped)
    total += clipped.length
  }
  return texts
}

/**
 * 由全部会话的标签路径构建标签树：节点 count 为带该标签或其子标签的会话数。
 * 子节点按会话数降序、名称升序排列。
 */
export const buildTagTree = (sessions) => {
  const counts = new Map()
  for (const session of Array.isArray(sessions) ? sessions : []) {
    const tags = Array.isArray(session?.tags) ? session.tags : []
    for (const tag of tags) {
      if (typeof tag !== 'string') continue
      const segments = tag
        .split('/')
        .map((segment) => segment.trim())
        .filter(Boolean)
      for (let index = 1; index <= segments.length; index += 1) {
        const path = segments.slice(0, index).join('/')
        if (!counts.has(path)) counts.set(path, new Set())
        counts.get(path).add(session.id)
      }
    }
  }
  const nodes = new Map()
  for (const path of counts.keys()) {
    nodes.set(path, { path, name: path.split('/').at(-1), count: 0, children: [] })
  }
  const roots = []
  for (const [path, node] of nodes) {
    node.count = counts.get(path).size
    const slash = path.lastIndexOf('/')
    const parent = slash >= 0 ? nodes.get(path.slice(0, slash)) : null
    if (parent) parent.children.push(node)
    else roots.push(node)
  }
  const sortNodes = (list) => {
    list.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-Hans-CN'))
    for (const node of list) sortNodes(node.children)
  }
  sortNodes(roots)
  return roots
}

export const flattenTagPaths = (tree) => {
  const paths = []
  const visit = (nodes) => {
    for (const node of nodes) {
      paths.push(node.path)
      visit(node.children)
    }
  }
  visit(tree)
  return paths
}

/**
 * 是否需要打标签：没有标签的要打；有标签的只有新增消息达到阈值才重打。
 * 没有用户消息的会话无从判断主题，跳过。
 */
export const sessionNeedsTagging = (session) => {
  if (!session || !Array.isArray(session.messages)) return false
  const hasUser = session.messages.some(
    (message) => message?.role === 'user' && askQuestionText(message).trim() !== '',
  )
  if (!hasUser) return false
  const tags = Array.isArray(session.tags)
    ? session.tags.filter((tag) => typeof tag === 'string' && tag.trim() !== '')
    : []
  if (tags.length === 0) return true
  const taggedCount = Number.isInteger(session.taggedMessageCount) ? session.taggedMessageCount : 0
  return session.messages.length - taggedCount >= RETAG_MIN_NEW_MESSAGES
}

/** 从模型回复文本里解析 JSON 字符串数组（兼容代码块包裹）；无法解析返回 null */
export const parseTagResponse = (text) => {
  if (typeof text !== 'string') return null
  const cleaned = text.replace(/```[a-zA-Z]*/g, '').replace(/```/g, '')
  const start = cleaned.indexOf('[')
  const end = cleaned.lastIndexOf(']')
  if (start < 0 || end <= start) return null
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1))
    if (!Array.isArray(parsed)) return null
    return parsed.filter((item) => typeof item === 'string')
  } catch {
    return null
  }
}

const cleanTag = (raw) => {
  if (typeof raw !== 'string') return ''
  const segments = raw
    .trim()
    .replace(/^#+/, '')
    .replace(/／/g, '/')
    .replace(/\s+/g, ' ')
    .split('/')
    .map((segment) => segment.trim())
    .filter(Boolean)
    .slice(0, MAX_TAG_DEPTH)
  return segments.join('/').slice(0, MAX_TAG_LENGTH)
}

/**
 * 规整模型返回的标签：复用已有标签（大小写不敏感；单级标签唯一命中已有路径末级时
 * 复用完整路径）、去重、最多 3 个、同一会话里父子路径只留更具体的子路径。
 */
export const normalizeTags = (rawTags, existingPaths = []) => {
  if (!Array.isArray(rawTags)) return []
  const exact = new Map()
  const byLeaf = new Map()
  for (const path of Array.isArray(existingPaths) ? existingPaths : []) {
    if (typeof path !== 'string' || path.trim() === '') continue
    const lower = path.toLowerCase()
    if (!exact.has(lower)) exact.set(lower, path)
    const leaf = path.split('/').at(-1).toLowerCase()
    const list = byLeaf.get(leaf) ?? []
    if (!list.includes(path)) list.push(path)
    byLeaf.set(leaf, list)
  }
  const tags = []
  const seen = new Set()
  for (const raw of rawTags) {
    const cleaned = cleanTag(raw)
    if (cleaned === '') continue
    let tag = exact.get(cleaned.toLowerCase())
    if (!tag && !cleaned.includes('/')) {
      const candidates = byLeaf.get(cleaned.toLowerCase()) ?? []
      if (candidates.length === 1) tag = candidates[0]
    }
    if (!tag) tag = cleaned
    const key = tag.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    tags.push(tag)
    if (tags.length >= MAX_TAGS_PER_SESSION) break
  }
  return tags.filter(
    (tag) =>
      !tags.some(
        (other) => other !== tag && other.toLowerCase().startsWith(`${tag.toLowerCase()}/`),
      ),
  )
}

const TAG_SYSTEM_PROMPT = `你是一个对话分类助手。请根据对话标题、用户在一个对话里提出的问题，以及这个对话当前的标签，为这个对话选择 1-3 个中文标签。
标签是树状目录路径，用 / 分隔层级（例如 编程/前端、学习/数学），每级 2-6 个字，最多 3 级。
规则：
1. 优先复用「已有标签」里的完整路径：只要已有标签能概括这个对话，就直接使用它，不要新建近义标签。
2. 「当前标签」是这个对话上次打的标签：仍然合适就保留；不合适可替换；新增内容改变主题时相应调整。
3. 只有确实没有合适的已有标签时，才创建新标签；新标签要简短、通用，便于以后复用。
4. 只依据对话标题、用户提出的问题与当前标签判断主题。
5. 只输出一个 JSON 字符串数组，不要输出任何解释或其它文字，例如：["学习/数学", "编程"]。`

/** 单个会话的提示词：会话标题 + 当前标签 + 已有标签树 + 用户问题（不含回答正文） */
export const buildTagPrompt = (session, tree) => {
  const existing = flattenTagPaths(tree)
  const existingText = existing.length > 0 ? existing.map((path) => `- ${path}`).join('\n') : '（暂无）'
  const title = (typeof session?.title === 'string' ? session.title.trim() : '') || '（无标题）'
  const currentTags = (Array.isArray(session?.tags) ? session.tags : []).filter(
    (tag) => typeof tag === 'string' && tag.trim() !== '',
  )
  const currentText = currentTags.length > 0 ? currentTags.join('、') : '（无）'
  const texts = collectUserTexts(session)
  const questionLines = texts.map((text, index) => `${index + 1}. ${text}`).join('\n')
  return {
    system: TAG_SYSTEM_PROMPT,
    user: `对话标题：${title}\n当前标签：${currentText}\n\n已有标签：\n${existingText}\n\n这个对话中用户提过的问题：\n${questionLines}\n\n请输出这个对话的标签 JSON 数组：`,
  }
}

/** 上海时间（UTC+8，无夏令时）：日期键与小时 */
export const shanghaiClock = (date = new Date()) => {
  const shifted = new Date(date.getTime() + SHANGHAI_OFFSET_MS)
  return { dateKey: shifted.toISOString().slice(0, 10), hour: shifted.getUTCHours() }
}

/** 到点且今晚还没跑过 → 触发一次夜间运行；返回是否触发 */
export const tickNightly = (runner, now = new Date(), hour = NIGHTLY_HOUR) => {
  const clock = shanghaiClock(now)
  if (clock.hour < hour) return false
  if (runner.lastNightlyDate() === clock.dateKey) return false
  void runner.run({ reason: 'nightly' })
  return true
}

/** 定时检查夜间触发（默认每 5 分钟看一眼；启动时立即检查一次） */
export const createAutoTagScheduler = (
  runner,
  { now = () => new Date(), hour = NIGHTLY_HOUR, intervalMs = 5 * 60 * 1000 } = {},
) => {
  const tick = () => {
    tickNightly(runner, now(), hour)
  }
  const timer = setInterval(tick, intervalMs)
  timer.unref?.()
  tick()
  return () => clearInterval(timer)
}

/** 向模型请求一次标签文本（兼容 SSE 流与普通 JSON 响应） */
const readTagText = async ({ config, fetchImpl, system, user, timeoutMs }) => {
  const response = await fetchImpl(`${config.deepseekBase}/anthropic/v1/messages`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': config.deepseekKey,
    },
    body: JSON.stringify({
      model: config.model || 'deepseek-flash',
      system,
      messages: [{ role: 'user', content: user }],
      thinking: { type: 'disabled' },
      safety_check: { level: 'high' },
      stream: true,
    }),
    signal: AbortSignal.timeout(timeoutMs ?? 60_000),
  })
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(`上游返回 ${response.status}${detail ? `：${detail.slice(0, 200)}` : ''}`)
  }
  const contentType = response.headers?.get?.('content-type') ?? ''
  if (contentType.includes('application/json')) {
    const payload = await response.json()
    return (Array.isArray(payload?.content) ? payload.content : [])
      .filter((block) => block?.type === 'text')
      .map((block) => block.text ?? '')
      .join('')
  }
  if (!response.body) return ''
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let text = ''
  const handleLine = (line) => {
    if (!line.startsWith('data:')) return
    const data = line.slice(5).trim()
    if (data === '') return
    let event
    try {
      event = JSON.parse(data)
    } catch {
      return
    }
    if (event?.type === 'error') {
      throw new Error(event.error?.message ?? '上游返回错误')
    }
    if (event?.type === 'content_block_delta' && event.delta?.type === 'text_delta') {
      text += event.delta.text ?? ''
    }
  }
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let index
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).replace(/\r$/, '')
      buffer = buffer.slice(index + 1)
      handleLine(line)
    }
  }
  buffer += decoder.decode()
  if (buffer !== '') handleLine(buffer.replace(/\r$/, ''))
  return text
}

/** 把标签写回节点快照（乐观锁冲突时基于最新快照重试） */
export const applyNodeTags = (nodeStore, id, tags, taggedMessageCount) => {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const version = nodeStore.getVersion()
    const nodes = nodeStore.getNodes()
    let changed = false
    const next = nodes.map((node) => {
      if (node.id !== id) return node
      changed = true
      return { ...node, tags, taggedMessageCount }
    })
    if (!changed) return false
    const result = nodeStore.save(next, version)
    if (result.ok) return true
  }
  return false
}

const readStateFile = (stateFile) => {
  if (!stateFile) return {}
  try {
    const parsed = JSON.parse(readFileSync(stateFile, 'utf8'))
    return typeof parsed === 'object' && parsed !== null ? parsed : {}
  } catch {
    return {}
  }
}

const writeStateFile = (stateFile, state) => {
  if (!stateFile) return
  try {
    mkdirSync(dirname(stateFile), { recursive: true })
    const tempPath = `${stateFile}.tmp`
    writeFileSync(tempPath, JSON.stringify(state), 'utf8')
    renameSync(tempPath, stateFile)
  } catch {
    // 状态文件写失败不影响主流程
  }
}

export const createAutoTagRunner = ({
  nodeStore,
  config,
  fetchImpl = fetch,
  now = () => new Date(),
  stateFile = null,
  log = () => {},
}) => {
  let running = false
  let status = {
    running: false,
    total: 0,
    done: 0,
    tagged: 0,
    skipped: 0,
    failed: 0,
    lastRunAt: null,
    lastResult: null,
  }
  let nightlyDate = readStateFile(stateFile).nightlyDate ?? null

  const snapshot = () => ({
    ...status,
    lastResult: status.lastResult ? { ...status.lastResult } : null,
  })

  const run = async ({ reason = 'manual' } = {}) => {
    if (running) return snapshot()
    if ((config?.deepseekKey ?? '') === '') {
      status = {
        ...status,
        running: false,
        lastResult: {
          reason,
          total: 0,
          tagged: 0,
          skipped: 0,
          failed: 0,
          error: '服务端未配置 DEEPSEEK_KEY',
        },
      }
      return snapshot()
    }
    running = true
    if (reason === 'nightly') {
      nightlyDate = shanghaiClock(now()).dateKey
      writeStateFile(stateFile, { ...readStateFile(stateFile), nightlyDate })
    }
    status = {
      running: true,
      total: 0,
      done: 0,
      tagged: 0,
      skipped: 0,
      failed: 0,
      lastRunAt: status.lastRunAt,
      lastResult: null,
    }
    try {
      const targets = nodeStore.getNodes().filter(sessionNeedsTagging)
      status.total = targets.length
      for (const target of targets) {
        const current = nodeStore.getNodes().find((node) => node.id === target.id)
        if (!current || !sessionNeedsTagging(current)) {
          status.skipped += 1
          status.done += 1
          continue
        }
        try {
          const tree = buildTagTree(nodeStore.getNodes())
          const { system, user } = buildTagPrompt(current, tree)
          const text = await readTagText({
            config,
            fetchImpl,
            system,
            user,
            timeoutMs: config.llmTimeoutMs,
          })
          const tags = normalizeTags(parseTagResponse(text) ?? [], flattenTagPaths(tree))
          if (tags.length === 0) {
            status.failed += 1
            log(`[auto-tag] ${current.id} 模型未返回可用标签`)
          } else if (applyNodeTags(nodeStore, current.id, tags, current.messages.length)) {
            status.tagged += 1
          } else {
            status.failed += 1
          }
        } catch (error) {
          status.failed += 1
          log(`[auto-tag] ${current.id} 失败：${error instanceof Error ? error.message : String(error)}`)
        }
        status.done += 1
      }
      status.lastRunAt = now().getTime()
      status.lastResult = {
        reason,
        finishedAt: status.lastRunAt,
        total: status.total,
        tagged: status.tagged,
        skipped: status.skipped,
        failed: status.failed,
        error: null,
      }
    } finally {
      running = false
      status.running = false
    }
    return snapshot()
  }

  return {
    run,
    status: snapshot,
    lastNightlyDate: () => nightlyDate,
  }
}
