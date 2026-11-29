# 2026-11-29 并入 Synergy 实验视图（一个 App、两个独立引擎）

## 背景

vibe-study 目前是纯聊天应用：前端说 Anthropic Messages 协议，服务端把请求体与 SSE 原样透传给 DeepSeek 的兼容端点，会话存在本地 IndexedDB 并由 `/api/nodes` 做多端同步。

Synergy 是另一类东西：智能体系统，能调用工具（下载仓库、读代码、执行命令）。它没有手机端；用飞书 channel 对接时，最缺的是会话选择。日常需求是"在手机上让它做点实验来学东西"。

两个应用的定位不同，合并的动机是**方便**——一套安装、一套登录、一个入口——不是统一架构。因此本次是"把两个独立 app 装在一起"，不是"把 vibe-study 改造成 Synergy 手机端"。

## 范围与非目标

**范围**

- 新增「实验区」视图：项目与会话两级浏览、最近列表、新建会话、发消息、流式渲染、工具卡片、提问卡片、权限卡片、停止。
- 新增服务端转发层 `/api/agent/*`（白名单，非透传），含 SSE。
- 侧栏顶部加入视图切换。

**非目标**

- 不改聊天视图的组件、`store.ts`、`/api/nodes` 同步与 IndexedDB；聊天视图行为一个字都不变。
- 不做离线缓存：隧道断开即不可用，用户明确接受。
- 不做多用户体系（单人使用）。
- 不做多机器切换（bridge 为单 worker，新 worker 会顶掉旧隧道）。
- 不做事件游标续传，不做回滚/分叉/重试。

## 考虑过的备选

| 备选 | 否决理由 |
|---|---|
| 把 vibe-study 整体改造成 Synergy 手机端 | 会把已发布在用的聊天路径（会话、分支、同步、上传）全部置于改动风险中，与"保留原应用"直接冲突 |
| Synergy 会话并入 `/api/nodes` 同步盘 | `isValidNodesPayload` 要求每项 `id` + `messages` 数组；Synergy 会话消息按需分页拉取，塞进去只能把校验退化成假校验 |
| `/api/agent/*` 整段透传到 4091 | 等于把 Synergy 全部三百余个端点（含 `/global/dispose`、`/global/storage/*`、`/config` 写入、`DELETE /session/{id}`）暴露给任何持有共享口令的人 |
| 手机直连 4091 | 4091 绑 `127.0.0.1`，公网无入口；也不应为了调试把它开放 |
| 用 `POST /session/{id}/message` 发消息 | 该端点同步阻塞到回复完成才返回，手机上一个请求挂几分钟必被系统终止 |
| 侧栏单列表混排 / 侧栏分两区 | 两套存储的删除、重命名、未读要在展示层分别转发，边界 bug 多；独立视图隔离最干净，也最贴合"两个 app"的心智 |
| 不做提问卡片，靠超时兜底 | `question.asked` 不受 `controlProfile` 影响，默认超时一小时；不呈现就是让任务无声停住 |
| 不做权限卡片，只靠 `full_access` | `full_access` 只关审批开关，派生子会话可能带别的 profile；缺卡片时同样会干等 |

## 最终方案与理由

### 视图切换

`App.tsx` 增 `view: 'chat' | 'agent'`，切换器统一放在侧栏顶部。实验区是并列的新组件树，不复用聊天的 store、不写 IndexedDB。

### 链路

```
手机 → nginx 18003 → 8787 ──/api/agent/*──▶ 127.0.0.1:4091 → 隧道 → 内网 Synergy
```

实测确认：4091 在 VPS 上监听，`/global/health` 返回 healthy，`/event` 直连返回 `text/event-stream`。隧道已具备 SSE 逐块透传能力。

### 转发层：白名单

未列出的路径一律 404。`directory` 一律用 `/scope` 返回的不透明 id 传参，不用内网绝对路径（省去非 ASCII 编码问题）。

| 手机侧 | 转发到 | 说明 |
|---|---|---|
| `GET /api/agent/projects` | `GET /scope` | 项目列表 |
| `GET /api/agent/recent?limit=10` | `GET /global/session?sortBy=updated&sortDir=desc&archived=exclude&limit=10` | 跨项目最近 |
| `GET /api/agent/sessions?scopeID=` | `GET /session?scopeID=` | 项目内会话 |
| `POST /api/agent/sessions` | `POST /session?scopeID=` | 创建；`controlProfile` 由服务端固定填 `full_access`，不接受手机传入 |
| `GET /api/agent/sessions/:id/messages` | `GET /session/{id}/message` | 历史，必须透传 `limit` |
| `POST /api/agent/sessions/:id/messages` | `POST /session/{id}/input` | 异步发送 |
| `POST /api/agent/sessions/:id/abort` | `POST /session/{id}/abort` | 停止 |
| `GET /api/agent/events` | `GET /event` | SSE |
| `GET /api/agent/questions` | `GET /question` | 待处理提问清单（重连兜底） |
| `POST /api/agent/questions/:id/reply` | `POST /question/{id}/reply` | 回答提问 |
| `POST /api/agent/questions/:id/reject` | `POST /question/{id}/reject` | 忽略提问 |
| `GET /api/agent/permissions` | `GET /permission` | 待处理权限清单（重连兜底） |
| `POST /api/agent/permissions/:id/reply` | `POST /permission/{id}/reply` | 权限答复 |
| `GET /api/agent/sessions/:id` | `GET /session/{id}` | 单会话详情；**当前模型只能从这里拿** |
| `PATCH /api/agent/sessions/:id` | `PATCH /session/{id}` | 改档位；只放 `controlProfile` 一个字段 |
| `GET /api/agent/models` | `GET /provider/catalog-page?connectedOnly=true` | 可选模型，必开 `connectedOnly` |
| `GET /api/agent/agents` | `GET /agent` | 可选 agent，转发层裁剪 |
| `GET /api/agent/profiles` | `GET /control-profiles` | 权限档位清单 |
| `GET /api/agent/files` | `GET /workspace/files/read` | 读工作区文件，三个参数必填 |

两条鉴权事实：路径落在 `/api/` 前缀下，`apiNeedsAuth` 自动覆盖，`auth.mjs` 无需改动；SSE 响应带 `X-Accel-Buffering: no`，nginx 认这个头，18003 的站点配置也不必改。

实现时踩到两处，都是**实测才暴露**的，读契约看不出来：

1. **上游请求必须固定 `Accept-Encoding: identity`**。经隧道请求时，node 的 fetch 默认协商 gzip，而隧道返回的字节与其 `content-encoding` 声明不一致，undici 按声明解压便报 `incorrect header check`（表现为 `fetch failed` / `terminated`）。`curl` 默认不发这个头，所以"curl 通、代码不通"是最初的迷惑点。固定 identity 即可绕开；代价是不压缩，回环链路上可以接受。
2. **`/messages` 必须透传 `limit`**。实测一个真实会话 191 条消息、683 个 part、单次响应 2.4 MB——手机直接卡死。上游 `GET /session/{id}/message` 支持 `limit`（`Session.messages` 里 `if (input.limit) return finiteMessages(input)`），且取的是**最近的**若干条。转发层的参数白名单最初只放了 `scopeID`/`directory`，把 `limit` 丢了，实测 `limit=30` 仍返回全量；补上后同一会话降到 378 KB（且会多带一条被引用的根消息，属预期）。

第二条的教训适用于整张表：**查询参数白名单要按端点各自列，不能一律只放作用域参数**，否则上游支持的能力会被静默吞掉——不报错、只是变慢。

### 侧栏结构

```
实验区
├─ [＋ 新建对话]   → 必须先选项目
├─ 最近（10 条，跨项目，按 updated 倒序）
└─ 项目 → 点开该项目会话列表
```

"最近"与"项目"是同一批数据的两种切法：前者快速回到刚做的事，后者按项目翻。跨项目混排时，会话行必须标出所属项目名。

`/global/session` 不按来源过滤：实测本机最近 30 条全部是 `scope.type: project`，`category` 均未下发。"最近"就是"按 updated 倒序的最近活动"，其它入口发起的会话若出现也一并显示，不做剔除。

### 选择器：模型 / Agent / 权限

三个选择器都收在输入框胶囊内部的下沿一行：只影响"下一条消息怎么跑"，不写进消息正文。

三者层级不同，不能一并当成"会话设置"：

| 选择器 | 作用域 | 落到哪个请求 |
|---|---|---|
| Agent | **每条消息** | `POST /input` 的 body 带 `agent` |
| 权限档位 | **会话级** | `PATCH /session/{id}` 的 `controlProfile` |
| 模型 | **会话级** | `PUT /session/{id}/model-selection` |

两处规模问题决定了必须裁剪，且都是实测数字：

- **模型目录全量 1200 个 / 37 个 provider**，手机上无从选起。加 `connectedOnly=true` 后只剩 **90 个 / 6 个 provider**，搜索走上游 `query`（实测搜 `kimi` 命中 8 个）。另外 `limit` 上限是 100，传 200 直接返回 0 条且不报错。
- **`/agent` 返回 54 个 / 524 KB**，每条都带完整系统提示词（pico 单条 prompt 就 2 KB）。转发层剥掉 `prompt`、只留 `name` + `description`，并筛掉不该给人选的：`hidden` 是内部专用（compaction、title、summary 等），`subagent` 是被委派的执行者而非主对话。结果从 54 个降到 **3 个（pico / atlas / forge）、844 字节**。

档位的 `label` 与 `description` 由上游维护、原样透传，客户端不写死文案——三个档位的措辞会随产品调整。

**默认值口径**（这是实现时出过一次错的地方）：选择器显示"实际生效的那个"，不拿清单首项顶替。用户选过就用用户的；没选过就跟历史里实际跑过的 agent（`message.updated` 的 `agent` 字段）；两边都没有才留空，交给上游自己的默认。曾把默认值设成清单首项，后果是历史会话（跑的是 atlas）显示成 pico，且用户什么都没点，下一条消息也被显式钉成 pico——等于替上游做了主。

同理，`POST /session` 的 `controlProfile` 不再由服务端写死 `full_access`：接受三个合法值，不传或传错才回落 `full_access`（实验区无人值守，停在 guarded 会卡住等人批准）。

### Part 到界面

| Part | 呈现 |
|---|---|
| `TextPart` | 正文，流式追加 |
| `ReasoningPart` | 折叠的思考块；按 `time.end` 区分进行中与已结束 |
| `ToolPart` | 工具卡片：名称 + `workBrief` + 四态 + 可展开的 input/output |
| `StepStartPart` | 分段线 |
| `StepFinishPart` | 步骤脚注：cost、tokens |
| `PatchPart` / `AttachmentPart` / `RetryPart` | 暂不呈现 |

`ToolPart.state` 为 `pending` / `generating` / `running` / `completed` / `error` 五态。`completed` 需处理 `outputTruncated`（超长被截断要明说）；`error` 的 `reason: "cancelled"` 显示为"已取消"而非失败。工具卡片是"看它做实验"的实体，默认折叠、点击展开。

### 正文里的文件链接

agent 交文件时通常只在正文写一个相对路径（如 `[x.md](x.md)`），**不是 `attachment` part**——实测那个会话里 `attachment` 数量为 0。相对地址会被 markdown 渲染层拼成 `https://x.md`，点开必然打不开。

修法不靠猜测文件语义，而是补一条读取通道，并用 context 控制作用面：

| 环节 | 处理 |
|---|---|
| 转发 | `GET /api/agent/files` → `GET /workspace/files/read` |
| 识别 | 只认相对路径；外链、`mailto:`、`#锚点`、绝对路径一律交给浏览器 |
| 渲染 | 注入处理者时渲染成按钮（取字节后下载）；未注入时保持原 `<a>` |
| 作用面 | 只有实验区注入，聊天视图不注入，行为完全不变 |

不走 `/workspace/files/content`：那个端点**只支持 PDF**，实测对 `.md` 直接 400 `Unsupported preview`。

`workspaceID`、`workspaceGeneration`、`path` 三个参数上游都必填，转发层先校验再转发，免得把半截请求发上去换一个含义模糊的 400。`workspaceGeneration` 取值 `0` 是合法的，不能被当成缺省丢掉。

下载用 `Blob` + `<a download>` 而非 data URL：后者在手机浏览器上受长度限制。

### 事件

| 事件 | 动作 |
|---|---|
| `message.part.updated` | 按 partID upsert，流式的唯一来源 |
| `message.updated` | 消息完成，更新元数据 |
| `session.status` | `idle`/`busy`/`retry`/`paused` 驱动状态条，**不禁用发送** |
| `session.completion` | 按 `unreadCount` 标未读 |
| `question.asked` / `replied` / `rejected` / `timed_out` | 提问卡片出现与消失 |
| `permission.asked` / `replied` | 权限卡片出现与消失 |
| `session.error` | 行内报错 |
| `server.connected` | 订阅确认（30 秒心跳） |

发送不禁用：会话忙时 `POST /input` 返回 `{status:"queued"}`，排队由 Synergy 自己负责，客户端只显示"排队中"，不另造锁。

### 断线续传

Synergy 自带状态事件的序号与重放日志，续传是它原生支持的用法，不必自建。

机制（读源码确认）：

- 每个 scope 一个 `SyncSequencer`，只给**状态事件**打 `seq` 并入日志；高频的流事件（`message.part.updated`、`message.part.summary`、`session.input.progress`）标记为 streaming，**不进日志**——它们是可合并、可自愈的（后续必有整包）。
- 日志窗口是 `maxEntries = 4096` 条、`maxAgeMs = 5 分钟`，先到者生效。
- `GET /event/replay?since=&epoch=&mode=` 返回 `{status:"ok", epoch, seq, events[]}` 或 `{status:"reset", epoch, seq}`。落后超窗、或 `epoch` 与当前运行实例不符，都给 `reset`。
- 任何 GET 响应都带 `x-synergy-seq` 与 `x-synergy-epoch` 头（快照水位，保守下界），用于把快照与事件流精确对齐。

客户端流程：

1. 先订阅 `/event` 并在本地缓冲；
2. 拉当前会话消息，记下响应头 `x-synergy-seq`/`x-synergy-epoch`；
3. 并发拉 `GET /question` 与 `GET /permission`——**这两条才是提问/权限卡片的权威兜底**，不依赖游标；
4. 用该水位补 `replay`，把缓冲与补发的事件按 `seq` 去重后依次应用；
5. 回到 `reset` 时跳过补发，直接以第 2、3 步的快照为准；
6. 流式文本不依赖补发：重连后对正在生成的消息做一次消息拉取即可收敛。

代价是要在客户端维护 `epoch` + 最高 `seq`，并在切会话时重置。相对"每次重连全量重拉"，长会话的首屏成本明显更低。

两处边界：窗口只有 5 分钟，切后台超过这个时长基本必得 `reset`，走全量重拉；`/event` 订阅的是**当前 scope**，跨 scope 的实时流只有 `GET /global/event/ws`（WebSocket），而 bridge 明确不做 ws-in-ws，因此跨项目实时状态在本方案里拿不到。

实测记录（对本地 runtime 直接只读调用）：`GET /session?limit=1` 返回 `x-synergy-seq: 44630`、`x-synergy-epoch`，且 `Access-Control-Expose-Headers` 已放行这两个头；`replay?since=44630` 得 `{status:"ok",events:[]}`，`since=44629` 与 `since=44000` 都得 `reset`——journal 按 5 分钟老化后为空，任何落后水位都判 `reset`。结论：**续传只在很短的时间窗内有效，不能当成主要同步手段**；重连的主路径必须是"拉快照"，续传只是省一次全量的优化。另外 live `/event` 首帧只有 `server.connected`，不下发游标，客户端只能从 GET 响应头拿水位。

### 提问卡片

提问项字段：`header`、`question`、`options[{label, description}]`，可选 `multiple`、`allow_custom`、`input_type`。答案形态是 `answers: string[][]`，按题序，每题一个字符串数组。

三项关键结论（读源码确认）：

1. **服务端不校验答案是否来自 options**。全库 `allow_custom` 只有一处出现——schema 声明本身；回复路径只做 zod 形状校验与密码脱敏。因此自定义自由文本就是把它当作一个"标签"塞进该题的数组，**客户端独占实现，服务端无需配合**。
2. **`input_type: "password"` 的答案在生命周期事件与日志里被脱敏成 `[redacted]`**，但真实值会传给等待的调用方。客户端不得把用户输入的密码写入本地任何位置。
3. `options` 的 `description` 必须与 `label` 一起显示，只给标签用户无从判断。

超时默认一小时，卡片上显示剩余时间；收到 `question.timed_out` 自动收起并标"已超时"。这是唯一的兜底——没有它任务会静默停一小时。

提问能否被回答，取决于会话的 `interaction` 档位。`unattended` 表示"没有人在旁边看着"，这类会话一旦发起提问就被**立即 reject**（`UnattendedError`），而不是等人回答。

档位来源已核实：`Session.create` 的 `interaction` 未指定时取父会话的值，都没有则为 `undefined`；判定条件是 `mode === "unattended"`，故**未指定即视为可交互**。`unattended` 的全部来源是：agenda、boss、chronicler、`look_at`、`session_control`、非飞书的 channel、以及外部任务派发（`tasks.dispatch`）。飞书聊天被**显式设为 interactive**。因此本项目从 `POST /session` 新建的会话默认可交互，提问卡片能正常工作。

会话对象本身下发 `interaction`（含 `mode` 与 `source`），所以若将来要提示"该会话不接受交互提问"，数据是现成的，不必额外查询。

### 权限卡片

`permission.asked` 提供 `id`、`sessionID`、`permission`、`patterns[]`、`metadata`，可选 `tool`。回复体为 `{reply: "once" | "session" | "always" | "reject", message?}`。默认档已定 `full_access`，此卡片是兜底：正常不出现，出现即说明该会话带了别的 profile。

### 草稿会话

点「新建」不在上游落会话：一条消息都没发就 `createSession`，会让「最近」列表被空壳塞满。用户口径是"一条消息都没发送，这个 session 就还没有真的被创建出来"。

因此新建只进本地草稿态（`draft = true`，`sessionID` 为空），真正创建推迟到首次发送，建好后立刻把这条消息发进去。草稿期间的选择不丢：档位与模型只记本地（此时没有可 PATCH 的对象），档位随建会话请求带上，模型在建好会话后补落一次（模型是会话级设置，而 `openSession` 会按上游详情重置它，所以补落必须在之后）。

三处必须一并处理，否则草稿态自相矛盾：输入框在 `sessionID === ''` 时是禁用的（草稿时正是要发第一条，得解禁）；正文区只判 `session === null` 会一片空白（草稿是空状态而非 null，得按"无 part"也渲染空提示）；切项目时只清 `sessionID`/`session` 会让草稿跟着跨项目（连 `draft` 一起清）。

建会话失败时不把消息发到不存在的会话，只报错。

### 存储

手机端不建库，Synergy 是唯一权威。仅用 localStorage 记录上次打开的 `scopeID` 与 `sessionID` 作为导航记忆，不存消息。

## 遗留问题

1. **跨 scope 的实时事件拿不到**：`/event`（SSE，可经隧道）只覆盖当前 scope；跨 scope 的全局流只有 `/global/event/ws`（WebSocket），bridge 不做 ws-in-ws，除非改 bridge 否则不可达。当前设计不需要——只有打开的会话才订阅，未打开的靠列表重拉。若后续想在列表页实时显示其它会话的忙碌状态，必须先解决这条传输通路。
2. **`permission` 与 `patterns` 直接以英文标识符呈现**：用户确认英文可接受，不做文案映射。若后续觉得难读再加。
3. **`unattended` 会话没有界面区分**：agenda / boss / 外部任务派发的会话不会弹提问卡片（提问被立即 reject），界面上与"agent 恰好没提问"无法区分。当前不做标记。
4. **安全边界已明确接受**：共享口令等价于"能在内网机器上执行命令"。当前不强加白名单或单独口令，作为已知风险保留。
5. **`/api/agent/*` 白名单需随需求增长显式扩表**：这是有意代价，换来的是不会因为一次前缀透传把管理端点暴露出去。
