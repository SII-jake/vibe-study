/**
 * 文本选择守卫（Android 远程壳配套；自退役旧前端 src/ui/selection-guard.ts 移植）。
 *
 * 解决的问题：正文长按选择时，系统 ActionMode 菜单会与页面自己的「就这段提问」
 * 浮层同时弹出（真实手机反馈）。Web 层没有 API 屏蔽系统菜单，由原生壳在
 * onActionModeStarted 时拦截；本模块只负责把「当前焦点是否在可编辑元素」
 * 实时同步给原生层：
 * - 正文/按钮等不可编辑区域：壳浮现系统选择菜单时立即 finish；
 * - input/textarea/contenteditable：焦点在其上时放行（粘贴、全选菜单仍可用）。
 *
 * 原生桥：壳通过 addJavascriptInterface 注入 window.VibeSelectionGuard；
 * 纯浏览器环境没有该对象时静默跳过。壳侧源码见
 * android/app/src/main/java/cn/sii/yjzhou/vibestudy/MainActivity.java。
 */

declare global {
  interface Window {
    VibeSelectionGuard?: { setEditableFocused(focused: boolean): void }
  }
}

/** 判断焦点元素是否可编辑（自身或祖先 contenteditable 也算）。 */
export function isEditableElement(el: Element | null): boolean {
  if (!el) return false
  if (
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement
  ) {
    return !el.disabled
  }
  return el.closest('[contenteditable="true"]') !== null
}

/**
 * 判断元素是否落在「可选中复制」的正文区（`data-select-text`）。
 *
 * 正文不是可编辑元素，但用户要能选中一段再复制：壳侧 onActionModeStarted
 * 只问「放不放行」，不问「可不可编辑」，所以这里把两个来源分开判定、合并上报。
 * 只标消息正文，不标按钮/装饰区，避免把抑制一并放掉。
 */
export function isSelectableTextElement(el: Element | null): boolean {
  if (!el) return false
  return el.closest('[data-select-text]') !== null
}

/**
 * 最后一次按下的目标。
 *
 * 手机长按的时序是「按下 → 选区形成 → 系统菜单启动」，而壳在 onActionModeStarted
 * 里只读一次我们上报的值。若只靠 selectionchange 上报，可能晚于那一刻，菜单照样被
 * mode.finish() 掐掉。按下时就把目标记下来，让判定提前成立。
 */
let lastPointerTarget: Element | null = null

/**
 * 当前是否放行系统选择菜单：可编辑上下文 > 选区所在元素 > 焦点 > 按下目标。
 * 输入框持焦后再长按正文，长按点已不在输入框里——此时若只按焦点放行，
 * 系统菜单会在正文区重新漏出；以选区所在元素为准，覆盖焦点口径。
 */
function editableContextNow(): boolean {
  /**
   * 按下的元素先判，而且必须放在最前面（用户 2026-12-03：两个输入框都弹不出菜单）。
   *
   * 原来把「存在非折叠选区」放在最前面并直接 return，于是页面上只要残留一段正文选区，
   * 后续任何操作都按那段选区判定——输入框内部的选区不会出现在 window.getSelection()
   * 里，抓到的是残留选区，于是输入框被连带判成禁区，粘贴菜单被壳 finish 掉。
   *
   * 手指按下的地方最可信：长按的 ActionMode 一定在 pointerdown 之后启动。
   */
  if (isEditableElement(lastPointerTarget) || isSelectableTextElement(lastPointerTarget)) return true
  // 没按过可放行的地方，才看选区：覆盖「输入框还持焦、但用户已经长按正文」的情况
  const selection = window.getSelection()
  if (selection && !selection.isCollapsed && selection.rangeCount > 0) {
    const anchor = selection.anchorNode
    if (anchor) {
      const el = anchor.nodeType === Node.ELEMENT_NODE ? (anchor as Element) : anchor.parentElement
      return isEditableElement(el) || isSelectableTextElement(el)
    }
  }
  // 最后才看焦点：键盘唤起菜单，或还没按过任何地方
  return isEditableElement(document.activeElement) || isSelectableTextElement(document.activeElement)
}

/** 把当前上下文推给原生层；桥不存在时静默。值没变就不重复过桥。 */
let lastReported: boolean | null = null
function notifyNative() {
  const next = editableContextNow()
  if (next === lastReported) return
  lastReported = next
  window.VibeSelectionGuard?.setEditableFocused(next)
}

/**
 * 安装状态同步：focusin 立即同步；focusout 延后一拍——
 * focusout 触发时新焦点尚未落地，须等焦点落定后再读 activeElement。
 * selectionchange 同步覆盖选区变化（长按点移动、选区折叠回焦点口径）。
 * 返回拆除函数（测试用；生产环境随页面生命周期存活，不拆）。
 */
export function installSelectionGuard(): () => void {
  const onFocusOut = () => {
    setTimeout(notifyNative, 0)
  }
  // 按下即登记目标：手机长按时壳在 onActionModeStarted 里只读一次值，
  // 那一刻选区往往还没形成、selectionchange 还没派发，只靠它上报会晚一拍。
  // 不做「松手清空」：安卓长按的选择菜单可能在 pointerup 之后才起来，清掉会把
  // 刚放行的判定又打回抑制。每次按下都会覆盖这里，本来也不会串到下一次操作。
  const onPointerDown = (event: Event) => {
    lastPointerTarget = event.target instanceof Element ? event.target : null
    notifyNative()
  }
  document.addEventListener('pointerdown', onPointerDown, true)
  document.addEventListener('focusin', notifyNative, true)
  document.addEventListener('focusout', onFocusOut, true)
  document.addEventListener('selectionchange', notifyNative)
  return () => {
    document.removeEventListener('pointerdown', onPointerDown, true)
    document.removeEventListener('focusin', notifyNative, true)
    document.removeEventListener('focusout', onFocusOut, true)
    document.removeEventListener('selectionchange', notifyNative)
    lastReported = null
    lastPointerTarget = null
  }
}
