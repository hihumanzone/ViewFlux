import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

export interface MiniBounds {
  x: number
  y: number
  width: number
}

const STORAGE_KEY = 'viewflux.miniplayer-bounds'
let memoryMiniBounds: MiniBounds | null = null

try {
  const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null
  if (saved) {
    const parsed = JSON.parse(saved)
    if (
      typeof parsed?.x === 'number' &&
      typeof parsed?.y === 'number' &&
      typeof parsed?.width === 'number' &&
      Number.isFinite(parsed.x) &&
      Number.isFinite(parsed.y) &&
      Number.isFinite(parsed.width)
    ) {
      memoryMiniBounds = parsed
    }
  }
} catch {
  // ignore
}

function clampMiniBounds(bounds: MiniBounds): MiniBounds {
  if (typeof window === 'undefined') return bounds
  const margin = 16
  const minTop = 44
  const maxWidth = Math.max(280, window.innerWidth - margin * 2)
  const width = Math.max(280, Math.min(bounds.width || 380, maxWidth))
  const height = width * (9 / 16)
  const maxLeft = Math.max(margin, window.innerWidth - width - margin)
  const maxTop = Math.max(minTop, window.innerHeight - height - margin)
  return {
    x: Math.min(Math.max(margin, bounds.x), maxLeft),
    y: Math.min(Math.max(minTop, bounds.y), maxTop),
    width
  }
}

function persistMiniBounds(bounds: MiniBounds): void {
  memoryMiniBounds = bounds
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(bounds))
  } catch {
    // ignore
  }
}

export function useMiniPlayerBounds(isMini: boolean, miniElRef: React.RefObject<HTMLDivElement | null>) {
  const [miniBounds, setMiniBounds] = useState<MiniBounds | null>(() =>
    memoryMiniBounds ? clampMiniBounds(memoryMiniBounds) : null
  )
  const miniBoundsRef = useRef<MiniBounds | null>(miniBounds)
  const dragMovedRef = useRef(false)
  const activeCleanupRef = useRef<(() => void) | null>(null)

  useLayoutEffect(() => {
    miniBoundsRef.current = miniBounds
  }, [miniBounds])

  useEffect(() => {
    return () => {
      activeCleanupRef.current?.()
      activeCleanupRef.current = null
    }
  }, [])

  // Re-clamp immediately on entering mini mode and on viewport resize/orientation changes.
  useEffect(() => {
    if (!isMini) return
    const clampPosition = (): void => {
      const current = miniBoundsRef.current
      if (!current) return
      const clamped = clampMiniBounds(current)
      setMiniBounds(clamped)
      persistMiniBounds(clamped)
    }
    clampPosition()
    window.addEventListener('resize', clampPosition)
    window.addEventListener('orientationchange', clampPosition)
    return () => {
      window.removeEventListener('resize', clampPosition)
      window.removeEventListener('orientationchange', clampPosition)
    }
  }, [isMini])

  const handleMiniHeaderPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const el = miniElRef.current
    if (!el) return
    activeCleanupRef.current?.()

    const rect = el.getBoundingClientRect()
    const startX = e.clientX
    const startY = e.clientY
    const startLeft = rect.left
    const startTop = rect.top
    const width = rect.width
    dragMovedRef.current = false
    let rafId = 0
    let latestBounds: MiniBounds | null = null

    const handlePointerMove = (moveEv: PointerEvent): void => {
      const dx = moveEv.clientX - startX
      const dy = moveEv.clientY - startY
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) dragMovedRef.current = true
      latestBounds = clampMiniBounds({ x: startLeft + dx, y: startTop + dy, width })
      if (!rafId) {
        rafId = requestAnimationFrame(() => {
          rafId = 0
          if (latestBounds) setMiniBounds(latestBounds)
        })
      }
    }

    const cleanup = (): void => {
      if (rafId) cancelAnimationFrame(rafId)
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
      window.removeEventListener('pointercancel', handlePointerUp)
      activeCleanupRef.current = null
    }

    const handlePointerUp = (): void => {
      cleanup()
      if (latestBounds) {
        setMiniBounds(latestBounds)
        persistMiniBounds(latestBounds)
      }
      ;(document.activeElement as HTMLElement)?.blur()
    }

    activeCleanupRef.current = cleanup
    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', handlePointerUp)
    window.addEventListener('pointercancel', handlePointerUp)
  }, [miniElRef])

  const handleMiniResizePointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.stopPropagation()
    const el = miniElRef.current
    if (!el) return
    activeCleanupRef.current?.()

    const rect = el.getBoundingClientRect()
    const startX = e.clientX
    const startWidth = rect.width
    const startRight = rect.right
    const startBottom = rect.bottom
    let rafId = 0
    let latestBounds: MiniBounds | null = null

    const handlePointerMove = (moveEv: PointerEvent): void => {
      const dx = moveEv.clientX - startX
      const minW = 280
      const maxW = Math.min(window.innerWidth - 32, 860)
      const targetW = Math.max(minW, Math.min(maxW, startWidth - dx))
      const targetH = targetW * (9 / 16)
      latestBounds = clampMiniBounds({
        x: startRight - targetW,
        y: startBottom - targetH,
        width: targetW
      })
      if (!rafId) {
        rafId = requestAnimationFrame(() => {
          rafId = 0
          if (latestBounds) setMiniBounds(latestBounds)
        })
      }
    }

    const cleanup = (): void => {
      if (rafId) cancelAnimationFrame(rafId)
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
      window.removeEventListener('pointercancel', handlePointerUp)
      activeCleanupRef.current = null
    }

    const handlePointerUp = (): void => {
      cleanup()
      if (latestBounds) {
        setMiniBounds(latestBounds)
        persistMiniBounds(latestBounds)
      }
      ;(document.activeElement as HTMLElement)?.blur()
    }

    activeCleanupRef.current = cleanup
    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', handlePointerUp)
    window.addEventListener('pointercancel', handlePointerUp)
  }, [miniElRef])

  return {
    miniBounds,
    dragMovedRef,
    handleMiniHeaderPointerDown,
    handleMiniResizePointerDown
  }
}
