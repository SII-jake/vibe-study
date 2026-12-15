#!/usr/bin/env bash
# 一键发布：合并 → 质量门 → 推送 → 部署到远端（默认 vibe-study-deploy）。
#
# 用法：
#   bash scripts/deploy-remote.sh              # 全流程
#   bash scripts/deploy-remote.sh --dry-run    # 只跑质量门（会重写本机 dist/），不动 git、不推送、不打包 APK；仅做一次只读 ssh 确认远端可达
#   MANDATORY_UPDATE=1 bash scripts/deploy-remote.sh   # 本版有与服务端不兼容的改动，老壳必须更新
#
# 前提：要发的东西已经在分支上 commit 完——本脚本不替你提交，也不替你 bump versionName。
#
# 流程：
#   1 前置检查：工作区干净、依赖就位、远端可连、取远端仓库真实路径
#   2 同步基点
#   3 把当前分支快进合入 main（只接受快进），在合并后的树上跑质量门
#   4 读远端状态（HEAD、壳版本、服务端版本序号、强制更新底线）；已是最新就直接退出
#   5 版本纪律检查，然后推送 main（22 端口不通自动改走 443）
#   6 壳版本变了才重打 APK，连同更新策略送到远端并清掉旧包
#   7 同步远端依赖（package-lock 变了才装）→ 写服务端版本口径 → 结束远端后端触发
#     start_service.sh 重建 → 逐项核对线上口径
#
# 三条红线：
# - 远端只杀「cwd 是本仓库、命令行是 node server/index.mjs」的那一个进程，身份不匹配就中止，
#   绝不按端口粗暴杀进程。（远端还有另一个同名 start_service.sh 属于 synergy-bridge。）
# - 推送结果不信退出码，以远端 ref 实际指向为准（这条网络出过「推完退出码正常但没真上去」）。
# - 强制更新底线只升不降：新策略以远端现存底线为种子重算，绝不把本地策略文件盖过去。
#
# 远端交互一律走 `ssh host bash -s -- <args> <<'REMOTE'`：脚本体在本地展开，
# 远端只收纯净的 shell 文本，不必层层转义引号（内联双引号套 sed 已被实测吃掉过）。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(dirname "$SCRIPT_DIR")"

REMOTE_HOST="${DEPLOY_HOST:-vibe-study-deploy}"
PUBLIC_URL="${DEPLOY_PUBLIC_URL:-https://8.153.198.42:18003}"
# 本机到 github 的 22 端口被封，裸 fetch/push 会挂住；443 通道是实测可用路径
GITHUB_443='url.ssh://git@ssh.github.com:443/SII-jake/vibe-study.git.insteadOf=git@github.com:SII-jake/vibe-study.git'

DRY_RUN=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    -h|--help) sed -n '2,25p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "未知参数：$arg（可用：--dry-run）" >&2; exit 2 ;;
  esac
done

step() { printf '\n\033[1;34m== %s ==\033[0m\n' "$1"; }
note() { printf '   %s\n' "$1"; }
die() { printf '\033[1;31m部署中止：%s\033[0m\n' "$1" >&2; exit 1; }
# 用 ssh 自身超时参数兜住挂死；不套 timeout，省得函数里再分一层进程
rssh() {
  ssh -o BatchMode=yes -o ConnectTimeout=15 \
      -o ServerAliveInterval=5 -o ServerAliveCountMax=3 \
      "$REMOTE_HOST" "$@"
}

cd "$REPO_ROOT"

step "1/7 前置检查"
[ -f "$REPO_ROOT/package.json" ] || die "脚本位置异常：$REPO_ROOT 下没有 package.json"
[ -d "$REPO_ROOT/node_modules" ] || die "依赖未安装，先跑 npm install"
DIRTY="$(git status --porcelain --untracked-files=no)"
[ -z "$DIRTY" ] || die "工作区有未提交的改动，先 commit 或 stash：
$DIRTY"
# 远端仓库真实路径：后面 ssh 与 scp 都用它，避免 ~ 在不同环节展开行为不一致
REMOTE_REAL="$(rssh 'cd ~/workspace/vibe-study && pwd -P')" \
  || die "连不上远端 $REMOTE_HOST 或远端仓库不在 ~/workspace/vibe-study"
note "远端 $REMOTE_HOST:$REMOTE_REAL"

step "2/7 同步基点"
timeout 25 git fetch origin main >/dev/null 2>&1 \
  || timeout 150 git -c "$GITHUB_443" fetch origin main >/dev/null 2>&1 \
  || die "git fetch 失败（22 与 443 通道都不通）"
note "origin/main = $(git rev-parse --short origin/main)"

CURRENT_BRANCH="$(git rev-parse --abbrev-ref HEAD)"
[ "$CURRENT_BRANCH" != "HEAD" ] || die "当前处于游离 HEAD，先切到分支"
if [ "$CURRENT_BRANCH" = "main" ]; then
  MERGE_FROM=""
  note "当前已在 main"
else
  MERGE_FROM="$CURRENT_BRANCH"
  note "待合入 $CURRENT_BRANCH：领先 origin/main $(git rev-list --count "origin/main..$CURRENT_BRANCH") 个提交"
fi

if [ "$DRY_RUN" = "1" ]; then
  step "预演：质量门（当前分支的树）"
  npm test
  npm run typecheck
  npm run build
  printf '\n\033[1;33m预演结束：未改动 git、未推送、未打包 APK、未碰远端（本机 dist/ 已被重新构建）。'
  printf '实际执行会在合并后的树上再跑一遍质量门，然后推 main 并部署到 %s。\033[0m\n' "$REMOTE_HOST"
  exit 0
fi

step "3/7 合入 main 并跑质量门"
if [ -n "$MERGE_FROM" ]; then
  git checkout main --quiet
  git merge --ff-only origin/main --quiet
  git merge --ff-only "$MERGE_FROM" --quiet \
    || die "无法快进合并 $MERGE_FROM 到 main（main 已前进或分支有分叉）。
先把分支 rebase 到 origin/main 并 squash 成「完整一件事」，再重跑本脚本。"
else
  git merge --ff-only origin/main --quiet \
    || die "本地 main 与 origin/main 已分叉，无法快进。先人工处理分叉再重跑本脚本。"
fi
note "合并后 HEAD = $(git rev-parse --short HEAD)"

npm test
npm run typecheck
npm run build

LOCAL_HEAD="$(git rev-parse HEAD)"
LOCAL_VN="$(sed -n 's/^[[:space:]]*versionName "\([^"]*\)".*/\1/p' android/app/build.gradle | head -1)"
[ -n "$LOCAL_VN" ] || die "无法从 android/app/build.gradle 读到 versionName"
note "本地 $(git rev-parse --short HEAD) 壳版本 $LOCAL_VN"

step "4/7 读远端状态"
REMOTE_STATE="$(rssh bash -s -- "$REMOTE_REAL" <<'REMOTE'
cd "$1" || exit 3
# 每项用 \t 分隔并各自补换行：curl 与 .release-seq 都不带尾换行，直接拼会粘成一行
printf 'HEAD\t%s\n'    "$(git rev-parse HEAD 2>/dev/null || echo none)"
printf 'BODY\t%s\n'    "$(curl -s --max-time 3 http://127.0.0.1:8787/api/app-version 2>/dev/null || true)"
printf 'SEQ\t%s\n'     "$(cat dist/app/.release-seq 2>/dev/null || echo 0)"
printf 'MINDISK\t%s\n' "$(sed -n 's/.*"minVersionCode": *\([0-9]*\).*/\1/p' dist/app/update-policy.json 2>/dev/null | head -1)"
printf 'APKNAME\t%s\n' "$(ls dist/app/*.apk 2>/dev/null | head -1 | xargs -r basename)"
REMOTE
)" || die "读取远端状态失败"
field() { printf '%s\n' "$REMOTE_STATE" | awk -F'\t' -v k="$1" '$1==k {print $2; exit}'; }
R_HEAD="$(field HEAD)"
R_BODY="$(field BODY)"
R_SEQ="$(field SEQ)"
R_APK="$(field APKNAME)"
R_VN="$(printf '%s' "$R_BODY" | sed -n 's/.*"versionName":"\([^"]*\)".*/\1/p')"
[ -n "$R_VN" ] || R_VN="$(printf '%s' "$R_APK" | sed -n 's/^vibe-study-\(.*\)-release\.apk$/\1/p')"
# 底线种子只认远端磁盘上的策略文件；后端离线时 API 拿不到值，读成 0 会把底线算低
R_MIN="$(field MINDISK)"
case "$R_SEQ" in ''|*[!0-9]*) R_SEQ=0 ;; esac
case "$R_MIN" in ''|*[!0-9]*) R_MIN=0 ;; esac
note "远端 HEAD=${R_HEAD:0:8} 壳版本=${R_VN:-（无）} 服务端序号=$R_SEQ 底线=$R_MIN"

if [ "$R_HEAD" = "$LOCAL_HEAD" ]; then
  printf '\n\033[1;32m远端已是最新（%s），无需重复部署。\033[0m\n' "$(git rev-parse --short HEAD)"
  exit 0
fi

step "5/7 版本纪律检查并推送 main"
# 壳版本没变却动了 android/：新包 versionCode 不会抬高，手机永远收不到更新
ANDROID_DIFF=""
if [ -n "$R_HEAD" ] && [ "$R_HEAD" != "none" ] && git cat-file -e "$R_HEAD^{commit}" 2>/dev/null; then
  ANDROID_DIFF="$(git diff --name-only "$R_HEAD" "$LOCAL_HEAD" -- android/ || true)"
fi
if [ -n "$R_VN" ] && [ "$R_VN" = "$LOCAL_VN" ] && [ -n "$ANDROID_DIFF" ]; then
  die "android/ 有改动但 versionName 没变（仍是 $LOCAL_VN）。
先 bump android/app/build.gradle 的 versionName，否则新包 versionCode 不抬高，手机永远收不到更新。
改动文件：
$ANDROID_DIFF"
fi

timeout 40 git push origin main >/dev/null 2>&1 \
  || timeout 180 git -c "$GITHUB_443" push origin main >/dev/null 2>&1 \
  || die "推送 main 失败（22 与 443 通道都不通）"
REMOTE_MAIN="$(timeout 60 git -c "$GITHUB_443" ls-remote origin refs/heads/main | cut -f1 || true)"
[ "$REMOTE_MAIN" = "$LOCAL_HEAD" ] \
  || die "远端 main 未指向本地提交：远端 ${REMOTE_MAIN:0:8} ≠ 本地 ${LOCAL_HEAD:0:8}"
note "已推送，远端 main = $(git rev-parse --short HEAD)"

step "6/7 打包与上传"
APK_PATH=""
NEED_APK=0
[ "$R_VN" = "$LOCAL_VN" ] || NEED_APK=1
if [ "$NEED_APK" = "0" ] && [ "${MANDATORY_UPDATE:-0}" = "1" ]; then
  die "MANDATORY_UPDATE=1 但壳版本没变（仍是 $LOCAL_VN），本次不会有新 APK，强制更新无处落地。
强制更新只在本版带不兼容改动时使用，那种情况必须 bump versionName 一起发。"
fi
if [ "$NEED_APK" = "0" ]; then
  note "壳版本未变（$LOCAL_VN），跳过重打 APK，只更新前端与服务端版本"
else
  note "壳版本 $R_VN → $LOCAL_VN，重打 APK"
  bash "$SCRIPT_DIR/publish-apk.sh"
  APK_PATH="$REPO_ROOT/dist/app/vibe-study-${LOCAL_VN}-release.apk"
  [ -f "$APK_PATH" ] || die "打包结束但未找到 $APK_PATH"

  # 强制更新底线只升不降：以远端现存底线为种子重算，绝不把本地策略文件原样盖过去
  if [ "${MANDATORY_UPDATE:-0}" = "1" ]; then MANDATORY_FLAG=true; else MANDATORY_FLAG=false; fi
  NEW_MIN="$(node --input-type=module -e "
    import { nextMinVersionCode } from '$REPO_ROOT/server/app-version.mjs'
    console.log(nextMinVersionCode($R_MIN, '$LOCAL_VN', $MANDATORY_FLAG))
  ")" || die "计算强制更新底线失败"
  case "$NEW_MIN" in ''|*[!0-9]*) die "底线计算结果非法：$NEW_MIN" ;; esac
  [ "$NEW_MIN" -ge "$R_MIN" ] \
    || die "底线会从 $R_MIN 降到 $NEW_MIN，违反只升不降，已中止"
  node --input-type=module -e "
    import { writeFileSync } from 'node:fs'
    writeFileSync(
      '$REPO_ROOT/dist/app/update-policy.json',
      JSON.stringify({ minVersionCode: $NEW_MIN, mandatory: $MANDATORY_FLAG, versionName: '$LOCAL_VN' }, null, 2) + '\n',
    )
  " || die "写本地更新策略失败"
  note "更新策略：底线 $R_MIN → $NEW_MIN（$([ "$MANDATORY_FLAG" = "true" ] && echo 强制更新 || echo 可选更新)）"

  scp -o BatchMode=yes "$APK_PATH" "$REPO_ROOT/dist/app/update-policy.json" \
    "$REMOTE_HOST:$REMOTE_REAL/dist/app/" >/dev/null || die "上传 APK 失败"
  # /api/app-version 取 versionCode 最大的包，遗留旧包会下发错元数据
  rssh bash -s -- "$REMOTE_REAL" "$LOCAL_VN" <<'REMOTE' || die "清理远端旧 APK 失败"
cd "$1/dist/app" || exit 3
find . -maxdepth 1 -name '*.apk' ! -name "vibe-study-$2-release.apk" -delete
printf '   远端现存 APK：%s\n' "$(ls *.apk 2>/dev/null | tr '\n' ' ')"
REMOTE
fi

# 服务端版本第二口径：壳版本变了从 1 重计，否则自增（与 release.sh 同一算法）
if [ "$NEED_APK" = "1" ]; then SEQ=1; else SEQ=$((R_SEQ + 1)); fi
SERVER_VERSION="${LOCAL_VN}.${SEQ}"
rssh bash -s -- "$REMOTE_REAL" "$SEQ" "$SERVER_VERSION" <<'REMOTE' || die "写远端版本口径失败"
cd "$1" || exit 3
printf '%s' "$2" > dist/app/.release-seq
printf '{"version":"%s"}' "$3" > dist/server-version.json
REMOTE
note "服务端版本 $SERVER_VERSION"

step "7/7 触发远端重建并核对"

# 依赖同步：新增依赖时必须先在远端装好，否则构建失败——而守护脚本没有 set -e，
# 会拿旧 dist 起服务，表现成「部署看着完成、跑的仍是旧代码」（2026-12-15 实测：
# 新增 pdfjs-dist 后远端构建失败，180s 后仍回旧 build-info）。
# 顺序有讲究：先 pull 到本次提交，package-lock.json 才是新的，装出来的依赖才对。
# 远端默认 PATH 里没有 node/npm，统一走 nvm 那一份。
printf '   同步远端依赖'
rssh bash -s -- "$REMOTE_REAL" <<'REMOTE' || die "远端依赖同步失败（git pull 或 npm install 出错，看上面输出）"
export PATH="$HOME/.nvm/versions/node/v24.14.0/bin:$PATH"
cd "$1" || exit 3
BEFORE="$(sha256sum package-lock.json 2>/dev/null | cut -d' ' -f1)"
git pull --ff-only --quiet || { echo "git pull 失败（远端可能有未跟踪文件挡住）" >&2; exit 4; }
AFTER="$(sha256sum package-lock.json 2>/dev/null | cut -d' ' -f1)"
if [ "$BEFORE" != "$AFTER" ] || [ ! -d node_modules ]; then
  echo " → 依赖有变化，安装中"
  npm install --no-audit --no-fund >/dev/null || exit 5
  echo " → 依赖已装好"
else
  echo " → 依赖未变，跳过"
fi
REMOTE

OLD_PID="$(rssh 'ss -tlnpH "sport = :8787" 2>/dev/null | grep -oP "pid=\K[0-9]+" | head -1' || true)"
if [ -n "$OLD_PID" ]; then
  # PID 可能在读取瞬间退出：读不到就当身份不匹配处理，别让 set -e 直接掀翻
  IDENT="$(rssh bash -s -- "$OLD_PID" <<'REMOTE' || true
P="$1"
readlink "/proc/$P/cwd" 2>/dev/null || echo "(不可读)"
tr '\0' ' ' < "/proc/$P/cmdline" 2>/dev/null || echo "(不可读)"
REMOTE
)"
  R_CWD="$(printf '%s\n' "$IDENT" | sed -n 1p)"
  R_CMD="$(printf '%s\n' "$IDENT" | sed -n 2p)"
  [ "$R_CWD" = "$REMOTE_REAL" ] \
    || die "8787 占用者的工作目录不匹配（$R_CWD ≠ $REMOTE_REAL），拒绝误杀"
  [ "$R_CMD" = "node server/index.mjs " ] \
    || die "8787 占用者的命令行不匹配（$R_CMD），拒绝误杀"
  rssh bash -s -- "$OLD_PID" <<'REMOTE' || die "结束旧后端失败"
kill "$1"
REMOTE
  note "已结束旧后端 PID=$OLD_PID，守护脚本正在 pull + build"
else
  note "远端当前无后端进程，守护脚本会直接冷启动"
fi

# 重建完成的判据三条同时成立：HEAD 到位、build-info 的 commit 与 HEAD 相同且 dirty=false、
# 接口回报的壳版本与服务端版本都是本次的。只看进程在不在会被「旧 dist 冒充新版」骗过去。
printf '   等待重建（构建约 45–60s，最多 180s）'
READY=0
for _ in $(seq 1 45); do
  sleep 4
  printf '.'
  STATE="$(rssh bash -s -- "$REMOTE_REAL" <<'REMOTE' 2>/dev/null || true
cd "$1" 2>/dev/null || exit 3
printf 'HEAD\t%s\n'   "$(git rev-parse HEAD 2>/dev/null || echo none)"
printf 'COMMIT\t%s\n' "$(sed -n 's/.*"commit": "\([0-9a-f]*\)".*/\1/p' dist/build-info.json 2>/dev/null | head -1)"
printf 'DIRTY\t%s\n'  "$(sed -n 's/.*"dirty": \(true\|false\).*/\1/p' dist/build-info.json 2>/dev/null | head -1)"
printf 'BODY\t%s\n'   "$(curl -s --max-time 3 http://127.0.0.1:8787/api/app-version 2>/dev/null || true)"
REMOTE
)"
  rfield() { printf '%s\n' "$STATE" | awk -F'\t' -v k="$1" '$1==k {print $2; exit}'; }
  if [ "$(rfield HEAD)" = "$LOCAL_HEAD" ] \
    && [ "$(rfield COMMIT)" = "$LOCAL_HEAD" ] \
    && [ "$(rfield DIRTY)" = "false" ] \
    && printf '%s' "$(rfield BODY)" | grep -q "\"versionName\":\"$LOCAL_VN\"" \
    && printf '%s' "$(rfield BODY)" | grep -q "\"serverVersion\":\"$SERVER_VERSION\""; then
    READY=1
    break
  fi
done
printf '\n'
if [ "$READY" != "1" ]; then
  echo "--- 远端实况 ---"
  rssh bash -s -- "$REMOTE_REAL" <<'REMOTE' || true
cd "$1" || exit 3
echo "HEAD=$(git rev-parse --short HEAD 2>/dev/null)"
cat dist/build-info.json 2>/dev/null || echo "(无 build-info)"
echo
curl -s --max-time 3 http://127.0.0.1:8787/api/app-version || echo "(接口不可达)"
REMOTE
  die "180s 内未等到远端以 $LOCAL_VN / $SERVER_VERSION 应答。
最常见原因：远端构建失败（比如 tsc 报错），但守护脚本没有 set -e，仍用旧 dist 起了服务——
这正是静默陈旧：进程在、接口通，跑的还是旧代码。按上面 HEAD 与 build-info 是否相符排查。"
fi
note "远端 $(git rev-parse --short HEAD)，build-info 相符且 dirty=false"

step "核对公网口径"
PUB_BODY="$(curl -sk --max-time 20 "$PUBLIC_URL/api/app-version")" || die "公网 $PUBLIC_URL 不可达"
note "$PUB_BODY"
printf '%s' "$PUB_BODY" | grep -q "\"versionName\":\"$LOCAL_VN\"" \
  || die "公网下发壳版本不符（期望 $LOCAL_VN）"
printf '%s' "$PUB_BODY" | grep -q "\"serverVersion\":\"$SERVER_VERSION\"" \
  || die "公网下发服务端版本不符（期望 $SERVER_VERSION）"

if [ -n "$APK_PATH" ]; then
  WANT_SHA="$(sha256sum "$APK_PATH" | cut -d' ' -f1)"
  GOT_SHA="$(curl -sk --max-time 180 "$PUBLIC_URL/app/vibe-study-${LOCAL_VN}-release.apk" | sha256sum | cut -d' ' -f1)" \
    || die "公网 APK 下载失败"
  [ "$WANT_SHA" = "$GOT_SHA" ] \
    || die "公网 APK 哈希不符：本地 ${WANT_SHA:0:16}… ≠ 公网 ${GOT_SHA:0:16}…"
  note "公网 APK 哈希一致 ${WANT_SHA:0:16}…"
fi

POLICY="$(rssh bash -s -- "$REMOTE_REAL" <<'REMOTE'
cat "$1/dist/app/update-policy.json" 2>/dev/null
REMOTE
)" || POLICY='（读取失败）'
FINAL_MIN="$(printf '%s' "$POLICY" | sed -n 's/.*"minVersionCode": *\([0-9]*\).*/\1/p')"
if [ -n "$FINAL_MIN" ]; then
  # 只在真的读到数字时对拍：读失败不能反过来伪装成"底线被降"
  [ "$FINAL_MIN" -ge "$R_MIN" ] \
    || die "远端底线被降到 $FINAL_MIN（部署前是 $R_MIN），违反只升不降，请人工检查远端 update-policy.json"
else
  note "警告：未能读到远端 update-policy.json 的底线，本次未做底线对拍"
fi

printf '\n\033[1;32m部署完成：壳版本 %s｜服务端版本 %s｜远端 %s\033[0m\n' \
  "$LOCAL_VN" "$SERVER_VERSION" "$(git rev-parse --short HEAD)"
printf '更新策略：%s\n' "$(printf '%s' "$POLICY" | tr -d '\n')"
if [ -n "$APK_PATH" ]; then
  printf '\n手机要装新壳才生效：打开 App，启动页提示 %s，点「现在更新」。\n' "$LOCAL_VN"
fi
