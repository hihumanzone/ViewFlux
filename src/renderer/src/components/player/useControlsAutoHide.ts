import { useCallback, useEffect, useRef, useState } from 'react'
import type { MenuKind } from './types'

const CONTROLS_AUTOHIDE_DELAY = 2600

export function useControlsAutoHide(options: {
  playing: boolean
  menu: MenuKind | null
  scrubbingRef: React.MutableRefObject<boolean>
}) {
  const { playing, menu, scrubbingRef } = options
  const [controlsVisible, setControlsVisible] = useState(true)
  const [cursorHidden, setCursorHidden] = useState(false)
  const hideTimerRef = useRef<number | null>(null)
  const lastPointerPosRef = useRef({ x: -1, y: -1 })

  const clearTimer = useCallback(() => {
    if (hideTimerRef.current != null) {
      window.clearTimeout(hideTimerRef.current)
      hideTimerRef.current = null
    }
  }, [])

  const revealControls = useCallback(
    (revealCursor = true): void => {
      setControlsVisible(true)
      if (revealCursor) setCursorHidden(false)
      clearTimer()
      if (playing && menu === null && !scrubbingRef.current) {
        hideTimerRef.current = window.setTimeout(() => {
          setControlsVisible(false)
          setCursorHidden(true)
          hideTimerRef.current = null
        }, CONTROLS_AUTOHIDE_DELAY)
      }
    },
    [playing, menu, scrubbingRef, clearTimer]
  )

  const onScrubStart = useCallback(() => {
    scrubbingRef.current = true
    clearTimer()
    setControlsVisible(true)
    setCursorHidden(false)
  }, [scrubbingRef, clearTimer])

  const onScrubEnd = useCallback(() => {
    scrubbingRef.current = false
    revealControls(true)
  }, [revealControls])

  useEffect(() => {
    clearTimer()
    if (!playing || menu !== null || scrubbingRef.current) {
      setControlsVisible(true)
      setCursorHidden(false)
      return
    }
    hideTimerRef.current = window.setTimeout(() => {
      setControlsVisible(false)
      setCursorHidden(true)
      hideTimerRef.current = null
    }, CONTROLS_AUTOHIDE_DELAY)
    return clearTimer
  }, [playing, menu, scrubbingRef, clearTimer])

  const handlePointerMove = useCallback(
    (e: React.PointerEvent): void => {
      if (e.clientX === lastPointerPosRef.current.x && e.clientY === lastPointerPosRef.current.y) {
        return
      }
      lastPointerPosRef.current = { x: e.clientX, y: e.clientY }
      revealControls(true)
    },
    [revealControls]
  )

  const handlePointerEnter = useCallback(
    (e: React.PointerEvent): void => {
      lastPointerPosRef.current = { x: e.clientX, y: e.clientY }
      revealControls(true)
    },
    [revealControls]
  )

  const handlePointerDown = useCallback(() => revealControls(true), [revealControls])

  const handlePointerLeave = useCallback((): void => {
    lastPointerPosRef.current = { x: -1, y: -1 }
    setCursorHidden(false)
    if (playing && menu === null && !scrubbingRef.current) {
      setControlsVisible(false)
    }
  }, [playing, menu, scrubbingRef])

  return {
    controlsVisible,
    cursorHidden,
    clearTimer,
    revealControls,
    onScrubStart,
    onScrubEnd,
    handlePointerMove,
    handlePointerEnter,
    handlePointerDown,
    handlePointerLeave
  }
}
