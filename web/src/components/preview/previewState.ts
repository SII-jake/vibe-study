/**
 * 全应用共用的"正在预览什么"。
 *
 * 图片与文本文件的入口散在两棵树里：聊天视图（上传的图片/文件、正文里的图片）
 * 和实验区（对话图片、工作区文件链接）。各存一份状态会出现"同一样东西在不同
 * 视图点开行为不一样"，所以状态放一处、预览层只在 App 挂一次。
 *
 * 只存要显示什么与怎么下载，不存渲染细节。
 */
import { create } from 'zustand'

export type PreviewTarget =
  /** 图片：src 已经是能直接塞进 <img> 的地址（资产图已换成读取路径） */
  | { kind: 'image'; src: string; alt: string; download?: () => void }
  /** 文本文件：正文已读回 */
  | {
      kind: 'text'
      filename: string
      text: string
      /** 上游按行数上限截断时置真，预览层会说明"只显示开头" */
      truncated?: boolean
      download?: () => void
    }
  /** 看不了的类型：如实说明，不假装能看 */
  | { kind: 'unsupported'; filename: string; note: string; download?: () => void }

type PreviewState = {
  current: PreviewTarget | null
  open: (target: PreviewTarget) => void
  close: () => void
}

export const usePreviewState = create<PreviewState>((set) => ({
  current: null,
  open: (target) => set({ current: target }),
  close: () => set({ current: null }),
}))

/** 组件外打开预览（链接点击、附件点击都在渲染树深处）。 */
export const openPreview = (target: PreviewTarget) => usePreviewState.getState().open(target)
