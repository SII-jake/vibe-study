/**
 * 控件面板的文案（对应 Synergy `render/labels.ts` 里 controls.ts 用到的那几条）。
 *
 * 宿主用的是 lingui 描述符，这里退化成按语言取字符串：注入到画布的代码是运行期序列化的，
 * 拿不到本仓库的 i18n 运行时，只能把选好的语言直接塞进去。
 */
export type RenderControlsLabels = Record<string, string>

const ZH: RenderControlsLabels = {
  parameters: '参数',
  variants: '变体',
  reset: '重置',
  original: '按住查看原始',
  review: '提交改动',
  changes: '我对这个可视化的改动：',
  previous: '上一月',
  next: '下一月',
  tooMany: '控件或对象数量超出上限。',
  invalidControls: '控件定义不合法。',
  invalidVariants: '变体定义不合法。',
  invalidDate: '日期不合法。',
  invalidIcon: '未知图标。',
}

const EN: RenderControlsLabels = {
  parameters: 'Parameters',
  variants: 'Variants',
  reset: 'Reset',
  original: 'Hold to view original',
  review: 'Review changes',
  changes: 'Changes I made to this visual:',
  previous: 'Previous month',
  next: 'Next month',
  tooMany: 'Too many visual controls or objects.',
  invalidControls: 'Invalid visual control definition.',
  invalidVariants: 'Invalid visual variant definition.',
  invalidDate: 'Invalid calendar date.',
  invalidIcon: 'Unknown visual icon.',
}

export const renderControlsLabels = (locale: string): RenderControlsLabels =>
  locale.startsWith('zh') ? ZH : EN