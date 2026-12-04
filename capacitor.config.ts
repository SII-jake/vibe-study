import type { CapacitorConfig } from '@capacitor/cli'

/**
 * 远程壳模式：APK 内的 WebView 直接加载 https://study.sii.edu.cn。
 * 页面、密钥、agent 工具链全部留在服务端，改前端重新部署服务端即可，APK 不需要重打。
 */
const config: CapacitorConfig = {
  appId: 'cn.sii.yjzhou.vibestudy',
  appName: 'vibe study',
  // 壳内只打包启动页；服务器地址由启动页保存，不进构建产物。
  webDir: 'android-shell',
  server: {
    // 启动页允许把 WebView 导向任意服务器地址（用户自配的服务器难免是未知主机）。
    // 源码依据：HostMask "*" 通配任意 host，命中 allowNavigation 的导航留在壳内，
    // 否则会被甩到系统浏览器。
    allowNavigation: ['*'],
  },
  android: {
    allowMixedContent: false,
  },
  plugins: {
    StatusBar: {
      // WebView 不覆盖状态栏（配合 MainActivity.setDecorFitsSystemWindows）。
      // 否则 Android 15+ 强制 edge-to-edge 下「＋新会话」会与系统状态栏重叠。
      overlaysWebView: false,
      // 不在这里固定 style：插件初始化会把状态栏图标压成浅色（白），而底色仍是浅色，
      // 于是白底压白字（用户 2026-12-04 夜间模式下看不清）。深浅色统一交给
      // MainActivity 的 VibeTheme 桥按前端当前主题设置。
    },
  },
}

export default config
