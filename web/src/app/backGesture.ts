/**
 * 系统返回手势的分叉（用户 2026-12-01）。
 *
 * 安卓侧滑返回由壳派发 `vite-back` 事件。原先只在"有追问层可退"时才交给前端，
 * 退回会话根层后没人接，壳按既有决定什么都不做——用户在根层左滑会觉得没反应。
 * 现在根层改为打开/收起侧栏抽屉，与"退一层"是同一套手势语义：手势永远在收，
 * 只是最外层收的是侧栏。
 *
 * "壳要不要派发"由前端通过 VibeBackKey 桥实时上报，因此这条链路纯前端即可，
 * 不必重打 APK。上报口径是两项之和：
 *   - 有没有深层可退（SessionView 随 pane 上报）；
 *   - 是不是移动端（桌面没有系统返回手势）。
 *
 * 一处若各写一次桥值就会互相覆盖，所以合并只在这里发生。
 */
import { useEffect } from 'react'

import {
  closeMobileSider,
  openMobileSider,
  useMobileSider,
} from '../components/sider/mobileSiderState.js'

type BackKeyBridge = { setHasLayer(hasLayer: boolean): void }

/** 有深层可退（追问层等），由 SessionView 上报 */
let deepLayer = false
/** 会话页有浮层占着返回键（追问树面板、追问弹层等），由 SessionView 上报 */
let sessionOverlay = false
/** 盖在抽屉之上的全屏浮层：key → 关闭动作，后注册的视为更靠上层 */
const overlays = new Map<string, () => void>()
/** 当前是否接管根层返回（移动端） */
let gestureEnabled = false

const bridge = () => (window as { VibeBackKey?: BackKeyBridge }).VibeBackKey

/** 任一成立就要壳派发手势；否则壳不知道这一层有人接，会直接退应用 */
const sync = () => {
  bridge()?.setHasLayer(deepLayer || sessionOverlay || overlays.size > 0 || gestureEnabled)
}

/**
 * 登记/注销一个全屏浮层的关闭动作。手势到来时先收最靠上那一层，
 * 而不是在它背后打开抽屉——抽屉层级 800，全屏预览 1000，开了也看不见。
 *
 * 只收全屏浮层：锚定在按钮上的小下拉虽然层级更高（2000），但抽屉露在它
 * 旁边仍然看得见，用户按一次能收到两个反应，反而不该由这里抢着关。
 */
export const setOverlay = (key: string, close: (() => void) | null) => {
  if (close) overlays.set(key, close)
  else overlays.delete(key)
  sync()
}

/** 收掉最靠上的一层；没有浮层返回 false */
const closeTopOverlay = (): boolean => {
  const top = [...overlays.values()].at(-1)
  if (!top) return false
  top()
  return true
}

/**
 * SessionView 上报"返回键在会话页被谁占着"；别处不要直接写 VibeBackKey，
 * 否则会互相覆盖。
 *
 * overlay 单独记而不是并进 deepLayer：浮层开着时根层不该弹侧栏，但也不代表
 * "有追问层可退"——两者语义不同，混在一起会让侧栏在关浮层那次按返回时抢走手势。
 */
export const setHasDeepLayer = (value: boolean, overlay = false) => {
  if (deepLayer === value && sessionOverlay === overlay) return
  deepLayer = value
  sessionOverlay = overlay
  sync()
}

/**
 * 移动端接管根层返回：收浮层，其次开/收侧栏。
 *
 * 深层已经退过层的手势不再动侧栏——否则一次左滑有时退两层、有时顺手弹侧栏。
 * 判据取两重：SessionView 是否上报了深层，以及事件是否已被消费。
 */
export const useBackGestureSider = (enabled: boolean) => {
  useEffect(() => {
    gestureEnabled = enabled
    sync()
    // 壳每次 onResume 都新建一个 BackKeyBridge（字段默认 false），切后台再回来
    // 桥就换成空的新对象，而本模块仍记得已同步过——手势会退回"没反应"。
    // 回到前台/重新聚焦时补推一次，把这层状态重新灌进去。
    const resync = () => sync()
    window.addEventListener('focus', resync)
    document.addEventListener('visibilitychange', resync)
    return () => {
      window.removeEventListener('focus', resync)
      document.removeEventListener('visibilitychange', resync)
      gestureEnabled = false
      sync()
    }
  }, [enabled])

  useEffect(() => {
    if (!enabled) return
    const onBackKey = (event: Event) => {
      // 深层与浮层优先：退层/关浮层由 SessionView 处理，这里不参与。
      // defaultPrevented 是第二重保险——SessionView 的监听器因 React 子先于父
      // 挂载而排在本组件之前，正常情况下它已经 preventDefault。
      if (deepLayer || sessionOverlay || event.defaultPrevented) return
      event.preventDefault()
      // 全屏浮层（图片预览）盖在抽屉之上：先收它，
      // 否则抽屉在它背后打开，用户看到的还是"没反应"。
      if (closeTopOverlay()) return
      if (useMobileSider.getState().open) closeMobileSider()
      else openMobileSider()
    }
    document.addEventListener('vite-back', onBackKey)
    return () => document.removeEventListener('vite-back', onBackKey)
  }, [enabled])
}
