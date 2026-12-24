import { useCallback, useEffect, useRef, useState } from 'react'
import { readStoredWithLegacy, writeStored } from '../../lib/storage'

export function useQueuePanelResize(
  watchContainerRef: React.RefObject<HTMLDivElement | null>,
  queueAsideRef: React.RefObject<HTMLElement | null>
) {
  const [queueCollapsed, setQueueCollapsed] = useState(
    () => readStoredWithLegacy('viewflux.queue', 'libretube.queue') === 'collapsed'
  )
  const [queueWidth, setQueueWidth] = useState<number>(() => {
    const stored = readStoredWithLegacy('viewflux.queue-w', 'libretube.queue-w')
    const val = stored ? parseInt(stored, 10) : 380
    return Number.isFinite(val) ? Math.max(220, Math.min(560, val)) : 380
  })

  const activeQueueDragRef = useRef<{
    collapsed: boolean
    width: number
    resizingActive: boolean
  } | null>(null)
  const cleanupDragRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    return () => {
      cleanupDragRef.current?.()
      cleanupDragRef.current = null
    }
  }, [])

  const toggleQueue = useCallback((): void => {
    setQueueCollapsed((prev) => {
      const next = !prev
      writeStored('viewflux.queue', next ? 'collapsed' : 'expanded')
      return next
    })
  }, [])

  const handleQueueResizePointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()

    const aside = queueAsideRef.current
    const watchEl = watchContainerRef.current
    if (!aside || !watchEl) return
    cleanupDragRef.current?.()

    const resizerEl = e.currentTarget
    try {
      resizerEl.setPointerCapture?.(e.pointerId)
    } catch {
      // ignore
    }

    const asideRect = aside.getBoundingClientRect()
    const asideRight = asideRect.right

    let isCollapsed = queueCollapsed
    let currentWidth = queueWidth
    let renderedWidth = isCollapsed ? 0 : asideRect.width || queueWidth
    let chasingReopen = false
    let rafId = 0
    let lastFrameTime = 0

    activeQueueDragRef.current = {
      collapsed: isCollapsed,
      width: renderedWidth,
      resizingActive: !isCollapsed
    }

    document.documentElement.dataset.resizing = 'true'
    watchEl.classList.add('watch--resizing')
    watchEl.classList.add('watch--resizing-active')

    const minW = 220
    const collapseThreshold = 200

    const stopLoop = (): void => {
      if (rafId) {
        cancelAnimationFrame(rafId)
        rafId = 0
      }
      chasingReopen = false
    }

    const applyExpandedWidth = (width: number): void => {
      const container = watchContainerRef.current
      const asideEl = queueAsideRef.current
      const rounded = Math.round(width * 10) / 10
      activeQueueDragRef.current = { collapsed: false, width: rounded, resizingActive: true }
      if (!container) return
      container.style.setProperty('--queue-w', `${rounded}px`)
      container.classList.add('watch--resizing-active')
      container.classList.remove('watch--queue-collapsed')
      container.classList.add('watch--has-queue')
      asideEl?.classList.remove('watch__side--collapsed')
    }

    const applyCollapsed = (): void => {
      const container = watchContainerRef.current
      const asideEl = queueAsideRef.current
      activeQueueDragRef.current = { collapsed: true, width: currentWidth, resizingActive: false }
      if (!container) return
      container.classList.remove('watch--resizing-active')
      container.classList.add('watch--queue-collapsed')
      container.classList.remove('watch--has-queue')
      asideEl?.classList.add('watch__side--collapsed')
    }

    const stepLoop = (now: number): void => {
      rafId = 0
      if (isCollapsed) return
      if (chasingReopen) {
        const dt = Math.min(48, Math.max(4, now - (lastFrameTime || now - 16)))
        lastFrameTime = now
        const alpha = 1 - Math.exp(-dt / 42)
        renderedWidth += (currentWidth - renderedWidth) * alpha
        if (Math.abs(currentWidth - renderedWidth) <= 0.75) {
          renderedWidth = currentWidth
          chasingReopen = false
        }
        applyExpandedWidth(renderedWidth)
        if (chasingReopen) rafId = requestAnimationFrame(stepLoop)
      } else {
        renderedWidth = currentWidth
        applyExpandedWidth(currentWidth)
      }
    }

    const scheduleFrame = (): void => {
      if (!rafId) rafId = requestAnimationFrame(stepLoop)
    }

    const handlePointerMove = (moveEv: PointerEvent): void => {
      const rawWidth = asideRight - moveEv.clientX
      const maxW = Math.min(560, Math.max(minW, window.innerWidth - 380))
      if (rawWidth < collapseThreshold) {
        if (!isCollapsed) {
          isCollapsed = true
          stopLoop()
          applyCollapsed()
        }
      } else {
        const targetW = Math.max(minW, Math.min(maxW, rawWidth))
        currentWidth = targetW
        if (isCollapsed) {
          const liveW = queueAsideRef.current?.getBoundingClientRect().width ?? 0
          renderedWidth = Number.isFinite(liveW) && liveW > 0 ? liveW : 0
          isCollapsed = false
          chasingReopen = true
          lastFrameTime = performance.now()
          applyExpandedWidth(renderedWidth)
          scheduleFrame()
        } else {
          scheduleFrame()
        }
      }
    }

    const cleanup = (upEv?: PointerEvent): void => {
      stopLoop()
      activeQueueDragRef.current = null
      if (upEv) {
        try {
          if (resizerEl.hasPointerCapture?.(upEv.pointerId)) {
            resizerEl.releasePointerCapture?.(upEv.pointerId)
          }
        } catch {
          // ignore
        }
      }
      delete document.documentElement.dataset.resizing
      watchContainerRef.current?.classList.remove('watch--resizing')
      watchContainerRef.current?.classList.remove('watch--resizing-active')
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
      window.removeEventListener('pointercancel', handlePointerUp)
      cleanupDragRef.current = null
    }

    const handlePointerUp = (upEv: PointerEvent): void => {
      cleanup(upEv)
      setQueueCollapsed(isCollapsed)
      writeStored('viewflux.queue', isCollapsed ? 'collapsed' : 'expanded')
      if (!isCollapsed) {
        setQueueWidth(currentWidth)
        writeStored('viewflux.queue-w', String(currentWidth))
        watchContainerRef.current?.style.setProperty('--queue-w', `${currentWidth}px`)
      }
    }

    cleanupDragRef.current = cleanup
    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', handlePointerUp)
    window.addEventListener('pointercancel', handlePointerUp)
  }, [queueAsideRef, queueCollapsed, queueWidth, watchContainerRef])

  return {
    queueCollapsed,
    queueWidth,
    activeQueueDragRef,
    toggleQueue,
    handleQueueResizePointerDown
  }
}
