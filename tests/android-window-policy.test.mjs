// 真机反馈①②⑤（2026-11-20 第四轮）壳侧红线：
// ① 查看引用文章后返回"直接回到新会话"——根因是 window.open('_blank')
//   的外链被 WebView 自己承接并留下历史，返回时页面像被重置。外部页面
//   一律转交系统浏览器，WebView 不再产生外部历史。
// ② 新会话页滑动返回会翻出"选择服务器"页——boot.js 从本地启动资产跳
//   到远程会话页后 WebView 历史里躺着选服页。会话页返回键只负责退追问
//   层（vite-back），无层时按无操作处理，绝不再走 WebView 历史回退。
// ⑤ 白底下时间/电量看不见——状态栏必须显式声明，不能靠系统自动推断。
//   2026-12-04 起应用支持深色主题，写死浅色会让夜间模式白底压白字，改为跟随主题。
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const mainActivity = readFileSync(
  join(repoRoot, 'android/app/src/main/java/cn/sii/yjzhou/vibestudy/MainActivity.java'),
  'utf8',
)

describe('MainActivity：窗口与系统栏策略（真机反馈①②⑤）', () => {
  it('window.open 的目标 URL 被壳接住：外链交系统浏览器，内链原位加载（①）', () => {
    expect(mainActivity).toContain('onCreateWindow')
    expect(mainActivity).toContain('Intent.ACTION_VIEW')
    expect(mainActivity).toContain('BridgeWebChromeClient')
  })

  it('WebViewClient 同步拦非同源 http(s) 导航（①的直达链路）', () => {
    expect(mainActivity).toContain('shouldOverrideUrlLoading')
    expect(mainActivity).toContain('isExternalHttpUrl')
  })

  it('启动选服页（本地壳资产）里跳往服务器的导航必须放行——登录跳浏览器回退修复', () => {
    // 1.0.8 实测回退：isExternalHttpUrl 以当前页 host 比目标 host，
    // 选服页 host 是 localhost/file:// 天然不同源，登录一跳就被扔去系统浏览器。
    // 判定必须以 isChatPage() 为闸：只在远程会话页里才谈"外链"。
    expect(mainActivity).toContain('!isChatPage()')
    expect(mainActivity).toMatch(/shouldOverrideUrlLoading[\s\S]{0,600}isChatPage\(\)/)
  })

  it('会话页返回键不再触发 WebView 历史回退（②：无层按无操作处理）', () => {
    // 只有非会话页（boot 选服页）才交还系统默认分发
    expect(mainActivity).toContain('!isChatPage()')
    expect(mainActivity).toContain('vite-back')
  })

  it('系统栏跟随应用主题：深色底配浅色图标，浅色底配深色图标（⑤ + 2026-12-04 夜间看不清）', () => {
    // ⑤ 当时的结论是"应用只有浅色主题，状态栏写死浅色"；后来前端支持了深色主题，
    // 写死就变成夜间模式下白底压白字。现在必须按当前主题动态设置。
    expect(mainActivity, '必须有按主题设置系统栏的入口').toContain('applySystemBars')
    expect(mainActivity, '图标明暗要跟着主题翻转').toMatch(
      /setAppearanceLightStatusBars\(!dark\)/,
    )
    expect(mainActivity, '导航栏同理').toMatch(/setAppearanceLightNavigationBars\(!dark\)/)
    expect(mainActivity, '前端要能通过桥通知壳').toContain('"VibeTheme"')
    expect(mainActivity, '启动时先按浅色落地，页面加载后再由前端纠正').toContain(
      'applySystemBars(false)',
    )
  })
})
