/**
 * 正文里的项目选择。
 *
 * 原先新开一个会话得先去左侧栏点项目、再点"新建实验"，手机上侧栏还是抽屉，
 * 进去选完再退出来，路径长且别扭（用户 2026-11-30）。新对话本来就没有归属项目，
 * 所以把这一步搬到对话界面中间：一屏之内看清项目列表并选完。
 */
import { useState } from 'react'

import { useTranslate } from '../../i18n/index.js'
import type { AgentProject } from '../types.js'
import styles from './Agent.module.css'

export const ProjectChooser = ({
  projects,
  onPick,
}: {
  projects: AgentProject[]
  onPick: (scopeID: string) => void
}) => {
  const t = useTranslate()
  // 点过一次就锁住：连点两下会各开一个草稿，后一个把前一个顶掉
  const [picked, setPicked] = useState(false)

  if (projects.length === 0) {
    return <div className={styles.chooserEmpty}>{t('agentNoProjects')}</div>
  }

  return (
    <div className={styles.chooser}>
      {projects.map((project) => (
        <button
          key={project.id}
          type="button"
          className={styles.chooserRow}
          disabled={picked}
          onClick={() => {
            setPicked(true)
            onPick(project.id)
          }}
        >
          <span className={styles.chooserName}>{project.name || project.id}</span>
        </button>
      ))}
    </div>
  )
}
