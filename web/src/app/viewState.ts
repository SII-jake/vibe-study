import { create } from 'zustand'

/**
 * 顶部视图切换：聊天（本地 IndexedDB + /api/nodes）与实验（Synergy）是两个
 * 独立引擎，切换只换渲染树，不迁移任何状态。
 *
 * 放在 zustand 而不是 App 的 useState：切换器位于两侧各自的侧栏里，
 * 而侧栏与内容区是兄弟节点，用共享状态比逐层传 props 更稳。
 */
export type AppView = 'chat' | 'agent'

export const useAppView = create<{ view: AppView }>(() => ({ view: 'chat' }))

export const setAppView = (view: AppView) => useAppView.setState({ view })
