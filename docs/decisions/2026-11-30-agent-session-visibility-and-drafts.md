# 2026-11-30 实验区：会话状态可见、草稿按会话绑定、输入框窄屏布局、排队消息

## 背景

实验区并入后，真机使用暴露四件事：

1. 侧栏看不出哪个会话在跑、哪个跑完了。Synergy 是异步的，同时可能多个会话在跑，逐个点开看是主要负担。
2. 在输入框打了一段没发出去的文字，切到另一个会话，文字跟着过去了。用户要的是"不同会话各自准备文字"。
3. 手机端加了上传按钮后，agent 处理时多出一个停止按钮，发送按钮被挤出屏幕右缘。
4. agent 处理中再发消息会进 inbox，可以选"等当前 turn 结束就插入"，但界面完全没有这个显示。

## 范围与非目标

**范围**：实验区的前端状态管理、侧栏渲染、输入框布局；转发层新增只读与少量写端点。按域拆分：`web/src/agent/`、`server/agent-proxy.mjs`、i18n。

**非目标**

- 不改聊天视图的任何行为。
- 不引入全局 WebSocket 取代 per-scope SSE（见"遗留问题"）。
- 不做排队消息的重试（上游有 `retry` 端点，本次只做插入与撤回）。
- 不做排队消息的拖拽排序。

## 考虑过的备选

| 备选 | 否决理由 |
|---|---|
| 会话状态用 `/global/session` 列表项自带的字段 | 该端点每条只有 `id/title/scope/time/lastExchange`，**没有状态、没有完成标记**，拿不到 |
| 用 `/event` SSE 订阅跨项目跑完事件 | SSE 按 scope 隔离，别的项目里跑完的事件到不了当前订阅 |
| 会话状态用 `/session?scopeID=` 的 `working` 字段 | 只覆盖当前项目的会话，跨项目看不到 |
| 轮询 `/global/session/status` + `/global/recent` 两条 | 采纳。前者只回非空闲会话（实测 278 字节），后者带 `completionNotice`（跑完未读的权威来源） |
| 草稿用 `key={sessionID}` 强制重挂载输入框 | 能隔离文字，但用户要"不同会话各自保留到切回来还在"，重挂载必须把文字存到组件外，等于还是要进 store，白绕一圈 |
| 草稿只存内存不落盘 | 采纳本次范围；刷新页面丢失可接受，落盘是另一个决定 |
| 窄屏让底栏 `flex-wrap: wrap` 换行 | 采纳为兜底，但单独不够：换行后底栏从 28px 变 62px，看着像坏了。配合选择器 `flex: 1 1 0` 才能保持单行 |
| 窄屏隐藏选择器 | 否决。agent / 权限档位是"这条消息怎么跑"的关键控件，藏起来等于随机用默认值 |
| 排队消息用轮询 | 否决。有 `session.inbox.updated` 事件，且发送返回里就带 `item`，不需要轮询 |
| 转发层透传整个 `/session/{id}/inbox*` 前缀 | 否决，与既有白名单原则一致：逐条列路径，未列 404 |

## 最终方案与理由

### 会话状态：两条数据源，各管一件事

- `/global/session/status`（新增 `GET /api/agent/status`）：只含非空闲会话，**键缺失本身就是空闲信号**，不需要额外 idle 条目。
- `/global/recent`（改写 `GET /api/agent/recent`）：`completionNotice` 是"跑完但没看"的权威来源，上游只在 `!terminalReply.info.error` 时累加。

两者同时为真时以"在跑"优先：它更能解释"为什么还没出结果"，完成角标在这时会让人以为已经能看了。侧栏四态：在跑=跳动圆点、停住=横杠、跑完未读=角标计数、空闲=不画。

`/global/recent` 与 `/global/session` 的字段不兼容（前者扁平 `scopeID/updatedAt/lastActivityAt`，后者 `scope/time`），转发层做归一，前端不为两个列表写两套读法。

轮询成本很低：状态表实测 278 字节。只有检测到"有会话从状态表消失"时才顺带刷 `recent` 拿角标，其余轮次不刷。

### 打开一个已经在跑的会话，状态不能只靠 SSE

真机复现：会话里 `sleep 150` 在跑，输入框只有"发送"、没有"停止"。

根因是 `session.status` 只由 SSE 的 `session.status` 事件驱动，而那条事件在会话开跑那一刻就发完了——打开一个进行中的会话永远等不到它。

修法：`openSession` 用状态表兜底初始状态，`loadStatus` 轮询时把状态同步进当前会话。**只在状态表里有该会话时才覆盖**：表里没有可能是刚开跑还没写进去，这时强行改成 idle 会误判成结束，反而把停止按钮弄没。

### 草稿按会话绑定

草稿从输入框组件的 `useState` 移到 store 的 `drafts: Record<key, {text, attachments}>`：

- 已有会话用 `sessionID` 作键；还没落地的「新建」草稿用 `draft:<scopeID>`——那时上游还没有 id，不能拿空串当键，否则所有新建会话共用一份。
- 空白文字不占位：清空输入框就在 `drafts` 里删掉那条记录，避免切回来时留一条看不见的空记录。
- 发送成功只清**这一条**会话的草稿，且草稿键要在建会话**之前**取（建好后键会从 `draft:<scope>` 变成 `sessionID`）。
- 附件随草稿一起归位，切会话不再串。

### 输入框窄屏布局

390px 下放不下：回形针 + 两个 Picker（各 `flex-shrink:0`、最大 160px）+ 停止 + 发送（`Button` 自带 `min-width:58px`）。

- 两个 Picker 改 `flex: 1 1 0` + `min-width: 0`，平分剩余宽度、文字超长各自省略。
- 发送/停止改 28px 圆形图标，用后代选择器 `.composerFoot .composerAction` 压过 `Button` 的 `min-width`（比 `!important` 好维护）。
- `flex-wrap: wrap` 只作兜底。

真机实测（390×844，注入停止按钮）：底栏保持 28px 单行，两个按钮右缘 335/369 均在视口内，选择器各收缩到 113px。

### 排队消息

上游契约（读 openapi 与源码确认）：`GET /session/{id}/inbox` 列举、`POST .../{itemID}/guide` 插到当前回合下一次模型请求之前、`DELETE .../{itemID}` 撤回、事件 `session.inbox.updated` 带 `{sessionID, items}`。

转发层新增三条白名单路由。前端在发送返回 `status:'queued'` 时立刻把 `item` 塞进本地队列（不等下一帧事件），快照时以服务端为准，事件到达时整体替换。

**一个必须记下的实测结论**：会话**空闲**时发消息也返回 `queued`，但那条会被立刻物化成消息；只有真正 `busy` 时消息才留在队列里。第一次端到端测试就因为没有卡准这个时机，误判成"返回 queued 但列表为空是 bug"。

展示上识别上游写死的通用标题（`queued by you` / `queued` / `排队中`），回落到 `summary.preview` → `detail.text`。真机复现过：不回落时每条排队行都显示同一句 "Queued by you"，用户看不出自己排的是哪句话。

### 顺带修的健壮性缺陷

`loadAgents` 直接 `set({ agents })`：上游返回非数组时会把 state 写成 `undefined`，之后任何 `agents.length` 都崩。加 `Array.isArray` 防御。

## 遗留问题

1. **秒级完成可能漏捕**。角标靠轮询，最长 3 秒延迟；若会话"开跑"和"跑完"都发生在两次轮询之间，这轮的完成捕获不到。上游有 `session.completion` 事件，但 `/event` 按 scope 隔离，跨项目的该事件到不了。要根治需改用全局 WebSocket（`/global/event/ws`）。
2. **排队消息的重试未做**。上游有 `inbox/{itemID}/retry` 与 `inbox/removed`（可恢复），本次只做插入与撤回。
3. **草稿不落盘**。刷新页面即丢失，跨设备更不共享。
4. **排队区的视觉位置**放在正文末尾、输入框上方（"还没发生的事"不混进已完成的对话流）。是否收进输入框内部（更贴近 Synergy 原样）未定。
