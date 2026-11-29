/** 服务端配置：全部来自环境变量，密钥只在服务进程内存里存在。 */

/** 解析 .env 风格的键值文本，忽略注释与空行。 */
export function parseEnvFile(text) {
  const result = {}
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim()
    if (line === '' || line.startsWith('#')) continue
    const separator = line.indexOf('=')
    if (separator < 0) continue
    const key = line.slice(0, separator).trim()
    const value = line
      .slice(separator + 1)
      .trim()
      .replace(/^(['"])(.*)\1$/, '$2')
      .trim()
    if (key !== '') result[key] = value
  }
  return result
}

/** 归一化上游地址：去尾斜杠；裸域名补 `/v1`，已带版本段的不再追加。 */
export function normalizeBaseUrl(input) {
  const trimmed = (input ?? '').trim().replace(/\/+$/, '')
  if (trimmed === '') return ''
  return /\/v\d+$/.test(trimmed) || /\/api\/\w+\/v\d+$/.test(trimmed) ? trimmed : `${trimmed}/v1`
}

function splitList(input) {
  return (input ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '')
}

export function loadServerConfig(source = process.env) {
  const deepseekKey = (source.DEEPSEEK_KEY ?? '').trim()
  const deepseekBase = stripSlash(source.DEEPSEEK_BASE ?? 'https://api.deepseek.com')
  // 全切官方渠道后只需 DEEPSEEK_KEY：/api/title、/api/health 等仍读
  // baseUrl/apiKey/model 的路径随之指向官方直路；显式配 AI_* 时尊重原值。
  const officialFallback = deepseekKey !== '' && !source.AI_BASE_URL && !source.AI_API_KEY && !source.AI_MODEL
  return {
    baseUrl: officialFallback ? `${deepseekBase}/v1` : normalizeBaseUrl(source.AI_BASE_URL),
    apiKey: officialFallback ? deepseekKey : (source.AI_API_KEY ?? '').trim(),
    model: officialFallback ? 'deepseek-flash' : (source.AI_MODEL ?? '').trim(),
    models: splitList(source.AI_MODELS),
    serperKey: (source.SERPER_KEY ?? '').trim(),
    serperBase: stripSlash(source.SERPER_BASE ?? 'https://google.serper.dev'),
    jinaKey: (source.JINA_KEY ?? '').trim(),
    jinaBase: stripSlash(source.JINA_BASE ?? 'https://r.jina.ai'),
    /** DeepSeek 搜索服务（直连 api.deepseek.com 的 /v1/tools/*），配置后替代 serper+jina。 */
    deepseekKey,
    deepseekBase,
    /** bash/python 工具执行开关：模型在服务器本机跑 shell 命令，仅在受控自用时置 true。 */
    shellTools: (source.SHELL_TOOLS ?? '').trim().toLowerCase() === 'true',
    /** Synergy 实验视图：本机回环的 bridge server 地址，不对外暴露。 */
    synergyBaseUrl: stripSlash(source.SYNERGY_BASE_URL ?? 'http://127.0.0.1:4091'),
    /** Synergy 侧开启 token 时由服务端携带，绝不下发客户端。 */
    synergyToken: (source.SYNERGY_SERVER_TOKEN ?? '').trim(),
    /** 单次上游请求的超时上限（ms）。模型冷启会慢，但挂起的请求不能无限等。 */
    llmTimeoutMs: parseTimeoutMs(source.LLM_TIMEOUT_MS),
    auth: {
      /** 口令为空 = 登录门卫关闭（内网自用）；配置后全站与 API 一律登录后才能访问。 */
      enabled: (source.ACCESS_PASSWORD ?? '').trim() !== '',
      password: (source.ACCESS_PASSWORD ?? '').trim(),
      cookie: (source.AUTH_COOKIE ?? 'vibe_auth').trim() || 'vibe_auth',
      ttlDays: parseTtlDays(source.AUTH_TTL_DAYS),
      secure: (source.AUTH_SECURE ?? 'true').trim().toLowerCase() !== 'false',
    },
  }
}

const DEFAULT_LLM_TIMEOUT_MS = 60_000
const DEFAULT_AUTH_TTL_DAYS = 30

/** 会话有效天数：缺省 30 天；非法输入一律落回默认，登录态不该因手滑变短。 */
function parseTtlDays(raw) {
  if (raw === undefined || raw === '') return DEFAULT_AUTH_TTL_DAYS
  const value = Number(raw)
  if (!Number.isFinite(value) || value <= 0) return DEFAULT_AUTH_TTL_DAYS
  return Math.round(value)
}

/** 合法的正值毫秒数就采用；缺省或非法输入一律落回默认，不静默变体。 */
function parseTimeoutMs(raw) {
  if (raw === undefined || raw === '') return DEFAULT_LLM_TIMEOUT_MS
  const value = Number(raw)
  if (!Number.isFinite(value) || value <= 0) return DEFAULT_LLM_TIMEOUT_MS
  return Math.round(value)
}

/** 工具端点只去尾斜杠，不做版本补齐。 */
export function stripSlash(input) {
  return (input ?? '').trim().replace(/\/+$/, '')
}

/**
 * 服务端配置来源：优先读进程环境；没有 AI_API_KEY 时去读 server/.env。
 * readFileImpl 读不到文件（不存在）时静默落回环境变量，与过去内联在
 * index.mjs 的行为一致；评测 CLI 与启动入口共用这一份判断，不复制。
 */
export function withEnvSource(env = process.env, readFileImpl) {
  if (env.AI_API_KEY) return env
  try {
    const parsed = parseEnvFile(String(readFileImpl()))
    return { ...parsed, ...env }
  } catch {
    return env
  }
}

export function isConfigured(config) {
  // 官方渠道（deepseekKey 直连 api.deepseek.com，模型固定 deepseek-flash）或
  // 旧自编排渠道（apiKey+model 走兼容网关），任一可用即视为已配置。
  return (config.deepseekKey ?? '') !== '' || (config.apiKey !== '' && config.model !== '')
}
