import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

/** Checks whether ViewFlux or the host OS currently requests reduced motion. */
export function isReducedMotionActive(): boolean {
  if (typeof document !== 'undefined') {
    const attr = document.documentElement.dataset.reducedMotion
    if (attr === 'true') return true
    if (attr === 'false') return false
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  }
  return false
}

export interface PresenceState {
  /** True while the element should remain in the DOM (entering, open, or closing). */
  mounted: boolean
  /** True while an exit animation is actively running (`active === false && mounted`). */
  closing: boolean
  /** Semantic attribute value to attach to CSS `[data-state='open' | 'closing']` hooks. */
  state: 'open' | 'closing'
  /** Attach to the animated container's `onAnimationEnd` / `onTransitionEnd` to finish early. */
  onAnimationEnd: (event: React.AnimationEvent<HTMLElement>) => void
  onTransitionEnd: (event: React.TransitionEvent<HTMLElement>) => void
}

/**
 * Keeps a conditionally visible UI surface mounted long enough for its CSS
 * closing animation to complete before unmounting, without getting stuck if
 * reduced motion is enabled or the animation event is suppressed.
 */
export function usePresence(active: boolean, durationMs = 180): PresenceState {
  const [mounted, setMounted] = useState(active)
  const timerRef = useRef<number | null>(null)
  const mountedRef = useRef(mounted)
  useLayoutEffect(() => {
    mountedRef.current = mounted
  }, [mounted])

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const finishExit = useCallback(() => {
    clearTimer()
    setMounted(false)
  }, [clearTimer])

  useEffect(() => {
    clearTimer()
    if (active) {
      setMounted(true)
      return
    }
    if (!mountedRef.current) return
    if (durationMs <= 0 || isReducedMotionActive()) {
      setMounted(false)
      return
    }
    // Safety fallback exceeds CSS animation duration slightly so normal `onAnimationEnd`
    // wins first while headless/hidden tabs still unmount deterministically.
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      setMounted(false)
    }, durationMs + 50)
    return clearTimer
  }, [active, durationMs, clearTimer])

  useEffect(() => clearTimer, [clearTimer])

  const onAnimationEnd = useCallback(
    (event: React.AnimationEvent<HTMLElement>) => {
      if (!active && event.target === event.currentTarget) {
        finishExit()
      }
    },
    [active, finishExit]
  )

  const onTransitionEnd = useCallback(
    (event: React.TransitionEvent<HTMLElement>) => {
      if (!active && event.target === event.currentTarget) {
        finishExit()
      }
    },
    [active, finishExit]
  )

  const isMounted = active || mounted
  return {
    mounted: isMounted,
    closing: !active && isMounted,
    state: active ? 'open' : 'closing',
    onAnimationEnd,
    onTransitionEnd
  }
}

/**
 * Value-retaining sibling of {@link usePresence}. Stores the most recent non-null
 * datum while exiting so dialogs, menus, tooltips, and dynamic panels can keep
 * rendering their title and content smoothly while animating out.
 */
export function usePresenceValue<T>(
  value: T | null | undefined,
  durationMs = 180
): PresenceState & { value: T | null } {
  const presence = usePresence(value != null, durationMs)
  const [retained, setRetained] = useState<T | null>(() => value ?? null)

  useEffect(() => {
    if (value != null) {
      setRetained(value)
    } else if (!presence.mounted) {
      setRetained(null)
    }
  }, [value, presence.mounted])

  return {
    ...presence,
    value: value ?? (presence.mounted ? retained : null)
  }
}
