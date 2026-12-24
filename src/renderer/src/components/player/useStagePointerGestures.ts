import { useCallback, useEffect, useRef } from 'react'
import type { MenuKind } from './types'

const IGNORED_SELECTOR =
  'button, input, select, textarea, a, .seek, .menu, .sheet, .miniplayer__header, .miniplayer__actions, .miniplayer__center, .player__error, .player__debug-console'

export function useStagePointerGestures(options: {
  isMini: boolean
  menuRef: React.MutableRefObject<MenuKind | null>
  closeMenu: () => void
  togglePlay: () => void
  toggleFullscreen: () => void
}) {
  const { isMini, menuRef, closeMenu, togglePlay, toggleFullscreen } = options
  const clickTimerRef = useRef<number | null>(null)
  const lastFullscreenToggleRef = useRef(0)

  useEffect(() => {
    return () => {
      if (clickTimerRef.current != null) window.clearTimeout(clickTimerRef.current)
    }
  }, [])

  const isIgnored = (target: HTMLElement | null): boolean => {
    if (!target) return true
    if (target.closest('.player__big-play')) return false
    return Boolean(target.closest(IGNORED_SELECTOR))
  }

  const handlePlayerClick = useCallback(
    (e: React.MouseEvent): void => {
      const target = e.target as HTMLElement | null
      if (isIgnored(target)) return

      const sel = window.getSelection()
      if (sel && sel.toString().trim().length > 0) return

      if (menuRef.current !== null) {
        closeMenu()
        return
      }

      const isBigPlay = Boolean(target?.closest('.player__big-play'))
      if (isBigPlay || isMini || e.detail === 0) {
        togglePlay()
        return
      }

      if (e.detail === 2) {
        if (clickTimerRef.current != null) {
          window.clearTimeout(clickTimerRef.current)
          clickTimerRef.current = null
        }
        if (Date.now() - lastFullscreenToggleRef.current > 300) {
          lastFullscreenToggleRef.current = Date.now()
          toggleFullscreen()
        }
        return
      }

      if (e.detail === 1) {
        if (clickTimerRef.current != null) window.clearTimeout(clickTimerRef.current)
        clickTimerRef.current = window.setTimeout(() => {
          clickTimerRef.current = null
          togglePlay()
        }, 250)
      }
    },
    [isMini, menuRef, closeMenu, togglePlay, toggleFullscreen]
  )

  const handlePlayerDoubleClick = useCallback(
    (e: React.MouseEvent): void => {
      const target = e.target as HTMLElement | null
      if (isIgnored(target) || isMini) return
      const sel = window.getSelection()
      if (sel && sel.toString().trim().length > 0) return
      if (clickTimerRef.current != null) {
        window.clearTimeout(clickTimerRef.current)
        clickTimerRef.current = null
      }
      if (Date.now() - lastFullscreenToggleRef.current > 300) {
        lastFullscreenToggleRef.current = Date.now()
        toggleFullscreen()
      }
    },
    [isMini, toggleFullscreen]
  )

  return { handlePlayerClick, handlePlayerDoubleClick }
}
