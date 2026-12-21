# 2026-12-21 聊天搜索

## 背景

聊天记录变多（含导入的 DeepSeek 历史）后，侧栏只有按时间分组的列表，找不回之前某条对话。
原型 `docs/prototype/desktop-web.html` 左栏留过一个静态搜索框（占位「搜索主题…」）；
上游 `deepseek-ai/chat-demo` 没有会话搜索，只有对话内的联网搜索工具。
`docs/decisions/2026-11-25-ask-tree-navigator.md` 也记过「搜索（同时覆盖提问与回答正文）另行设计」。

## 范围与非目标

- 只搜本地会话（`sessions` / IndexedDB），不搜实验区（agent）会话，不新增服务端接口、不改同步。
- 入口固定在聊天侧栏（桌面侧栏与手机抽屉共用同一个 `Sider`），不动追问树面板。
- 不做搜索结果分页、不做搜索结果内再筛选。

## 考虑过的备选

- **只搜会话标题**（对齐原型占位文案）：最轻，但用户找的是某段问答内容，只搜标题不够。否决。
- **独立搜索面板/弹层**：结果可以放更多，但侧栏本身就是会话列表，弹层多一层进出；内嵌在侧栏里输入即看结果更快。否决。
- **点结果只打开会话**：不用处理跨分支/跨版本定位，但命中在长会话中间时还得自己翻。用户选「滚动到命中消息」。否决。
- **搜思考块与工具结果**：正文检索噪音大（思考/搜索结果里常出现无关词），且用户看的是提问与回答正文。否决。

## 最终方案与理由

**搜索口径**：会话标题 + 提问/回答正文。追问消息取提问本体（`askQuestionText`，不含给模型的协议前缀），
回答只取 `type: 'text'` 文本块。空白折叠后大小写不敏感匹配；每条会话取第一条命中的消息，
返回命中词附近的片段（两端截断补省略号）。结果顺序沿用侧栏会话顺序（`updatedAt` 降序）。
内存里已加载的会话优先用 `sessionCache`（流式/刚改名的内容不落后），其余从 IndexedDB 读一次。

**界面**：`SiderShell` 增加可选 `search` 槽位（实验区侧栏不传则没有）。聊天侧栏在「开启新对话」下方
放搜索框，输入防抖 150ms；有关键词时列表区改为结果列表（标题高亮、命中消息片段带「提问/回答」标签），
无结果给空态提示；清空或按 Esc 恢复时间分组列表。

**命中跳转**：点结果先 `selectSession`，若有命中消息则 `requestMessageReveal(sessionId, messageId)`
（`messageRevealState`，`seq` 递增使重复点击也能重新触发）。`SessionView` 消费该请求：
`revealMessage` 用 `selectMessagePath` 把目标消息切到可见链（未选中的兄弟版本改父节点
`selectedChildId`；根级另一版本切 `rootMessageId`；追问分支只改该 lane 内的选择），
`messageLaneRoot` 给出目标所在 lane 根，`planJumpTo` 把视口移到该 lane，渲染后滚动到
`[data-message-id]` 并挂 `data-reveal-hit` 短暂高亮（约 2.4s）。`UserMessage` 根节点补
`data-message-id` 以便定位用户提问。

## 遗留问题

- 每次打开搜索都会整份读一次 IndexedDB（`loadAllSessions`），数据量再大一个量级时需要常驻索引。
- 流式生成中的会话被搜索命中跳转时，`revealMessage` 保守不切版本（与 `selectMessageVersion` 同口径）。
- 搜索框无结果时未做键盘上下选择/回车直达。
