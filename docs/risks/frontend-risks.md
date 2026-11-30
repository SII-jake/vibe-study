# 前端风险与踩坑

新条目加在本节最上方。

## 空态按"某个状态是否为空"分支，会把入口一起藏掉

- 症状：选过别的会话后新建，正文只剩一句提示，选项目的地方没了。
- 根因：空态写成 `scopeID === '' ? 选项目 : 提示`。`scopeID` 是"当前项目"，会从上一次
  浏览残留下来；只要它非空，就走"提示"分支，与"这是不是一个新对话"无关。
- 做法：空态分支要判**当前这件事的状态**（是不是新对话、有没有内容），不要判跨场景残留的值；
  选择入口放在只要该状态成立就一定可见的位置。

## 草稿按作用域键存时，换作用域会静默丢内容

- 症状：在新对话输入框写好内容，换个项目，刚写的字消失。
- 根因：草稿键是 `draft:<scopeID>`，换项目即换键；写入方只看新键，旧键的内容没人搬。
- 做法：换作用域时显式迁移草稿；目标键已有内容时**不覆盖**，原内容留在原键，
  迁移与覆盖都要有测试锁住——覆盖等于静默销毁用户内容。

## 交互元素一上线就查重复：portal 浮层的选择器别匹配到子元素

- 症状：真机量出下拉里 24 条项目，实际只有 12 个，像是数据重复。
- 根因：选择器写 `[class*="pickerItem"]`，同时匹配到按钮与其内部的 label/hint 子元素，
  每个项目被算两次。数据本身没问题。
- 做法：统计条目时只认自身带该 class 的元素（`querySelectorAll('...[class*=menu] button')`
  或 `:scope` 限定），先排除"量错"再怀疑数据。

## 乐观追加与 SSE 事件会重复：本地写入必须按 id 去重

- 症状：会话忙时发一条消息，排队区出现两行一模一样的，过一会儿一起消失，看着像"发重了"。
- 根因：`send` 里拿到 HTTP 响应的 `item` 就本地垫一条，而 SSE 的 `session.inbox.updated`
  也会整份替换队列。两者到达顺序不确定——事件先到时垫的那条与事件里的同 id 并存。
- 做法：本地写入前按 id 查重；能由事件覆盖的列表，本地只做"补位"，不做权威。

## 上游 `queued` 不代表"需要等待"：空闲会话也会返回它

- 症状：会话明明 idle，发一条消息，输入框上方仍冒出"排队中"若干秒再消失。
- 根因：`POST /session/{id}/input` 对空闲会话同样返回 `status:'queued'`，只是队列项
  随即被物化成正式消息。展示层把它当"在等待"就是误报。
- 做法：垫排队行前先看会话状态，只认 `busy`/`retry`；别把接口返回值当状态权威。

## 手机上"全屏预览"可能比缩略图更小

- 症状：图片点开预览后，量出来 342×257，反而小于正文里铺满整行的缩略图 368×277。
- 根因：窄屏下正文图已经占满可用宽度，再加遮罩内边距去"适应屏幕"，只会更小。
- 做法：预览必须提供 1:1 原尺寸查看（可拖动），并把"适应屏幕"当默认态而非终点。
  验证要量 `getBoundingClientRect()` 的宽高对比，不能只看"有没有弹出层"。

## "看不见流式"可能只是把流式收起来了——先看渲染，再看链路

- 症状：切进一个正在跑的会话，屏幕上只有自己那句话，之后一直停在一行"正在思考…"，
  看起来像完全没有流式输出。
- 根因：数据其实一直在进 store（实测 reasoning part 从 190 字长到 982 字、事件 90 条），
  但思考块**默认收起**，进行中也只渲染一行标签，正文一个字都不画。
  "没有可见变化"被当成了"没有数据"。
- 做法：排查流式问题先量 store 里的 part 长度，再量 DOM 文本长度；两者对不上才是渲染问题。
  这里的修法是进行中自动展开（收起只对已结束的有意义），细节见
  `docs/decisions/2026-11-30-agent-streaming-visible-and-project-picker.md`。

## 轮询的状态表滞后于 SSE，无条件回写会让"已结束"复活

- 症状：会话跑完了，停止按钮一直挂在输入框旁边，除非切走再切回来。
- 根因：`loadStatus` 每 3 秒把 `/global/session/status` 灌进当前会话，而这张表相对 SSE 是滞后的——
  实测 SSE 已报 `idle` 后表里仍写着 `busy`（上游要等运行期收尾才清）。
  无条件覆盖把刚跑完的会话改回 `busy`，此后不会再有 `session.status` 事件来纠正。
- 做法：给状态分权威级。SSE 给过状态的会话不再听表的；跑完离开状态表时清掉标记，
  下一轮重新由"打开时兜底"接管；`openSession` 也清一次——打开就是一条新订阅，
  上一轮的"以事件为准"不能带过来。

## 只靠 SSE 事件推状态，会漏掉"打开时已经发生"的那部分

- 症状：会话里 `sleep 150` 明明在跑，输入框却只显示"发送"、没有"停止"；顶栏状态也停在空闲。
- 根因：`session.status` 只由 SSE 的 `session.status` 事件驱动，而那条事件在会话**开跑那一刻**就发完了。
  打开一个已经在跑的会话，永远等不到它，状态就一直停在初值 `idle`。
  同类问题适用于所有"状态变化靠事件、初值靠猜"的地方：`session.status`、`question.asked` 的在场者、
  任何 `xxx.updated` 事件。
- 做法：**事件驱动 + 开页快照兜底**两条腿。打开会话时先从列表/状态表取一次当前态作初值，
  事件只负责之后的增量。兜底时"表里没有该会话"不能当成"它是空闲"——可能是刚开跑还没写进去，
  强行改成 idle 反而把停止按钮弄没；只有明确存在时才覆盖。

## 上游 `queued` 有两种语义，测试不卡时机就会误判成 bug

- 症状：端到端测试里"会话忙时发消息返回 `queued`"，但 `GET /session/{id}/inbox` 立刻是空数组，
  消息却已经出现在历史里，看起来像"排队项丢了"。
- 根因：`POST /session/{id}/input` 对**空闲**会话也返回 `status:"queued"`——它是先入队再唤醒，
  队列项随即被物化成真正的消息；只有会话真正 `busy` 时，队列项才留在 inbox 里等人处理。
  上游 `SessionManager.deliver` 里 `if (isRunning(session.id)) return item` 才是真正的分水岭。
- 做法：测"排队"必须先确认状态表里该会话是 `busy`，再发消息；发完立刻查 inbox 才算数。
  别用"接口返回了 queued"当作"它进了队列"的证据——返回值和队列状态是两件事。

## 上游给用户消息写死的通用标题，直接展示等于没有信息

- 症状：排队消息每一条都显示 "Queued by you"，用户看不出自己排的是哪句话。
- 根因：synergy `packages/harness/src/session/inbox.ts` 里 `summary.title: "Queued by you"` 是常量，
  真正的文字在 `summary.preview` / `detail.text` 里。展示层按"标题优先"取值就全变成同一句。
- 做法：展示时识别这类通用/占位标题（`queued by you`、`queued`、`排队中`），有实质内容就回落到内容字段。
  通用标题清单要跟着上游文案一起维护，不硬编码在组件里。

## jsdom 测试里改 useIsMobile 断点须文件级桩——模块顶层捕获的 matchMedia 用例内重定义无效

- 症状：测试用 `Object.defineProperty(window, 'matchMedia', …)` 把 mobile 断点翻成 true，
  组件行为却仍是桌面分支，断言怎么改都过不了。
- 根因：`web/src/app/viewport.ts` 的 `const query = window.matchMedia(...)` 在**模块顶层求值**，
  import 时即捕获当时的 query 对象；用例内重定义只换了 `window.matchMedia` 这个函数，
  已捕获的 `query` 引用纹丝不动。
- 做法：移动端断点测试单独开文件，用 `vi.hoisted` 在静态 import 前把桩钉死
  （`tests/session-view-mobile.test.tsx` 就是实例）；同文件混双断点必然有一个是假的。

## 内联 object literal props 类型不报缺失解构——回调丢了 tsc 也不响

- 症状：React 组件给 props 类型加了一个回调字段，调用方也传了，但测试里点击完全无声；
  逐环插桩发现回调到达目标按钮时是 undefined，tsc 全程无报错。
- 根因：组件 props 类型写成**内联 object literal**（`{ a, b }: { a: T; b: U }`）时，
  TypeScript 不检查解构签名里**漏掉**的字段——类型里声明了 `onAskOpen`，
  解构里只有 `nodes, loading, fragmentAsk` 漏了解构它，照样通过。
- 做法：给此类组件改 props 时同时改解构与类型两处；测试里对"点击无声"类问题，
  第一反应插桩 lambda/mocking 上层 mock 二分（mock 上层通、真实层哑 = 断点在两层之间）。

## 卡片换形态后旧断言误点同 selector 的新卡——双形态并存期间测试抓错目标

- 症状：给同一语义入口换了新实现（新类名/新位置），旧测试仍 `querySelectorAll('[data-ask-card]')`
  抓第一张，断言突然挂或行为全变。
- 根因：新旧形态并存期（旧作兼容兜底、新为正式路径）共用同一 `data-*` 选择器，
  旧测试无差别取第一张，点到的是兜底旧卡，走旧代码路径而不是被测新路径。
- 做法：旧形态兜底只兜**数据缺失**的旧记录（如 AskBranches 只陈列 fragmentIndex 未落盘的记录），
  其余选择器一律分开；测试显式用形态特征定位（`[data-fragment-index] [data-ask-card]`）。

## e2e 假服务端拦截破坏同步不变量：高版本空数据 reload 后清空本地 IndexedDB

- 症状：e2e 链路前半段正常，中途一次 reload 后正文片段/锚点/分支卡片全部归零，
  页面显示「这个节点已不存在」；断言大面积连锁失败。
- 根因：拦截脚本 GET /api/nodes 永远回 `[]`，但 PUT 时照样递增版本号；
  页面 reload 后 node-sync 拿到「更高版本号的空数据」，判定远端更新并采用，
  于是把本地 demo 数据清空。同步协议里的版本号语义被假服务端玩坏了。
- 做法：拦截/打桩「带状态端点」必须是仿真服务端而不是固定回包——
  GET 回最近一次 PUT 存下的数据，维持「版本号与内容一致」的不变量。
  同类教训适用于所有用 interception/mock 拦同步协议的场景。

## e2e happy path 直连 dev 后端会把真机数据下拉并可能回写污染

- 症状：e2e 假定从空数据起步（「载入示例」入口仅在无会话时渲染），
  实际浏览器 profile 里出现用户真机会话，链路第一断言就断。
- 根因：node-sync 启动时向 dev 后端（vite dev → 8788 API）GET /api/nodes
  拉真实数据进 IndexedDB；后续链路再 PUT 时甚至把 demo 写回真机服务端。
- 做法：前端带同步/持久层的 e2e，第一件事是拦截该层端点，
  保证脚本只与自己注入的数据打交道（本仓库实例：scripts/e2e-happy-path.mjs
  对 /api/nodes 的 GET/PUT 拦截）。

## 中文输入法下回车发送必须防 isComposing，否则合成确认键被当成发送

- 症状：用中文输入法打字时按回车确认候选词，消息却直接发出去了。
- 根因：Enter 在 IME 组合阶段既有「确认合成」又有「提交表单」两条语义，
  只拦 `key === 'Enter'` 会把前者也吞成发送。
- 做法：所有自实现「回车发送」的 textarea/input 都要同时判
  `!event.nativeEvent.isComposing`（React 里取 nativeEvent，
  原生监听取事件本身的 isComposing）；Shift/Ctrl/Cmd 修饰另算，
  这条防线独立于修饰键判断存在。

## child_process 流式 stdout 的测试不能在 vitest 里跑：jsdom 缺 TextEncoderStream

- 症状：测试文件引入 child_process 跑真实子进程并采集流式 stdout 时，
  在 vitest 下直接报 `No test suite found` 或 TextEncoderStream undefined。
- 根因：vitest 环境（node/jsdom）缺 Node 22 原生的 TextEncoderStream，
  child_process 的流式管道依赖它。
- 做法：这类测试独立成 plain node 测试（`node --test`），从 vitest
  include/exclude 里排除，由 npm test 前缀串行先跑；vitest 只收纯单元用例。

## spawn 常驻进程的唯一定论：setsid -f；`&`+disown 与 `(... &)` 都被实测抓到过卡死

- 症状：发布脚本工作全部完成（服务已健康）却挂在 do_wait 不退出，下游
  `bash release.sh | tail` 永远收不到输出。
- 根因：bash 对后台 job 的归属处理在 `(... &)`（子 shell 拍平）与 `& disown`
  （jobs 表摘除）两种写法下都仍可能把 spawn 的目标算到脚本子进程头上，
  退出前 wait 它；加之 node 继承脚本 stdout 的 pipe，下游 EOF 永远不来。
  最小复现曾给出互相矛盾的结果——bash 内部机理不值得纠缠。
- 做法：spawn 常驻进程只用一个定式：
  `setsid -f nohup <cmd> >>log 2>&1 </dev/null`，
  不加 `&`、不包子壳、不用 `$!`（PID 靠监听端口/cwd/cmdline 反查）。
  `-f` 强制 setsid 自身 fork 后立刻退出，目标进程从第一秒就与调用方零
  wait 关系；三向重定向到位（stdin 必须 /dev/null，std out/err 指日志文件），
  下游 pipe 形态（`| tail`/`| head`）下验证脚本正常退出才算合格。

## spawn 的后台 job 不 disown：脚本等价物是 do_wait 挂死、下游 pipe 永远等不到 EOF

- 症状：`bash scripts/release.sh 2>&1 | tail -N` 形态调用发布脚本时，脚本已完成
  全部工作（服务都健康了）但进程不退出，`tail` 也永远收不到输出。
- 根因：`(... setsid nohup node ... &)` 只解决了进程组/会话脱离，没解决两件事——
  ①bash 仍把后台 job 记在 job 表里，退出前 `do_wait` 等它；②node 继承脚本 stdout
  的 pipe fd，下游 `tail` 的生产者半数在 node 手里，EOF 永远不来。
- 做法：三条同时做到才算真的脱离——`setsid`（脱离会话）+ `disown`（出 job 表，
  bash 不再 wait）+ `</dev/null`（stdin 不接上游 fd）；stdout/stderr 必须显式重定向
  到日志文件，别让下游 pipe 被 spawn 的目标继承。隔离验证方式：用另一个端口模拟
  `bash x.sh | head -5`，head 能及时打满、脚本立即退出才算修到位。

## bash 包装脚本里 spawn 常驻进程：`$!` 拿到的可能是包装壳而非目标进程

- 症状：发布脚本 `(setsid nohup node server/index.mjs >> log 2>&1 & echo $! > pid)` 后，
  报告的"新后端 PID"是 `bash scripts/release.sh` 自己，真正 node 是它的子进程；
  脚本进程还因此卡住不退出。
- 根因：`bash <脚本>` 嵌套调用时，bash 为后台作业建包装子 shell，`$!` 取到的是作业
  的包装 PID；包装壳持有`目标进程后才 exec，exec 前 PID 被包装占用。
- 做法：spawn 常驻进程后不认 `$!`，按身份特征反查（监听端口 ∧ cwd=本仓库 ∧
  cmdline 前缀匹配，与 `scripts/release.sh` 的 `find_server_pid` 同一段）；
  反查不到宁可报错退出，不许拿错 PID 去杀或上报。spawn 行的尾括号写法
  `( ... & )` 也能避免包装壳残留。

## jsdom 没有布局引擎，布局回归在单元测试层不可见

- 症状：左栏收起后中右栏整片消失（`app-main` 实际宽 0），vitest 全绿。
- 根因：组件测试跑在 jsdom，jsdom 不算布局，grid 列宽与像素几何恒为 0，
  断言只能覆盖受控渲染（按钮在不在、回调对不对），覆盖不到「渲染后还剩多大」。
- 做法：布局类行为（宽高、可见性、裁切）的验收放真实浏览器 e2e，断言几何事实
  （`getBoundingClientRect().width`、可见元素数）；改动落在哪一层的能力域，验收就必须落在那一层，
  布局改动只在 jsdom 验等于没验。

## CSS grid auto-placement：absolute 子项不占位导致其余子项错位

- 症状：列模板从 `320px 1fr` 切到 `0 1fr` 后，主区被塞进 0 宽第一列，全部被 `overflow:hidden` 裁掉。
- 根因：展开按钮是 `position: absolute`，不参与网格占位；主区未显式指定列时，
  auto-placement 把它分配给了第一个网格项位置（0 宽列）。
- 做法：grid 容器列模板会动态切换、且容器内存在 absolute 定位子项时，常驻内容项显式钉列
  （如 `.app-main { grid-column: 2 }`），两态都消除 auto-placement 歧义；
  验证用 e2e 断言收起/展开两态下主区实际像素宽度。

## 同步采用远端快照时覆盖本端在途写入，险些丢数据

- 症状：多设备同步的轮询把远端快照采纳进本地状态时，本端防抖期内刚写入的消息（如刚落库的流式回答）会消失。
- 根因：合并只看了"已持久化的本地状态"，没看"还在防抖队列里、尚未上传的本地快照"；采用动作直接覆盖本端状态而不是与本端最新值再做一次合并。
- 做法：防抖快照参与一切合并（`poll` 里 `pendingLocal ?? getLocal()`）；`adoptRemote` 必须带基准快照，在 store 里与本端现值按同一基准三路并一次才落地。凡是"拿外部数据覆盖本地状态"的写法，都要问一句：覆盖瞬间本端有在途写入吗。

## 轮询无条件回推会造成多设备版本乒乓

- 症状：A 设备轮询发现远端更新 → 回推 → 版本 +1 → B 设备轮询发现版本变了 → 回推 → 互相把对方当成"有新数据"，版本号无限空转。
- 根因：多设备以版本号判断"有无新数据"，而回推本身也会产生版本号；合并结果与远端一致时回推毫无信息含量却照样抬高版本号。
- 做法：合并结果与远端一致（无回推价值）或与本地一致（无落盘价值）时跳过对应动作；deepEqual 判断先于落地与上传。凡是"检测到变更就写回"的循环，写回前先确认写回内容真的不同。


## 锚点高亮在目标元素自身查找后代，导致永远命中不了

- 症状：返回父节点后 `mark` 元素数为 0，锚点高亮完全不出现；单元测试却是绿的。
- 根因：`highlightInFragment` 接收容器后调用 `querySelector('[data-fragment-index="N"]')` 向下查找片段元素，而调用方传入的正是片段元素本身，因此查询结果恒为 null。测试里多套了一层容器，掩盖了这个差异。
- 做法：函数直接接收片段元素，不再自行查找；单元测试里补一条"片段元素自身带 `data-fragment-index`"的用例。凡是"在传入元素内部查找它自己"的写法，测试必须覆盖调用方真实传入的那一层。

## Range.surroundContents 跨越行内元素时抛 InvalidStateError

- 症状：`The Range has partially contains a non-Text node`。
- 根因：`surroundContents` 要求区间完整包含某个节点，选区跨越 `<strong>` 等行内元素时区间只包含其中一部分。
- 做法：改用 `extractContents()` 取出区间内容、构造 `mark` 后 `insertNode`，可跨行内元素合并成一个高亮。

## DOMPurify 在 node 测试环境下拿到的是工厂函数

- 症状：`default.sanitize is not a function`。
- 根因：DOMPurify 需要一个 DOM `window`；vitest 默认 node 环境没有，导入得到的是未初始化的工厂函数。
- 做法：涉及渲染与选区解析的测试文件首行声明 `// @vitest-environment jsdom`。

## 浏览器选区文本与 Markdown 纯文本的空白不一致

- 症状：跨列表项选中文字后，锚点定位与高亮都失败。
- 根因：浏览器选区取到的是渲染后的文本，块与块之间是一个空格；段落纯文本折行后也可能多出空格。
- 做法：定位统一走 `src/domain/text-match.ts` 的 `locateRange`，先精确匹配、再退到"去空白后匹配并映射回原文区间"；锚点解析与 DOM 高亮共用同一实现，不各写一套。

## 密钥放进浏览器等于半公开

- 症状：早期版本把 `AI_API_KEY` 存在 `localStorage` 并由前端直连模型接口，打开 DevTools 即可读到完整密钥。
- 根因：纯前端没有可信执行边界，任何落到浏览器的东西都属于使用者可见范围；靠"只有自己用"来当作安全前提，一旦设备共用或浏览器被同步就失效。
- 做法：密钥只存在于服务进程（`server/.env` 或环境变量），前端只调自有 `/api/chat`。验证方式是查产物里有没有密钥字样、看浏览器发出的外部请求是否为空。

## 代理转发流式响应必须关缓冲

- 症状：前端只收到一次完整响应或长时间无增量。
- 根因：nginx 默认开启 `proxy_buffering`，会把 SSE 攒在缓冲里；上游也可能被中间层聚合。
- 做法：`proxy_buffering off`、`proxy_cache off`、放宽 `proxy_read_timeout`，并回 `X-Accel-Buffering: no`；本机自验用真实 SSE 上游跑通增量渲染。

## 用 root 指静态目录会把部署位置钉死在 nginx 配置里

- 症状：换部署目录就要改 `/etc/nginx/conf.d/*.conf` 并 reload，配置里散落着文件系统路径。
- 根因：`root` / `alias` 表达的是"nginx 自己去磁盘找文件"，路径天然属于 nginx 配置；而 `proxy_pass` 只表达端口，进程换个目录重新起即可，nginx 无需改动。
- 做法：静态产物与 API 合并到一个 Node 进程（`server/index.mjs`），nginx 只做 `proxy_pass`。压缩等静态处理随之下沉到该进程（`createGzip`），不要在拆除 `root` 时把 nginx 里的 gzip 一并丢掉——那会让 236KB 的 JS 原样传输。

## 接入外部 API 密钥要先实测再写代码

- 症状：2026-10 接入 serper 搜索时，用户提供的密钥对三种查询参数（英文裸查询 / 英文带区域 / 中文带区域）全部返回 403 Unauthorized，而 jina reader 密钥同样环境下正常。
- 根因：密钥本身被服务端拒绝（失效、未激活或额度问题），与请求格式无关；若先写代码再测，会浪费在排查自己的实现上。
- 做法：拿到任何外部密钥，第一步用 curl 裸测（去掉自己代码的所有因素）确认连通性与状态码；工具调用失败时把状态码文本交还模型自行解释，而不是让 agent 循环崩溃。
