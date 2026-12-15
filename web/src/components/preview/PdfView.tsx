/**
 * PDF 在应用内渲染。
 *
 * 为什么不用 iframe：桌面浏览器自带 PDF 阅读器，Android WebView 没有（WebView 不带
 * 这个插件），iframe 指向 PDF 只会得到空白或下载。所以 PDF 交给 pdf.js 自己画到 canvas。
 *
 * 按需渲染：先按首页尺寸铺占位块，进入视口才真正 render——几十页的 PDF 一次性画完
 * 会把手机冻住（实测用户会开几十 MB 的报表）。
 */
import { useEffect, useRef, useState } from 'react'

import styles from './PreviewLayer.module.css'

type PdfDocument = {
  numPages: number
  getPage: (page: number) => Promise<{
    getViewport: (options: { scale: number }) => { width: number; height: number }
    render: (options: { canvasContext: CanvasRenderingContext2D; viewport: unknown }) => {
      promise: Promise<void>
    }
  }>
  destroy: () => Promise<void>
}

const PdfPage = ({
  doc,
  pageNumber,
  width,
}: {
  doc: PdfDocument
  pageNumber: number
  width: number
}) => {
  const boxRef = useRef<HTMLDivElement | null>(null)
  const [visible, setVisible] = useState(false)

  // 进入视口（带一屏余量）才开始画，滚动到哪画到哪
  useEffect(() => {
    const element = boxRef.current
    if (!element || visible) return
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setVisible(true)
      },
      { rootMargin: '600px' },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [visible])

  useEffect(() => {
    if (!visible) return
    let cancelled = false
    void (async () => {
      const page = await doc.getPage(pageNumber)
      if (cancelled) return
      const base = page.getViewport({ scale: 1 })
      const ratio = Math.min(window.devicePixelRatio || 1, 2)
      const viewport = page.getViewport({ scale: (width / base.width) * ratio })
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.floor(viewport.width))
      canvas.height = Math.max(1, Math.floor(viewport.height))
      canvas.className = styles.pdfCanvas
      const context = canvas.getContext('2d')
      if (!context) return
      await page.render({ canvasContext: context, viewport }).promise
      if (cancelled) return
      boxRef.current?.replaceChildren(canvas)
    })()
    return () => {
      cancelled = true
    }
  }, [visible, doc, pageNumber, width])

  return <div ref={boxRef} className={styles.pdfPage} data-pdf-page={pageNumber} />
}

export const PdfView = ({ url }: { url: string }) => {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const [doc, setDoc] = useState<PdfDocument | null>(null)
  const [width, setWidth] = useState(0)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    let loaded: PdfDocument | null = null
    void (async () => {
      try {
        const pdfjs = await import('pdfjs-dist')
        // worker 交给打包器当资源发出去；不设的话 pdf.js 会在主线程里同步解析，长文档必卡
        pdfjs.GlobalWorkerOptions.workerSrc = new URL(
          'pdfjs-dist/build/pdf.worker.min.mjs',
          import.meta.url,
        ).href
        loaded = (await pdfjs.getDocument({ url }).promise) as unknown as PdfDocument
        if (cancelled) return
        setDoc(loaded)
      } catch {
        if (!cancelled) setFailed(true)
      }
    })()
    return () => {
      cancelled = true
      void loaded?.destroy()
    }
  }, [url])

  // 画布宽度跟容器走：手机上按屏宽，横屏或平板也不至于只有一小条
  useEffect(() => {
    const element = hostRef.current
    if (!element) return
    const measure = () => setWidth(element.clientWidth || 0)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  if (failed) return <div className={styles.viewerNote}>PDF 加载失败，请下载后查看</div>
  if (!doc) return <div className={styles.viewerNote}>PDF 加载中…</div>

  return (
    <div ref={hostRef} className={styles.pdfHost} data-pdf-view="">
      {Array.from({ length: doc.numPages }, (_, index) => (
        <PdfPage key={index} doc={doc} pageNumber={index + 1} width={width || 360} />
      ))}
    </div>
  )
}
