# Chatbot 对接 Synergy 开发说明

本文档描述如何在公网 VPS 上开发 chatbot 服务，经 synergy-bridge 隧道访问内网 Synergy Runtime。所有接口事实均来自已验证的部署（2026-11-29）。

## 1. 部署拓扑与接入点

```
手机 ──HTTPS──▶ chatbot 服务 (VPS, 自己的用户鉴权)
                    │ HTTP loopback
                    ▼
              http://127.0.0.1:4091     ← bridge server (Node, src/server.mjs)
                    │ wss（worker 主动拨出，BRIDGE_TOKEN 鉴权）
                    ▼
              bridge worker (内网机器, Bun)
                    │ HTTP loopback
                    ▼
              Synergy Runtime http://127.0.0.1:4096
```

chatbot 唯一需要的接入点：

| 项 | 值 | 说明 |
|---|---|---|
| `BASE_URL` | `http://127.0.0.1:4091` | VPS 回环；chatbot 与 bridge server 同机部署，**不要**绑到 0.0.0.0 |
| `SYNERGY_SERVER_TOKEN` | 当前未启用 | 若 Synergy 侧开启，chatbot 每请求带 `Authorization: Bearer <token>`；token 只存 chatbot 服务端，绝不下发手机 |
| 用户鉴权 | chatbot 自定义 | 手机 → chatbot 的账号/JWT 体系，与 Synergy/bridge 密钥完全独立 |

隧道可用性即 Synergy 可用性：隧道断开时 4091 返回 `502 {"error":"tunnel not connected"}`，chatbot 应将其翻译成"主机离线"提示。

## 2. SDK 接入

TypeScript/Node 直接用官方生成 SDK（契约：`packages/sdk/openapi.json`，其他语言可据其生成客户端）：

```bash
npm install @ericsanchezok/synergy-sdk
```

```ts
import { createSynergyClient } from "@ericsanchezok/synergy-sdk"

const client = createSynergyClient({
  baseUrl: "http://127.0.0.1:4091",
  directory: "/path/to/project",          // 会话归属项目目录（内网机器上的路径）
  headers: { authorization: `Bearer ${process.env.SYNERGY_SERVER_TOKEN}` }, // 仅当 synergy 开启 token
})
```

`directory`（或 header `x-synergy-directory`）决定会话归属的 Scope；含非 ASCII 路径 SDK 会自动 percent-encode，多项目并存时按会话切换。

## 3. 会话管理 API

SDK 方法名 = OpenAPI operationId 后缀，返回 `{ data, error }` 形态（`data` 为空时读 `error`）。

| 能力 | SDK 调用 | REST |
|---|---|---|
| 创建会话 | `client.session.create()` | `POST /session` |
| 列出会话 | `client.session.list({ search?, pinned?, tag?, parentOnly?, offset?, limit? })` | `GET /session` |
| 全局跨项目搜索 | `client.session.search()` | `GET /global/session` |
| 获取单个 | `client.session.get({ sessionID })` | `GET /session/{id}` |
| 更新 | `client.session.update({ sessionID, title?, tags?, pinned?, controlProfile? })` | `PATCH /session/{id}` |
| 删除 | `client.session.delete({ sessionID })` | `DELETE /session/{id}` |
| 分叉 | `client.session.fork({ sessionID, messageID? })` | `POST /session/{id}/fork` |
| 子会话 | `client.session.children({ sessionID })` | `GET /session/{id}/children` |
| 实时状态 | `client.session.statuses()` | `GET /session/status`（busy/idle/paused 等） |
| 中断生成 | `client.session.abort({ sessionID })` | `POST /session/{id}/abort` |
| 消息历史 | `client.session.messages({ sessionID })` | `GET /session/{id}/message`（另有 `message/page` 分页） |
| 回滚文件改动 | `POST /session/{id}/rollback` / `unrollback` | SDK 同名方法 |

会话在 Synergy Runtime 持久化，chatbot 不需要自建消息存储，只做映射与展示层。

## 4. 发送消息与流式渲染

### 4.1 发消息

`client.session.prompt()` 对应 `POST /session/{id}/message`，**同步阻塞到 AI 回复完成**才返回。移动端 chatbot 应异步处理：

```ts
// 不要 await 阻塞聊天接口；发完后立即返回，回复内容走事件流
void client.session.prompt({
  sessionID,
  parts: [{ type: "text", text: userInput }],   // 也支持 { type: "file", url: "file://...", mime }
}).then((r) => {
  if (r.error) { /* 标记该轮失败 */ }
})
```

文件上下文可用 `{ type: "file", mime: "text/plain", url: "file:///abs/path" }`（见 `packages/sdk/js/example/example.ts`）。注意 file:// 指向的是内网机器路径，手机上传的文件要先经 chatbot 传到内网，或直接把文本内联进 text part。

### 4.2 事件流（SSE）

订阅隧道透传的 `GET http://127.0.0.1:4091/event`，流内每行 `data: {...}`，chatbot 转发或消费后推给手机：

```ts
const res = await fetch("http://127.0.0.1:4091/event", {
  headers: { /* SYNERGY_SERVER_TOKEN 开启时带 authorization */ },
})
for await (const chunk of res.body!) { /* 按 SSE 帧解析 */ }
```

chatbot 需要的事件（已验证服务端事件名）：

| 事件 type | 用途 |
|---|---|
| `message.part.updated` | AI 回复增量（text part），逐段渲染 |
| `message.updated` | 消息完成/元数据更新（tokens、cost） |
| `session.status` | busy/idle 变化，驱动会话列表行状态 |
| `session.error` | 会话报错 |
| `permission.asked` | agent 申请工具权限（带 requestID） |
| `question.asked` | agent 向用户提问（带 requestID） |
| `server.connected` | 连接建立确认；30s 有心跳 |

## 5. 权限策略（chatbot 必须决策）

agent 执行中可能申请权限，无人看守会卡住。两档：

- **自动档（默认推荐）**：创建会话后 `client.session.update({ sessionID, controlProfile: "autonomous" })`——不提问，直接执行；
- **审批档**：保持默认 `guarded`，收到 `permission.asked` 后 chatbot 推卡片到手机，用户选择后回 `POST /permission/{requestID}/reply`；question 同理 `POST /question/{requestID}/reply` 或 `/reject`。

也可用全局 profile 覆写 `controlProfile: "full_access"`（不询问且禁权检查更宽，慎用）。

## 6. chatbot 服务端推荐结构

无状态展示层 + 一张映射表即可支撑 MVP：

```sql
CREATE TABLE chat_sessions (
  chat_id     TEXT PRIMARY KEY,   -- 手机侧会话标识（用户×对话）
  user_id     TEXT NOT NULL,
  session_id  TEXT NOT NULL,      -- synergy session ses_xxx
  directory   TEXT NOT NULL,      -- 绑定项目目录
  title       TEXT,
  created_at  INTEGER NOT NULL
);
```

典型流程：

1. 用户"新建对话" → `client.session.create()` → 存映射；
2. 用户发消息 → 异步 `session.prompt` → 立即 ACK 手机；
3. SSE 事件按 `sessionID` 路由回对应 chat 的推送通道（手机侧可 websocket/SSE/NM 推送）；
4. 断线补发：手机重进会话 → chatbot 拉 `session.messages({ sessionID })` 全量对齐（Synergy 是权威存储，不怕中间丢增量）；
5. "停止"按钮 → `session.abort({ sessionID })`。

## 7. 错误与可用性语义

| 现象 | 含义 | 处理 |
|---|---|---|
| `502 {"error":"tunnel not connected"}` | 内网 worker 离线 | 提示"主机离线"；worker 重连后自动恢复，chatbot 直接重试原请求即可 |
| `502 {"error":"target unreachable"}` | 隧道在，但 synergy runtime 未运行 | 提示 synergy 未启动 |
| prompt 后事件流没有任何 `message.part.updated` | common 兜底：120s 后查 `session.statuses()` | busy→继续等；idle→拉消息页补发尾部；error→上报 |
| `401 {"name":"Unauthorized"}` | synergy 开了 token 而 chatbot 没带对 | 检查 `SYNERGY_SERVER_TOKEN` |

## 8. 安全清单（已部署基线）

- bridge server 已 `BIND=127.0.0.1`：公网直扫 4091 不通（已验证超时）；
- nginx 只反代 `location /synergy-tunnel`（WS 升级 + `BRIDGE_TOKEN` 握手鉴权），Synergy API 路径公网 404（已验证）；
- chatbot 与 4091 同机回环通信，**禁止**为调试临时把 4091 绑到 0.0.0.0；
- 密钥分层：`BRIDGE_TOKEN`（worker↔server）、`SYNERGY_SERVER_TOKEN`（chatbot→synergy，可选）、chatbot 用户鉴权三者独立，都不进手机端；
- `testabcd` 为测试期弱密钥，上线前换成 `openssl rand -hex 24` 级别的随机串并同步更新 worker 启动命令。

## 9. 运维命令（当前部署）

```bash
# VPS 侧 bridge server
cd synergy-bridge
BRIDGE_TOKEN=<token> PORT=4091 BIND=127.0.0.1 npm run server:node

# 内网侧 worker（当前 token 已轮换为 300d…6f4）
cd synergy-bridge
BRIDGE_URL=wss://8.153.198.42:18004/synergy-tunnel \
BRIDGE_TOKEN=<token> TARGET_URL=http://127.0.0.1:4096 \
NODE_TLS_REJECT_UNAUTHORIZED=0 bun src/worker.ts
```

注意：VPS 证书为自签 IP 证书，worker 链路需 `NODE_TLS_REJECT_UNAUTHORIZED=0`（仅限机器到机器此链路）；chatbot 到 4091 是纯回环 HTTP 不涉及证书。生产建议给 VPS 配域名 + 正式证书后移除该环境变量。

## 10. 参考文件

| 位置 | 内容 |
|---|---|
| `packages/sdk/openapi.json` | Synergy 全量 REST 契约（本说明所有端点出处） |
| `packages/sdk/js/example/example.ts` | SDK 最小完整示例（含 managed 模式） |
| `synergy-bridge/src/server.mjs` / `worker.ts` | 隧道两端实现 |
| `synergy-bridge/README.md` | 隧道自身运维说明 |
