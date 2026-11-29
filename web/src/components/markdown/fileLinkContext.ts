import { createContext, useContext } from 'react'

/**
 * 相对文件链接的处理者。
 *
 * 默认 null：保持原有行为（相对地址按 https:// 拼出去，由浏览器打开）。
 * 只有实验区会注入它——那里的相对路径指向宿主工作区里的真实文件，浏览器打不开，
 * 必须回头向 Synergy 取字节。聊天视图不注入，因此行为完全不变。
 */
export type FileLinkHandler = (path: string) => void

export const FileLinkContext = createContext<FileLinkHandler | null>(null)

export const useFileLink = () => useContext(FileLinkContext)
