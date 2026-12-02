# 后端风险与踩坑

新条目加在本节最上方。

## 隧道 worker 的 GET 请求没有 abort 收据，SSE 每断一次漏一条上游连接

- 症状：手机端 Agent 整体不可用。nginx 正常收到请求、vibe-study 后端 `/api/app-version`
  也回 200，但所有 `/api/agent/*` 卡到超时；重启隧道 worker 后立刻恢复，所以看着像"偶发"。
- 根因：`bridge/src/worker.ts` 里 GET 请求在 `fetch` **之前**就把自己的登记从 `inflight`
  删掉了（`if (!hasBody) dropStream(frame.id)`）。那张表既是请求体流、也是 **abort 收据**：
  删掉之后，server 端在客户端断开时发来的 `{t:"abort"}` 帧查不到条目，`abort()` 从不执行。
  SSE 正是 GET，客户端每断一次就漏一条到上游 4096 的连接，攒满 256 条把连接池占死，
  之后所有请求都排在等空闲连接 —— 表现就是"请求到了、永远不返回"。
- 定位手法：`/healthz` 能秒回但真实请求 8s/20s 超时（healthz 在本地直接应答、不过隧道）；
  worker 到上游的连接数恰好卡在 256 条、发请求不新建；再连开 5 个 SSE 各 2 秒后断开，
  连接数 1 → 5 只涨不回收，即坐实泄漏。
- 做法：GET/HEAD 也保留 abort 收据（`body` 置 null，不再整个删除），`finally` 统一摘除，
  被 abort 的交换不再往隧道回 502。回归用 `bridge/test/e2e-abort.ts`：
  断言"上游还开着几条流"而不是数 socket（keep-alive 会让 socket 数量抖动）。
  已验证该用例在修复前会红（残留 1 → 6），修复后退出码 0。
- 推广口径：**登记表里存的不只是数据，还可能是取消/清理的凭据**；"这次用不到它"不等于
  可以提前移除条目。凡是流式转发，都要能回答"客户端断开时，谁去取消上游"。

## 引入第二套构建器时，dist 共享目录的"清场默认值"会烧掉旁路资产

- 症状：rspack 首次构建后，`dist/app/` 里 OTA 分发的 APK、`server-version.json`、`.release-seq` 全部消失，`/api/app-version` 只能回退到壳版本。
- 根因：`output.clean: true` 是 rspack/webpack 的默认推荐，但它按"dist 完全归我所有"建模；本仓库 dist 是**多方共享**（前端产物 + publish-apk.sh 的 `dist/app/` + release.sh 的 `server-version.json`）。Vite 端白纸黑字遵守 `emptyOutDir: false` 多年，引入 rspack 时照抄 demo 默认就烧了。
- 做法：任何新构建器接入共有产物目录，第一查"clean/empty 类选项默认值"；守护写成显式 false + 注释点名铁律出处。同类坑的推广口径：**接手工具默认配置时，把"删除性选项"全部显式化**，不留隐含默认。
- 连带发现：rspack 相对 `entry: './src/main.tsx'` 相对 **process.cwd()** 而非配置文件目录解析——从仓库根 `-c web/rspack.config.ts` 时误打了旧前端 `src/main.tsx`（表现为旧 UI 与新 title 同时出现 + `import.meta.env` 运行崩）。构建配置的"相对路径"一律改绝对路径锚在配置文件自身。

## 给已有服务加登录门卫时，最容易漏的是"不带浏览器会话的既有客户端"

- 症状：登录拦截一次过测、公网按钮一开，Android 壳的检查更新/下载 APK 静默 401/302，用户只见到"已是最新"。
- 根因：拦截引入时默认按浏览器模型想问题——会话 Cookie 由浏览器自动携带；而 DownloadManager、健康探活、PWA manifest/sw 这些请求都不带网页 Cookie，逐个漏算。
- 做法：登录门卫设计先列出"所有发起方"清单（浏览器 fetch、Android 壳原生网络栈、爬虫/探活、PWA 启动文件），每条标注带不带会话；豁免路径写成常量（`isPublicPath` / `isPublicApiPath`）并配专测，不许散在 if 里。凡给全站新增访问门槛，先在架构文档回顾"数据归属与写入方"，确定哪些写入/读取方在门卫外。
