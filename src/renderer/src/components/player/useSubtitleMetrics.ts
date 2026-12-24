import { useEffect, useState } from 'react'

export function useSubtitleMetrics(
  containerRef: React.RefObject<HTMLDivElement | null>,
  overlayEl: HTMLDivElement | null
) {
  const [metrics, setMetrics] = useState({ controls: 108, stage: 0 })

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const update = (): void => {
      const containerRect = container.getBoundingClientRect()
      const stageH = Math.round(containerRect.height)

      let controlsH = 108
      if (overlayEl) {
        const overlayRect = overlayEl.getBoundingClientRect()
        const seekEl = overlayEl.querySelector('.seek')
        const seekRect = seekEl?.getBoundingClientRect()
        if (seekRect && containerRect.bottom >= seekRect.top) {
          controlsH = Math.max(overlayRect.height, Math.round(containerRect.bottom - seekRect.top))
        } else if (overlayRect.height > 0) {
          controlsH = Math.round(overlayRect.height)
        }
      }

      const nextControls = Math.max(96, Math.round(controlsH))
      setMetrics((prev) =>
        prev.controls === nextControls && prev.stage === stageH
          ? prev
          : { controls: nextControls, stage: stageH }
      )
    }

    update()
    const observer = new ResizeObserver(update)
    observer.observe(container)
    if (overlayEl) observer.observe(overlayEl)
    window.addEventListener('resize', update)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [containerRef, overlayEl])

  return metrics
}
