/**
 * 会话模型选择器。
 *
 * 只列"已连接 provider"的模型：Synergy 全量目录是 1200 个模型 / 37 个 provider，
 * 全放出来无从选起；已连接的实测是 90 个 / 6 个 provider。搜索走上游 query，
 * 不在前端过滤——前端只能过滤已加载的一页。
 */
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'

import { useTranslate } from '../../i18n/index.js'
import { useAnchoredPosition, useDismiss } from '../../components/base/anchored.js'
import { useAgentStore } from '../store.js'
import styles from './Agent.module.css'

export const ModelPicker = () => {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const sessionID = useAgentStore((state) => state.sessionID)
  const draft = useAgentStore((state) => state.draft)
  const scopeID = useAgentStore((state) => state.scopeID)
  const models = useAgentStore((state) => state.models)
  const loading = useAgentStore((state) => state.modelsLoading)
  const current = useAgentStore((state) => state.currentModel)
  const loadModels = useAgentStore((state) => state.loadModels)
  const setModel = useAgentStore((state) => state.setModel)

  const { anchorRef, floatingRef, position } = useAnchoredPosition<
    HTMLButtonElement,
    HTMLDivElement
  >(open, { align: 'start', maxHeight: 320, minSpace: 160 })
  useDismiss(open, [anchorRef, floatingRef], () => setOpen(false))

  // 打开时按当前项目拉一次；输入时按 query 重新拉（防抖 250ms）
  useEffect(() => {
    if (!open || scopeID === '') return
    const timer = setTimeout(() => void loadModels(scopeID, query), query === '' ? 0 : 250)
    return () => clearTimeout(timer)
  }, [open, scopeID, query, loadModels])

  // 进入会话先预取一次，避免点开菜单时空白
  useEffect(() => {
    if (scopeID !== '' && models.length === 0) void loadModels(scopeID)
  }, [scopeID, models.length, loadModels])

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className={styles.modelTrigger}
        disabled={sessionID === '' && !draft}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        title={current ? `${current.providerID} / ${current.modelID}` : t('agentModel')}
      >
        <span className={styles.modelTriggerText}>
          {current ? current.modelID : t('agentModel')}
        </span>
      </button>
      {/* 不能等 position 再渲染：position 要靠挂载后的浮动层量出来，先挡就永远挂不上。
          与 base/Select 同写法——先渲染，位置由钩子在挂载后补；portal 到 body
          避免被消息区的滚动容器裁掉。 */}
      {open
        ? createPortal(
            <div ref={floatingRef} className={styles.modelMenu} style={position ?? undefined}>
              <input
                className={styles.modelSearch}
                placeholder={t('agentModelSearch')}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                autoFocus
              />
              {loading ? <div className={styles.modelHint}>{t('agentModelLoading')}</div> : null}
              {!loading && models.length === 0 ? (
                <div className={styles.modelHint}>{t('agentModelEmpty')}</div>
              ) : null}
              {models.map((model) => {
                const active =
                  current?.providerID === model.providerID && current?.modelID === model.modelID
                return (
                  <button
                    key={`${model.providerID}/${model.modelID}`}
                    type="button"
                    className={`${styles.modelItem} ${active ? styles.modelItemActive : ''}`}
                    onClick={() => {
                      void setModel({ providerID: model.providerID, modelID: model.modelID })
                      setOpen(false)
                    }}
                  >
                    <span className={styles.modelItemName}>{model.name}</span>
                    <span className={styles.modelItemMeta}>
                      {active ? `${t('agentModelCurrent')} · ` : ''}
                      {model.providerID}
                    </span>
                  </button>
                )
              })}
            </div>,
            document.body,
          )
        : null}
    </>
  )
}
