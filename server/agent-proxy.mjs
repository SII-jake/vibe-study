import { stripSlash } from './config.mjs'

/**
 * Synergy 转发层：把手机的 /api/agent/* 映射到本机回环的 Synergy Runtime。
 *
 * 为什么是白名单而不是整段透传：Synergy 有三百多个端点，含 /global/dispose、
 * /global/storage/*、/config 写入、DELETE /session/{id} 这类管理动作。整段透传
 * 等于把「持有共享口令即可销毁 runtime」开放到公网入口。这里逐条显式映射，
 * 未列出的路径一律 404，新增能力必须显式扩表。
 *
 * 安全边界：上游地址与 token 只存在于本服务，客户端不能指定目标，也不能用
 * 自带的 authorization 冒充（会被服务端 token 覆盖或清除）。
 */

/** 请求体上限：与主 handler 同量级即可；Synergy 的 prompt 也带不了这么大。 */
const DEFAULT_MAX_BODY_BYTES = 32 * 1024 * 1024

/** 路径段只接受安全字符：挡住斜杠与编码后的分隔符。 */
const SEGMENT = /^[A-Za-z0-9_-]+$/

/**
 * 允许点的路径段：资产 id 形如 `3c6ed5fc41c950bf.png`，按 SEGMENT 会整条被拒。
 * 放开点的同时仍禁点段——含 `..` 一律不受理，配合"不接受斜杠"就没有穿目录的余地。
 */
const SEGMENT_DOTTED = /^[A-Za-z0-9_.-]+$/

const segmentSafe = (part) => SEGMENT.test(part) || (SEGMENT_DOTTED.test(part) && !part.includes('..'))

/**
 * 路径段安全性：额外接受百分号编码（中文文件名、空格）。
 *
 * 之前只认 `[A-Za-z0-9_.-]`，于是 `%E4%B8%AD%E6%96%87.html` 这类编码段整条被拒，
 * 表现为「未知路径」404——中文名的文件在应用内打不开（用户 2026-12-15 报的错）。
 * 解码后再判：分隔符、点段、空段仍然拒，不因为放开编码就给穿目录留口子。
 */
const segmentAllowed = (part) => {
  if (!part.includes('%')) return segmentSafe(part)
  let decoded
  try {
    decoded = decodeURIComponent(part)
  } catch {
    return false
  }
  if (decoded === '' || decoded === '.' || decoded === '..') return false
  if (decoded.length > 255) return false
  return !/[\/\\\0]/.test(decoded)
}

/** 权限档位的合法值，与上游 ControlProfile 枚举一致。 */
const CONTROL_PROFILES = ['guarded', 'autonomous', 'full_access']

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload)
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  })
  response.end(body)
}

function readBody(request, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    request.on('data', (chunk) => {
      size += chunk.length
      if (size > maxBytes) {
        chunks.length = 0
        reject(Object.assign(new Error('请求体过大'), { tooLarge: true }))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    // 返回 Buffer 而不是字符串：上传是 multipart，里面有图片二进制，
    // 早先这里统一 toString('utf8')，非 UTF-8 字节会被替换成 U+FFFD，文件就废了。
    request.on('end', () => resolve(Buffer.concat(chunks)))
    request.on('error', reject)
  })
}

/** 把手机侧的查询串按白名单重写：只透传上游认得的键，其余丢弃。 */
function queryOf(searchParams, keys) {
  const out = new URLSearchParams()
  for (const key of keys) {
    const value = searchParams.get(key)
    if (value !== null && value !== '') out.set(key, value)
  }
  return out.toString()
}

const SCOPE_KEYS = ['scopeID', 'directory']

/**
 * 上游 raw 路由的 scope 段：base64url(scopeID)。
 *
 * 编码规则只留在这一处：客户端只传 scopeID，不自己编码。上游对不合法的
 * scope 段回 400 ScopeRequired（实测），所以编码错了会表现为"文件下不了"。
 */
function scopeTokenOf(scopeID) {
  return Buffer.from(scopeID, 'utf8').toString('base64url')
}

/**
 * 工作区相对路径里，任何一段都不许穿越。
 *
 * 上游自己也会拦（Access denied: path traversal），但在这里先挡：非法路径
 * 根本不该离开本服务。
 */
function unsafeWorkspacePath(path) {
  if (path === '' || path.includes('\0')) return true
  if (path.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(path)) return true
  return path.split(/[\\/]+/).some((segment) => segment === '..')
}

/** 路由表：每项负责匹配形状、重写目标路径与查询串，可改写请求体。 */
const ROUTES = [
  {
    method: 'GET',
    match: (parts) => (parts.length === 1 && parts[0] === 'projects' ? {} : null),
    rewrite: (_m, { query }) => ({ path: '/scope', query }),
  },
  {
    method: 'GET',
    /**
     * 跨项目「最近」。
     *
     * 必须走 /global/recent 而不是 /global/session：后者每条只有
     * id/title/scope/time/lastExchange，没有 completionNotice，侧栏也就没法标出
     * "哪个会话已经跑完了"——那正是要解决的问题。前者每条带 completionNotice
     * 与整个列表的 unreadCompletionCount。
     *
     * parentOnly=true 固定带上：否则 Cortex/被委派的子会话会混进"最近"。
     */
    match: (parts) => (parts.length === 1 && parts[0] === 'recent' ? {} : null),
    rewrite: (_m, { query }) => {
      const limit = Math.min(Math.max(Number(query.get('limit') ?? 10) || 10, 1), 50)
      const params = new URLSearchParams({ parentOnly: 'true', limit: String(limit) })
      return { path: '/global/recent', query: params.toString() }
    },
    /**
     * 字段归一。/global/recent 给的是扁平的 scopeID / updatedAt / lastActivityAt，
     * 而 /session 的条目是嵌套的 scope / time。前端不该为两个列表写两套读法，
     * 这里一次换成本视图统一的形状，顺便不再把内部字段漏给客户端。
     */
    transformResponse: (payload) => {
      const items = Array.isArray(payload?.items) ? payload.items : []
      return {
        items: items.map((item) => ({
          id: item?.id,
          title: typeof item?.title === 'string' ? item.title : '',
          scope:
            typeof item?.scopeID === 'string'
              ? { id: item.scopeID, ...(typeof item.scopeType === 'string' ? { type: item.scopeType } : {}) }
              : undefined,
          time: { created: item?.createdAt, updated: item?.updatedAt ?? item?.lastActivityAt },
          ...(item?.completionNotice ? { completionNotice: item.completionNotice } : {}),
        })),
        unreadCompletionCount:
          typeof payload?.unreadCompletionCount === 'number' ? payload.unreadCompletionCount : 0,
      }
    },
  },
  {
    method: 'GET',
    /**
     * 跨项目会话状态表。
     *
     * 只回非空闲的会话（实测量级 278 字节），所以"从表里消失"本身就是
     * "这一轮跑完了"的信号。跨项目只能靠它：/event 是按 scope 的，
     * 别的项目里跑完的事件到不了当前订阅。
     */
    match: (parts) => (parts.length === 1 && parts[0] === 'status' ? {} : null),
    rewrite: () => ({ path: '/global/session/status', query: '' }),
  },
  {
    method: 'GET',
    match: (parts) => (parts.length === 1 && parts[0] === 'sessions' ? {} : null),
    rewrite: (_m, { query }) => ({ path: '/session', query: queryOf(query, SCOPE_KEYS) }),
  },
  {
    method: 'POST',
    match: (parts) => (parts.length === 1 && parts[0] === 'sessions' ? {} : null),
    rewrite: (_m, { query }) => ({ path: '/session', query: queryOf(query, SCOPE_KEYS) }),
    // 档位可由客户端指定（输入框里有选择器），但只认三个合法值；
    // 不传或传错一律回落 full_access——实验区全程无人值守，guarded 会卡住等人批准。
    transformBody: (body) => {
      const out = { ...body }
      const requested = body && typeof body.controlProfile === 'string' ? body.controlProfile : ''
      out.controlProfile = CONTROL_PROFILES.includes(requested) ? requested : 'full_access'
      return out
    },
  },
  {
    method: 'GET',
    match: (parts) => (parts.length === 1 && parts[0] === 'agents' ? {} : null),
    /**
     * 可选 agent 清单。
     *
     * 上游 /agent 实测返回 54 个 / 524 KB，每条都带完整系统提示词（pico 单条
     * prompt 就 2 KB）。原样给手机会白花几百 KB 流量，还可能撑爆内存。
     * 这里不只裁剪字段，还要筛掉不该给人选的：hidden 是内部专用（compaction、
     * title、summary 等），subagent 是被委派的执行者，不是主对话的选择。
     */
    rewrite: (_m, { query }) => ({ path: '/agent', query: queryOf(query, SCOPE_KEYS) }),
    transformResponse: (payload) => {
      if (!Array.isArray(payload)) return payload
      return payload
        .filter((item) => item && item.hidden !== true && item.mode === 'primary')
        .map((item) => ({
          name: item.name,
          description: typeof item.description === 'string' ? item.description : '',
        }))
    },
  },
  {
    method: 'GET',
    match: (parts) => (parts.length === 1 && parts[0] === 'profiles' ? {} : null),
    // 只有三条，原样转发：label 与 description 是给人看的，由上游统一维护
    rewrite: () => ({ path: '/control-profiles', query: '' }),
  },
  {
    method: 'PATCH',
    match: (parts) => (parts.length === 2 && parts[0] === 'sessions' ? { sessionID: parts[1] } : null),
    rewrite: ({ sessionID }, { query }) => ({
      path: `/session/${sessionID}`,
      query: queryOf(query, SCOPE_KEYS),
    }),
    /**
     * 改会话档位，以及清未读角标。
     *
     * PATCH 同一个端点还能改标题、标签、归档、模型覆盖，这里只放这两个字段——
     * 本视图没有那些操作，放开等于给客户端多开权限面。
     *
     * completionNotice 只认 unread:false 一个方向：清角标是打开会话时的自然动作，
     * 而让客户端把未读数调大没有任何用途，只可能是误用。
     */
    transformBody: (body) => {
      const out = {}
      if (body && typeof body === 'object' && 'controlProfile' in body) {
        const requested = typeof body.controlProfile === 'string' ? body.controlProfile : ''
        if (!CONTROL_PROFILES.includes(requested)) {
          return { invalid: `controlProfile 只能是 ${CONTROL_PROFILES.join(' / ')}` }
        }
        out.controlProfile = requested
      }
      if (body && typeof body === 'object' && body.completionNotice !== undefined) {
        if (body.completionNotice?.unread !== false) {
          return { invalid: 'completionNotice 只支持 unread: false' }
        }
        out.completionNotice = { unread: false }
      }
      if (Object.keys(out).length === 0) return { invalid: '没有可改的字段' }
      return out
    },
  },
  {
    /**
     * 跨项目搜索会话（输入框 @ 引用用）。
     *
     * 上游 /global/session 支持按标题模糊匹配（search），parentOnly 固定 true，
     * 免得 Cortex / 被委派的子会话混进候选。字段归一到与 /recent 同一形状，
     * 前端不必为两处写两套读法。
     */
    method: 'GET',
    match: (parts) => (parts.length === 1 && parts[0] === 'sessions-search' ? {} : null),
    rewrite: (_m, { query }) => {
      const search = (query.get('search') ?? '').trim()
      const limit = Math.min(Math.max(Number(query.get('limit') ?? 10) || 10, 1), 30)
      const params = new URLSearchParams({
        parentOnly: 'true',
        limit: String(limit),
        sortBy: 'updated',
        sortDir: 'desc',
      })
      if (search !== '') params.set('search', search)
      return { path: '/global/session', query: params.toString() }
    },
    transformResponse: (payload) => {
      const rows = Array.isArray(payload?.data) ? payload.data : []
      return {
        items: rows.map((item) => ({
          id: item?.id,
          title: typeof item?.title === 'string' ? item.title : '',
          scope:
            item?.scope && typeof item.scope.id === 'string'
              ? {
                  id: item.scope.id,
                  ...(typeof item.scope.name === 'string' ? { name: item.scope.name } : {}),
                }
              : undefined,
          time: { updated: item?.time?.updated },
        })),
      }
    },
  },
  {
    method: 'GET',
    // 单会话详情。不能靠 /global/session 顶替：它只回 id/scope/title/time/lastExchange
    // 五个字段，没有 modelSelection，界面因而显示不出当前模型。
    match: (parts) => (parts.length === 2 && parts[0] === 'sessions' ? { sessionID: parts[1] } : null),
    rewrite: ({ sessionID }, { query }) => ({
      path: `/session/${sessionID}`,
      query: queryOf(query, SCOPE_KEYS),
    }),
  },
  {
    method: 'GET',
    match: (parts) =>
      parts.length === 3 && parts[0] === 'sessions' && parts[2] === 'messages'
        ? { sessionID: parts[1] }
        : null,
    // limit 必须透传：单个会话动辄上百条消息、实测一次可达 2.4 MB，
    // 不限制条数手机会直接卡住；上游按 limit 只取最近的若干条。
    rewrite: ({ sessionID }, { query }) => ({
      path: `/session/${sessionID}/message`,
      query: queryOf(query, [...SCOPE_KEYS, 'limit']),
    }),
  },
  {
    method: 'POST',
    match: (parts) =>
      parts.length === 3 && parts[0] === 'sessions' && parts[2] === 'messages'
        ? { sessionID: parts[1] }
        : null,
    // 必须走 /input（立即返回 started/queued）；/message 会阻塞到回复完成
    rewrite: ({ sessionID }, { query }) => ({
      path: `/session/${sessionID}/input`,
      query: queryOf(query, SCOPE_KEYS),
    }),
  },
  {
    method: 'POST',
    /**
     * 放弃暂停中的回合：清掉被停住的回合，让下一条消息成为新任务。
     *
     * App 在「暂停状态下发消息」时会先调它（用户 2026-12-05）；这条路由漏了，
     * 线上会直接 404，暂停的回合永远清不掉。
     */
    match: (parts) =>
      parts.length === 3 && parts[0] === 'sessions' && parts[2] === 'abandon'
        ? { sessionID: parts[1] }
        : null,
    rewrite: ({ sessionID }, { query }) => ({
      path: `/session/${sessionID}/abandon`,
      query: queryOf(query, SCOPE_KEYS),
    }),
  },
  {
    method: 'POST',
    /** 回退到某条消息：上游按 cutMessageID 把这条及之后的消息从有效历史里摘掉。 */
    match: (parts) =>
      parts.length === 3 && parts[0] === 'sessions' && parts[2] === 'rollback'
        ? { sessionID: parts[1] }
        : null,
    rewrite: ({ sessionID }, { query }) => ({
      path: `/session/${sessionID}/rollback`,
      query: queryOf(query, SCOPE_KEYS),
    }),
  },
  {
    method: 'POST',
    match: (parts) =>
      parts.length === 3 && parts[0] === 'sessions' && parts[2] === 'abort'
        ? { sessionID: parts[1] }
        : null,
    rewrite: ({ sessionID }, { query }) => ({
      path: `/session/${sessionID}/abort`,
      query: queryOf(query, SCOPE_KEYS),
    }),
  },
  {
    method: 'GET',
    /**
     * 会话的收件箱：忙的时候发出去的消息先进这里排队。
     *
     * 不列出来，用户就不知道"我刚发的那条去哪了"——它会一直排队到当前回合结束，
     * 界面上却毫无痕迹。
     */
    match: (parts) =>
      parts.length === 3 && parts[0] === 'sessions' && parts[2] === 'inbox' ? { sessionID: parts[1] } : null,
    rewrite: ({ sessionID }, { query }) => ({
      path: `/session/${sessionID}/inbox`,
      query: queryOf(query, SCOPE_KEYS),
    }),
  },
  {
    method: 'POST',
    /**
     * 把排队项插到当前回合的下一次模型请求之前。
     *
     * 这就是用户说的"等当前 turn 结束就插入"：不打断正在跑的，但也不等它整个跑完。
     */
    match: (parts) =>
      parts.length === 5 && parts[0] === 'sessions' && parts[2] === 'inbox' && parts[4] === 'guide'
        ? { sessionID: parts[1], itemID: parts[3] }
        : null,
    rewrite: ({ sessionID, itemID }, { query }) => ({
      path: `/session/${sessionID}/inbox/${itemID}/guide`,
      query: queryOf(query, SCOPE_KEYS),
    }),
  },
  {
    method: 'DELETE',
    /** 撤回一条还没送出的排队消息。 */
    match: (parts) =>
      parts.length === 4 && parts[0] === 'sessions' && parts[2] === 'inbox' ? { sessionID: parts[1], itemID: parts[3] } : null,
    rewrite: ({ sessionID, itemID }, { query }) => ({
      path: `/session/${sessionID}/inbox/${itemID}`,
      query: queryOf(query, SCOPE_KEYS),
    }),
  },
  {
    method: 'POST',
    match: (parts) => (parts.length === 1 && parts[0] === 'assets' ? {} : null),
    rewrite: (_m, { query }) => ({ path: '/asset', query: queryOf(query, SCOPE_KEYS) }),
    // multipart 上传：请求体是二进制，必须原样透传，不能按 JSON 解析
    raw: true,
  },
  {
    method: 'GET',
    match: (parts) =>
      parts.length === 2 && parts[0] === 'assets' ? { assetID: parts[1] } : null,
    rewrite: ({ assetID }, { query }) => ({
      path: `/asset/${assetID}`,
      query: queryOf(query, SCOPE_KEYS),
    }),
  },
  {
    method: 'GET',
    match: (parts) => (parts.length === 1 && parts[0] === 'files' ? {} : null),
    /**
     * 读工作区文件。三个参数都是上游必填，缺一个就打不通；这里先校验再转发，
     * 免得把半截请求发上去换一个含义模糊的 400。
     *
     * 不走 /workspace/files/content：那个端点只支持 PDF，实测对 .md 直接回
     * 400 Unsupported preview；/workspace/files/read 才是通用读取。
     */
    rewrite: (_m, { query }) => {
      const required = ['workspaceID', 'workspaceGeneration', 'path']
      const missing = required.filter((key) => (query.get(key) ?? '') === '')
      if (missing.length > 0) return { invalid: `缺少参数：${missing.join('、')}` }
      const keys = [...SCOPE_KEYS, ...required, 'offset', 'limit', 'mode']
      return { path: '/workspace/files/read', query: queryOf(query, keys) }
    },
  },
  {
    method: 'GET',
    /**
     * 路径式查看入口：给 iframe 一个能按目录解析相对地址的前缀。
     *
     * HTML 里写 <link href="style.css">、<img src="./a.png"> 很常见，查询式地址
     * （?path=...）没有目录语义，这些引用会解析到应用根、全部 404（用户 2026-12-15）。
     * 这里让 /files/view/<conn>/<scope>/<ws>/<gen>/docs/a.html 的兄弟资源自然落到
     * 同一前缀，逐条再走一遍本转发。
     *
     * conn 放在路径段而不是查询串：相对 URL 不继承查询串，放 ?conn= 的话子资源
     * 会全部打到默认后端。
     */
    match: (parts) => {
      if (parts.length < 8 || parts[0] !== 'files' || parts[1] !== 'view') return null
      const [token, conn, scopeID, workspaceID, generation] = parts.slice(2, 7)
      return { token, conn, scopeID, workspaceID, generation, segments: parts.slice(7) }
    },
    rewrite: ({ token, conn, scopeID, workspaceID, generation, segments }, { viewTokens }) => {
      // 令牌放在路径段里：sandbox iframe 里相对资源会继承同一前缀，子请求一并带令牌
      if (!viewTokens || !viewTokens.verify(token)) return { invalid: '查看链接已失效，请重新打开' }
      // generation 必须是数字：URL 里的 ../ 会被规范化掉，光靠"有没有 .."挡不住
      // 形如 /3/docs/../../etc/passwd 的路径——规范化后 generation 会变成 "etc"。
      // 形状校验兜住这一类，路径再往上游发之前就拒掉。
      if (!/^\d+$/.test(generation)) return { invalid: '路径不合法' }
      let decoded
      try {
        decoded = segments.map(decodeURIComponent).join('/')
      } catch {
        return { invalid: '路径不合法' }
      }
      if (unsafeWorkspacePath(decoded)) return { invalid: '路径不合法' }
      return {
        // '_' 表示走默认连接；其余按连接 id 解析，放在 target 上由 handler 读取
        conn: conn === '_' ? undefined : conn,
        path: `/workspace/files/raw/${scopeTokenOf(scopeID)}/${workspaceID}/${encodeURIComponent(
          generation,
        )}/${segments.join('/')}`,
      }
    },
    // 逐块转发：HTML 里引用的图片/字体可能很大，整份读进内存没必要
    stream: true,
  },
  {
    method: 'GET',
    match: (parts) =>
      parts.length === 2 && parts[0] === 'files' && parts[1] === 'raw' ? {} : null,
    /**
     * 下载工作区文件原件（PDF、Word、Excel 等）。
     *
     * /workspace/files/read 对二进制只回元数据（kind: binary，不带字节），
     * 所以"把文件拿走"只能走上游的 raw 路由。上游把 scope 放进路径段
     * （base64url(scopeID)）而不是查询串，路径也整段在 URL 里，所以这里
     * 自己拼：逐段编码、斜杠保留，拼不上就不发。
     */
    rewrite: (_m, { query }) => {
      const required = ['scopeID', 'workspaceID', 'workspaceGeneration', 'path']
      const missing = required.filter((key) => (query.get(key) ?? '') === '')
      if (missing.length > 0) return { invalid: `缺少参数：${missing.join('、')}` }

      const path = query.get('path')
      if (unsafeWorkspacePath(path)) return { invalid: '路径不合法' }

      const segments = path.split('/').map(encodeURIComponent)
      return {
        path: `/workspace/files/raw/${scopeTokenOf(query.get('scopeID'))}/${encodeURIComponent(
          query.get('workspaceID'),
        )}/${encodeURIComponent(query.get('workspaceGeneration'))}/${segments.join('/')}`,
        // download=1 让上游带 attachment 头；字节与类型由本服务的通用透传送回
        query: 'download=1',
      }
    },
    // 逐块转发：原件可能几十 MB（实测 PDF 42 MB），整份读进内存没必要
    stream: true,
  },
  {
    method: 'GET',
    match: (parts) => (parts.length === 1 && parts[0] === 'models' ? {} : null),
    // connectedOnly 必开：全量目录是 1200 个模型 / 37 个 provider，手机上无从选起；
    // 只放已连接的 provider，实测只剩 90 个。
    rewrite: (_m, { query }) => {
      const params = new URLSearchParams({ connectedOnly: 'true' })
      for (const key of [...SCOPE_KEYS, 'query']) {
        const value = query.get(key)
        if (value !== null && value !== '') params.set(key, value)
      }
      return { path: '/provider/catalog-page', query: params.toString() }
    },
  },
  {
    method: 'PUT',
    match: (parts) =>
      parts.length === 3 && parts[0] === 'sessions' && parts[2] === 'model'
        ? { sessionID: parts[1] }
        : null,
    rewrite: ({ sessionID }, { query }) => ({
      path: `/session/${sessionID}/model-selection`,
      query: queryOf(query, SCOPE_KEYS),
    }),
    // 只放模型身份与思考档；别的字段一律不替客户端捎带上去
    transformBody: (body) => {
      const out = {}
      if (body && typeof body.model === 'object' && body.model !== null) out.model = body.model
      if (body && typeof body.thinking === 'object' && body.thinking !== null) out.thinking = body.thinking
      if (body && typeof body.expectedRevision === 'number') out.expectedRevision = body.expectedRevision
      return out
    },
  },
  {
    method: 'GET',
    match: (parts) => (parts.length === 1 && parts[0] === 'questions' ? {} : null),
    rewrite: (_m, { query }) => ({ path: '/question', query: queryOf(query, SCOPE_KEYS) }),
  },
  {
    method: 'POST',
    match: (parts) =>
      parts.length === 3 && parts[0] === 'questions' && (parts[2] === 'reply' || parts[2] === 'reject')
        ? { requestID: parts[1], action: parts[2] }
        : null,
    rewrite: ({ requestID, action }, { query }) => ({
      path: `/question/${requestID}/${action}`,
      query: queryOf(query, SCOPE_KEYS),
    }),
  },
  {
    method: 'GET',
    match: (parts) => (parts.length === 1 && parts[0] === 'permissions' ? {} : null),
    rewrite: (_m, { query }) => ({
      path: '/permission',
      query: queryOf(query, [...SCOPE_KEYS, 'sessionID']),
    }),
  },
  {
    method: 'POST',
    match: (parts) =>
      parts.length === 3 && parts[0] === 'permissions' && parts[2] === 'reply'
        ? { requestID: parts[1] }
        : null,
    rewrite: ({ requestID }, { query }) => ({
      path: `/permission/${requestID}/reply`,
      query: queryOf(query, SCOPE_KEYS),
    }),
  },
  {
    // 可用命令清单：上游按 directory 合并内置命令与项目 .synergy/command。
    method: 'GET',
    match: (parts) => (parts.length === 1 && parts[0] === 'commands' ? {} : null),
    rewrite: (_m, { query }) => ({ path: '/command', query: queryOf(query, SCOPE_KEYS) }),
    // 只给界面要的两个字段：hints/surfaces/kind 是宿主内部细节，不往手机上带
    transformResponse: (list) =>
      Array.isArray(list)
        ? list
            .filter(
              (item) =>
                item &&
                typeof item.name === 'string' &&
                item.name !== '' &&
                item.promptVisible !== false,
            )
            .map((item) => ({
              name: item.name,
              description: typeof item.description === 'string' ? item.description : '',
            }))
        : list,
  },
  {
    // 压缩会话历史。/compact 不是注册命令（上游 ACP 层也是特事特办直调 summarize），
    // 所以走这条独立路由，必须带上会话当前模型。
    method: 'POST',
    match: (parts) =>
      parts.length === 3 && parts[0] === 'sessions' && parts[2] === 'summarize'
        ? { sessionID: parts[1] }
        : null,
    rewrite: ({ sessionID }, { query }) => ({
      path: `/session/${sessionID}/summarize`,
      query: queryOf(query, SCOPE_KEYS),
    }),
    transformBody: (body) => {
      const model = body && typeof body.model === 'object' && body.model !== null ? body.model : null
      const providerID = model && typeof model.providerID === 'string' ? model.providerID : ''
      const modelID = model && typeof model.modelID === 'string' ? model.modelID : ''
      if (providerID === '' || modelID === '') return { invalid: '缺少模型信息，无法压缩会话' }
      return { providerID, modelID, auto: false }
    },
  },
  {
    // 执行一条命令（/compact 等）。上游 204 立即返回，真正的执行是异步的。
    method: 'POST',
    match: (parts) =>
      parts.length === 3 && parts[0] === 'sessions' && parts[2] === 'command'
        ? { sessionID: parts[1] }
        : null,
    rewrite: ({ sessionID }, { query }) => ({
      path: `/session/${sessionID}/command`,
      query: queryOf(query, SCOPE_KEYS),
    }),
    // 只认命令名与参数：model/agent/parts 由上游按会话现状取，不让客户端替它决定
    transformBody: (body) => {
      const command = body && typeof body.command === 'string' ? body.command.trim() : ''
      if (command === '') return { invalid: '命令名不能为空' }
      const args = body && typeof body.arguments === 'string' ? body.arguments : ''
      return { command, arguments: args }
    },
  },
  {
    method: 'GET',
    match: (parts) => (parts.length === 1 && parts[0] === 'events' ? {} : null),
    rewrite: (_m, { query }) => ({ path: '/event', query: queryOf(query, SCOPE_KEYS) }),
    stream: true,
  },
]

/**
 * 创建转发处理器。opts.baseUrl 为本机回环的 Synergy 地址（默认 4091）；
 * opts.token 存在时每请求带 Bearer，客户端自带的 authorization 一律被覆盖。
 * 返回 false 表示不属于本处理器（交给下游），与 authHandler 的约定一致。
 */
export function createAgentProxyHandler(opts = {}, fetchImpl = fetch) {
  // 多连接：请求头 X-Study-Conn 选后端；不带或为空走默认连接
  const connections =
    Array.isArray(opts.connections) && opts.connections.length > 0
      ? opts.connections
      : [{ id: 'default', name: '默认', baseUrl: opts.baseUrl ?? 'http://127.0.0.1:4091', token: opts.token ?? '' }]
  const byId = new Map(connections.map((conn) => [conn.id, conn]))
  const defaultId = opts.defaultId ?? connections[0].id
  // 未登记的 id 按命名隧道约定落到 bridge 的 /t/<id>：加一台 Synergy 只要把
  // client 连上就能用，不用改连接表、不用重启后端。
  const bridgeBaseUrl = stripSlash(opts.bridgeBaseUrl ?? opts.baseUrl ?? 'http://127.0.0.1:4091')
  const CONNECTION_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/
  const resolveConnection = (id) => {
    const known = byId.get(id)
    if (known) return known
    if (!CONNECTION_ID.test(id)) return null
    return { id, name: id, baseUrl: `${bridgeBaseUrl}/t/${id}`, token: '' }
  }
  const viewTokens = opts.viewTokens ?? null
  const maxBodyBytes = opts.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
  const prefix = '/api/agent'

  return async function agentProxyHandler(request, response) {
    const url = new URL(request.url, 'http://localhost')
    if (url.pathname !== prefix && !url.pathname.startsWith(`${prefix}/`)) return false

    const rest = url.pathname.slice(prefix.length).replace(/^\//, '')
    const parts = rest === '' ? [] : rest.split('/')
    const safe = parts.every(segmentAllowed)

    const route = safe
      ? ROUTES.find((candidate) => candidate.method === request.method && candidate.match(parts) !== null)
      : undefined
    if (!route) {
      sendJson(response, 404, { error: '未知路径' })
      return true
    }

    const target = route.rewrite(route.match(parts), { query: url.searchParams, viewTokens })
    if (target.invalid) {
      sendJson(response, 400, { error: target.invalid })
      return true
    }
    // 连接必须在表里：客户端不能自带目标地址
    // 头优先；`?conn=` 给浏览器直接发起的请求用（<img src>、下载链接带不了头）
    const requested =
      String(target.conn ?? '').trim() ||
      String(request.headers['x-study-conn'] ?? '').trim() ||
      String(url.searchParams.get('conn') ?? '').trim() ||
      defaultId
    const conn = resolveConnection(requested)
    if (!conn) {
      sendJson(response, 404, { error: `未知连接：${requested}` })
      return true
    }
    const baseUrl = stripSlash(conn.baseUrl)
    const token = (conn.token ?? '').trim()

    const upstreamUrl = `${baseUrl}${target.path}${target.query ? `?${target.query}` : ''}`

    const headers = { Accept: request.headers.accept ?? '*/*' }
    // 固定 identity：隧道的压缩字节与其 content-encoding 声明不一致，协商 gzip
    // 会让 undici 按声明解压并报 incorrect header check。不压缩也能跑，且能避开。
    headers['Accept-Encoding'] = 'identity'
    if (token !== '') headers.Authorization = `Bearer ${token}`

    let body
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      let raw
      try {
        raw = await readBody(request, maxBodyBytes)
      } catch (cause) {
        if (cause.tooLarge) sendJson(response, 413, { error: '请求体过大', limit: maxBodyBytes })
        else sendJson(response, 400, { error: '读取请求体失败' })
        return true
      }
      if (raw.length > 0) {
        const incomingType = String(request.headers['content-type'] ?? '')
        if (route.raw || !incomingType.includes('application/json')) {
          // 非 JSON（如 multipart 上传）：字节原样透传，content-type 连同 boundary 一起带过去
          body = raw
          if (incomingType !== '') headers['Content-Type'] = incomingType
        } else {
          let parsed
          try {
            parsed = JSON.parse(raw.toString('utf8'))
          } catch {
            sendJson(response, 400, { error: '请求体不是合法 JSON' })
            return true
          }
          const next = route.transformBody ? route.transformBody(parsed) : parsed
          // transformBody 可以拒收（值不合法）：直接 400，别把半截请求打到上游
          if (next && typeof next === 'object' && typeof next.invalid === 'string') {
            sendJson(response, 400, { error: next.invalid })
            return true
          }
          body = JSON.stringify(next)
          headers['Content-Type'] = 'application/json'
        }
      }
    }

    // 客户端断开时中止上游，别让 SSE 悬挂在隧道上
    const controller = new AbortController()
    const abort = () => controller.abort()
    response.on('close', abort)

    let upstream
    try {
      upstream = await fetchImpl(upstreamUrl, {
        method: request.method,
        headers,
        body,
        signal: controller.signal,
      })
    } catch (cause) {
      response.off('close', abort)
      if (cause && cause.name === 'AbortError') return true
      sendJson(response, 502, { error: `无法连接 Synergy：${cause.message}` })
      return true
    }

    const contentType = upstream.headers.get('content-type') ?? 'application/octet-stream'

    if (route.stream && upstream.body) {
      // 原样逐块转发：SSE 的帧边界由上游决定，不做二次切分
      response.writeHead(upstream.status, {
        'Content-Type': contentType,
        'Cache-Control': 'no-cache, no-transform',
        'X-Accel-Buffering': 'no',
      })
      const reader = upstream.body.getReader()
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          response.write(value)
        }
      } catch {
        // 客户端先断或上游中断
      } finally {
        try {
          await reader.cancel()
        } catch {
          // 已结束
        }
        response.off('close', abort)
        response.end()
      }
      return true
    }

    let payload
    try {
      payload = Buffer.from(await upstream.arrayBuffer())
    } catch (cause) {
      response.off('close', abort)
      if (cause && cause.name === 'AbortError') return true
      sendJson(response, 502, { error: `读取 Synergy 响应失败：${cause.message}` })
      return true
    }
    response.off('close', abort)

    // 响应裁剪：有的上游响应太大且带无用字段（如 /agent 的 524 KB 提示词），
    // 只在这种情况下改写；其余仍原样透传，保持状态码与体不被篡改。
    let outType = contentType
    if (route.transformResponse && upstream.ok) {
      try {
        const rewritten = route.transformResponse(JSON.parse(payload.toString('utf8')))
        payload = Buffer.from(JSON.stringify(rewritten))
        outType = 'application/json; charset=utf-8'
      } catch {
        // 不是 JSON 就保持原样，让客户端看到真实响应而不是被吃掉
      }
    }

    // 状态码与响应体原样透传：502 的 tunnel not connected / target unreachable
    // 是既有语义，客户端据此提示「主机离线」，不要改写。
    const headersOut = {
      'Content-Type': outType,
      'Content-Length': payload.length,
      'Cache-Control': 'no-store',
    }
    for (const name of ['x-synergy-seq', 'x-synergy-epoch']) {
      const value = upstream.headers.get(name)
      if (value !== null) headersOut[name] = value
    }
    response.writeHead(upstream.status, headersOut)
    response.end(payload)
    return true
  }
}
