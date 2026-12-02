# 2026-12-02 把 synergy-bridge 收进本仓库

## 背景

手机端 Agent 早上突然不可用：nginx 正常收到请求、vibe-study 后端也正常，
但所有 `/api/agent/*` 卡到超时。排查后故障点在 `synergy-bridge` —— 内网侧 worker
的 GET 请求在 `fetch` 之前就把自己的 abort 收据从 `inflight` 删掉了，于是 server
端在客户端断开时发来的 `{t:"abort"}` 找不到条目、`abort()` 永不执行。每断一次 SSE
就漏一条到 Synergy 的上游连接，攒满 256 条把连接池占死，之后所有请求都在等空闲连接。

修复当时只在 `/mnt/local-disk/yjzhou/synergy-bridge` 里改，而**那个目录不是 git 仓库**：
改动只存在于文件系统与正在运行的进程里，没有历史、没有测试、下次换机器重新部署就丢。
这条链路又是手机端 Agent 的唯一入口，必须可追溯。

## 范围与非目标

- 把 bridge 的源码、测试、文档、依赖锁整体搬进 `bridge/`，成为本仓库的一部分。
- 不为 bridge 引入本仓库的前端工具链（rspack/vitest 都不管它）。
- 不改协议、不改部署拓扑：仍然 VPS 侧跑 `server.mjs`，内网侧跑 `worker.ts`。
- 不在这次搬迁里顺手改行为；唯一的代码改动是把上面那个泄漏修复一起带进来。

## 考虑过的备选

- **给旧目录单独 `git init`**：否决。两个仓库、两条历史、两套提交纪律，
  而 bridge 的每一次故障都直接表现为本产品不可用，它本来就该和本产品同生共死。
- **只搬源码不搬测试**：否决。这次故障的代价是手机端整天不可用，
  而 `test/e2e-abort.ts` 正是唯一能在 CI 前拦住它的东西。
- **搬进 `server/` 子目录**：否决。`server/` 是 vibe-study 自己的后端，
  跑 `node server/index.mjs`；bridge 是独立进程、独立运行时（Bun/Node + ws），
  混进去会让「哪些文件属于哪个进程」变得含糊。顶层 `bridge/` 边界更清楚。

## 最终方案与理由

新增顶层 `bridge/`，保持原项目的相对结构与命令：

```
bridge/
  src/protocol.ts      帧协议（req/body/res/abort/ping/pong）
  src/server.ts        VPS 反向代理，Bun 版
  src/server.mjs       VPS 反向代理，Node 版（现网用的就是这个）
  src/worker.ts        内网转发；断线重连、心跳、客户端断开时取消上游
  test/e2e.ts          Bun server + Bun worker
  test/e2e-node.ts     Node server + Bun worker
  test/e2e-abort.ts    断开 SSE 后上游流必须被取消（本次故障的回归）
  docs/chatbot-dev-guide.md
  README.md
```

`package.json` 与 `bun.lock` 一并带过来，依赖仍只有 `ws`。
`bridge/node_modules` 被根 `.gitignore` 的 `node_modules` 规则覆盖，不进仓库。

三条 e2e 都用真进程跑（假 Synergy 目标 + 真 server + 真 worker），
`test:abort` 用「上游还开着几条 SSE」做断言，而不是数 socket ——
socket 数量受 keep-alive 影响不稳定，而"上游这条流有没有被取消"才是要守的不变量。
已验证它在修复前会红（上游残留 1 → 6 条），修复后退出码 0。

## 遗留问题

- **现网已切到 `bridge/`，两份旧副本目录已删除**。切换方式是让两端启动器
  `cd` 进仓库再跑，而不是改 `package.json` 里的相对路径：
  - VPS：`~/.config/synergy-bridge/start_service.sh`（tmux 会话 `bridge`）——
    注入 nvm 的 node 到 PATH → `cd ~/workspace/vibe-study/bridge` → 循环 `node src/server.mjs`。
  - 内网：`~/.config/synergy-bridge/start_worker.sh`（tmux 会话 `bridge-worker`）——
    从 VPS 取 token → `cd /mnt/local-disk/yjzhou/code/vibe-study/bridge` → 循环 `bun run src/worker.ts`。

  启动器刻意放在仓库**外面**：仓库会被 `git reset --hard && git pull` 冲洗，
  脚本留在里面会被冲掉；token 单独放 `~/.config/synergy-bridge/env`（权限 600），
  不进 git、不进 `package.json`。

  旧的 `~/workspace/synergy-bridge`（VPS）与 `/mnt/local-disk/yjzhou/synergy-bridge`（内网）
  已在确认无进程引用、无 rc/crontab/systemd 指向、且仓库内容完整后删除；
  内网那条路径与 `~/workspace/synergy-bridge` 是同一目录（`~/workspace` 软链到
  `/mnt/local-disk/yjzhou`），删一次即两边同时消失。旧副本里的 `start_service.sh`
  带着 token 明文，一并随之删除；token 现只存于 `~/.config/synergy-bridge/env`。
- bridge 没有纳入本仓库的 typecheck 门（`web/tsconfig.json` 只覆盖 `web/`）。
  Bun 运行时不做类型检查，类型错误只能靠测试暴露。
