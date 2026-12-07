# synergy-bridge

HTTP-over-WebSocket 反向隧道：内网 client 主动连到公网 server，把 server 本机的 4091 端口"搬"到内网 Synergy（127.0.0.1:4096）前面。client 无任何 Synergy 语义，chatbot 直接用 Synergy SDK 访问 `http://127.0.0.1:4091`。

```
chatbot ──HTTP──▶ 127.0.0.1:4091 (VPS)
                      │ 帧化 HTTP-over-WS（多路复用，SSE 逐块透传）
                 /synergy-tunnel (wss, Bearer BRIDGE_TOKEN)
                      ▲
                  client（内网，主动连出）──▶ 127.0.0.1:4096 (Synergy)
```

## 运行

VPS 侧只需要 Node.js（>= 18，依赖一个 `ws` 包）：

```bash
npm install            # 只装 ws
BRIDGE_TOKEN=<强随机串> PORT=4091 BIND=127.0.0.1 npm run server:node
# 或 Bun：bun run server
```

内网侧：

```bash
BRIDGE_URL=wss://<vps>:4091/synergy-tunnel BRIDGE_TOKEN=<同上> TARGET_URL=http://127.0.0.1:4096 bun run client
```

Bun 下 client 用 `authorization` 头握手；Node 内置 WebSocket 不支持自定义握手头，会退化为 `?token=` 查询参数（务必走 wss，否则 token 进 URL）。

## 多后端（一个 server 多隧道）

一个 server 实例可以同时接多条隧道，加一台 Synergy 机**不用新开端口、不用改 nginx**：

| 用途 | 默认隧道 | 命名隧道 `<name>` |
| --- | --- | --- |
| client 连入（WS） | `/synergy-tunnel` | `/synergy-tunnel-<name>` |
| 客户端访问（HTTP） | `http://127.0.0.1:<port>/...` | `http://127.0.0.1:<port>/t/<name>/...` |

`<name>` 只接受小写字母、数字、下划线与连字符（≤32 字符）。nginx 的 `location /synergy-tunnel` 是前缀匹配，`/synergy-tunnel-<name>` 会原样转发进来，所以 VPS 侧配置不用动。

加一台 GPU 机的完整步骤：

```bash
# 1) 那台机器上起 client（TARGET_URL 指它本机的 Synergy）
BRIDGE_URL=wss://<vps>:<port>/synergy-tunnel-gpu \
BRIDGE_TOKEN=<同上> \
TARGET_URL=http://127.0.0.1:4096 \
bun run client

# 2) vibe-study 的 server/connections.json 加一条，指向命名隧道
#    { "id": "gpu", "name": "GPU", "baseUrl": "http://127.0.0.1:4091/t/gpu" }
```

`GET /healthz` 返回每条隧道的在线状态：`{"ok":true,"tunnel":true,"tunnels":{"default":true,"gpu":true}}`；`tunnel` 字段只反映默认隧道，保留给既有探活。

## chatbot 侧

```ts
import { createSynergyClient } from "@ericsanchezok/synergy-sdk"

const client = createSynergyClient({
  baseUrl: "http://127.0.0.1:4091",
  directory: "/path/to/project",            // 会话归属项目（内网机器路径）
  headers: { authorization: `Bearer ${process.env.SYNERGY_SERVER_TOKEN}` }, // 若 synergy 开了 token
})

const session = await client.session.create()
await client.session.prompt({ sessionID: session.data!.id, parts: [{ type: "text", text: "hi" }] })
// 流式事件：SSE 订阅 http://127.0.0.1:4091/event
```

## 测试

```bash
bun run test        # e2e：Bun server + Bun client
bun run test:node   # e2e：Node server (src/server.mjs) + Bun client
bun run test:abort  # e2e：客户端断开 SSE 后上游流必须被取消（不泄漏）
```

两套均已在本机跑通（假目标 + 真进程，断言 GET/POST 大 body/SSE/404/鉴权），并对真实 Synergy Runtime 验证过 `/global/health`、`/session`、`/event` SSE 透传。

已在真实 Synergy Runtime 上验证过：隧道内的 `/global/health`、`/session` 列表、`/event` SSE 均正常。

## 一次真实的连接泄漏（2026-12-02）

现场是手机端 Agent 完全不可用：nginx 收到请求、vibe-study 后端也正常，但所有
`/api/agent/*` 都卡到超时。根因在 client：GET 请求在 `fetch` **之前**就把自己的
登记从 `inflight` 删掉了，于是 server 端在客户端断开时发来的 `{t:"abort"}` 帧
查不到条目、`abort()` 永不执行——客户端每断一次 SSE 就漏一条上游连接。
攒满 256 条把连接池占死，之后所有请求都在等空闲连接。

修法是 GET/HEAD 也保留 abort 收据（`body` 置 null，不再整个删除），`finally`
统一摘除，被 abort 的交换不再往隧道回 502。`test/e2e-abort.ts` 守这条：
用修复前代码跑会红（上游残留 1 → 6 条），修复后退出码 0。

## 文件

| 文件 | 作用 |
| --- | --- |
| `src/protocol.ts` | 帧协议（req/body/res/abort/ping/pong）+ base64 + 逐跳头过滤 |
| `src/server.ts` / `src/server.mjs` | VPS 反向代理（Bun 版 / Node 版，协议相同）：本地 HTTP ↔ 隧道帧；隧道断开时所有在途请求立即失败 |
| `src/client.ts` | 内网转发到 TARGET_URL；断线 1s 自动重连；25s 心跳；客户端断开时取消上游 |
| `test/e2e-abort.ts` | 断开后上游流必须被取消（连接不泄漏） |
| `docs/chatbot-dev-guide.md` | 从公网 VPS 经隧道访问内网 Synergy 的接入说明 |

## 已知边界

- 隧道断裂期间的请求直接失败（与 SSH 反代语义一致），chatbot 自行提示"主机离线"。
- 事件订阅走 SSE `/event`，不做 ws-in-ws。
- 每条隧道单 client：同名隧道的 client 会替换旧的、并失败掉它的在途请求（日志 `[server] replacing existing tunnel`）；不同名字的隧道互不影响。
