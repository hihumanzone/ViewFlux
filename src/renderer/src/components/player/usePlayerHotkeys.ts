import { useCallback, useEffect } from 'react'
import { hasOpenDismissableLayer } from '../../lib/keyboard'
import {
  isActivatable,
  isSpaceKey,
  isTypingTarget,
  type Chapter
} from './types'

export interface UsePlayerHotkeysProps {
  containerRef: React.RefObject<HTMLDivElement | null>
  duration: number
  volume: number
  chapters?: Chapter[]
  isLive?: boolean
  menuOpen: boolean
  hasError?: boolean
  fullscreen?: boolean
  isMini?: boolean
  debugConsoleOpen?: boolean
  onToggleDebugConsole?: () => void
  onExpand?: () => void
  onClose?: () => void
  onDismissError?: () => void
  onExitFullscreen?: () => void
  onGoToLive?: () => void
  onTogglePlay: () => void
  onSeekBy: (delta: number) => void
  onSeekTo: (time: number) => void
  onPreviousChapter: () => void
  onNextChapter: () => void
  onChangeVolume: (volume: number) => void
  onToggleMute: () => void
  onToggleFullscreen: () => void
  onToggleCaptions: () => void
  onTogglePip: () => void
  onToggleLoop?: () => void
  onStepSpeed: (direction: -1 | 1) => void
  onCloseMenu: () => void
  onRevealControls: () => void
  onPreviousVideo?: () => void
  onNextVideo?: () => void
}

function isRangeControl(el: Element | null): boolean {
  if (!el) return false
  if (el.tagName === 'INPUT' && (el as HTMLInputElement).type?.toLowerCase() === 'range') {
    return true
  }
  return el.getAttribute('role') === 'slider'
}

export function usePlayerHotkeys({
  containerRef,
  duration,
  volume,
  chapters = [],
  isLive = false,
  menuOpen,
  hasError,
  fullscreen,
  isMini,
  debugConsoleOpen,
  onToggleDebugConsole,
  onExpand,
  onClose,
  onDismissError,
  onExitFullscreen,
  onGoToLive,
  onTogglePlay,
  onSeekBy,
  onSeekTo,
  onPreviousChapter,
  onNextChapter,
  onChangeVolume,
  onToggleMute,
  onToggleFullscreen,
  onToggleCaptions,
  onTogglePip,
  onToggleLoop,
  onStepSpeed,
  onCloseMenu,
  onRevealControls,
  onPreviousVideo,
  onNextVideo
}: UsePlayerHotkeysProps) {
  const onKeyDown = useCallback(
    (event: React.KeyboardEvent | KeyboardEvent) => {
      const noMods = !event.ctrlKey && !event.metaKey && !event.altKey
      const unshifted = noMods && !event.shiftKey
      const active = document.activeElement
      const onRange = isRangeControl(active)

      if (unshifted && /^[0-9]$/.test(event.key) && duration > 0 && !isLive) {
        event.preventDefault()
        onSeekTo((Number(event.key) / 10) * duration)
        onRevealControls()
        return
      }

      let handled = true
      switch (event.key) {
        case ' ':
        case 'Spacebar':
        case 'Space':
        case 'k':
        case 'K':
          if (!unshifted) {
            handled = false
            break
          }
          event.preventDefault()
          onTogglePlay()
          break
        case 'j':
        case 'J':
          if (!unshifted) {
            handled = false
            break
          }
          event.preventDefault()
          onSeekBy(-10)
          break
        case 'l':
        case 'L':
          if (!noMods) {
            handled = false
            break
          }
          if (event.shiftKey && onToggleLoop) {
            event.preventDefault()
            onToggleLoop()
            break
          }
          if (event.shiftKey) {
            handled = false
            break
          }
          event.preventDefault()
          onSeekBy(10)
          break
        case 'ArrowLeft':
          if (event.altKey || (onRange && noMods)) {
            handled = false
            break
          }
          if ((event.ctrlKey || event.metaKey) && !event.shiftKey && chapters.length > 0) {
            event.preventDefault()
            onPreviousChapter()
          } else if (unshifted) {
            event.preventDefault()
            onSeekBy(-5)
          } else {
            handled = false
          }
          break
        case 'ArrowRight':
          if (event.altKey || (onRange && noMods)) {
            handled = false
            break
          }
          if ((event.ctrlKey || event.metaKey) && !event.shiftKey && chapters.length > 0) {
            event.preventDefault()
            onNextChapter()
          } else if (unshifted) {
            event.preventDefault()
            onSeekBy(5)
          } else {
            handled = false
          }
          break
        case '[':
          if (!noMods) {
            handled = false
            break
          }
          event.preventDefault()
          onPreviousChapter()
          break
        case ']':
          if (!noMods) {
            handled = false
            break
          }
          event.preventDefault()
          onNextChapter()
          break
        case 'ArrowUp':
          if (!unshifted || onRange) {
            handled = false
            break
          }
          event.preventDefault()
          onChangeVolume(volume + 0.05)
          break
        case 'ArrowDown':
          if (!unshifted || onRange) {
            handled = false
            break
          }
          event.preventDefault()
          onChangeVolume(volume - 0.05)
          break
        case 'm':
        case 'M':
          if (!unshifted) {
            handled = false
            break
          }
          event.preventDefault()
          onToggleMute()
          break
        case 'f':
        case 'F':
          if (!unshifted) {
            handled = false
            break
          }
          event.preventDefault()
          if (isMini) {
            onExpand?.()
          } else {
            onToggleFullscreen()
          }
          break
        case 'c':
        case 'C': {
          const isCtrlOrMeta = event.ctrlKey || event.metaKey
          const selection = window.getSelection()
          const selectedText = selection ? selection.toString() : ''
          const hasSelection = selectedText.trim().length > 0

          if (isCtrlOrMeta && !event.altKey && !event.shiftKey) {
            if (hasSelection) {
              // Let browser/Electron handle native copy cleanly.
              return
            }
            event.preventDefault()
            onToggleCaptions()
            break
          }
          if (!unshifted) {
            handled = false
            break
          }
          event.preventDefault()
          onToggleCaptions()
          break
        }
        case 'd':
        case 'D':
          if (unshifted && onToggleDebugConsole) {
            event.preventDefault()
            onToggleDebugConsole()
          } else {
            handled = false
          }
          break
        case 'r':
        case 'R':
          if (unshifted && onToggleLoop) {
            event.preventDefault()
            onToggleLoop()
          } else {
            handled = false
          }
          break
        case 'N':
          if (event.shiftKey && noMods && onNextVideo) {
            event.preventDefault()
            onNextVideo()
          } else {
            handled = false
          }
          break
        case 'P':
          if (event.shiftKey && noMods && onPreviousVideo) {
            event.preventDefault()
            onPreviousVideo()
          } else {
            handled = false
          }
          break
        case 'i':
        case 'I':
          if (!unshifted) {
            handled = false
            break
          }
          event.preventDefault()
          onTogglePip()
          break
        case '<':
        case ',':
          if (event.ctrlKey || event.metaKey || event.altKey) {
            handled = false
            break
          }
          event.preventDefault()
          onStepSpeed(-1)
          break
        case '>':
        case '.':
          if (event.ctrlKey || event.metaKey || event.altKey) {
            handled = false
            break
          }
          event.preventDefault()
          onStepSpeed(1)
          break
        case 'Home':
          if (!unshifted || onRange) {
            handled = false
            break
          }
          event.preventDefault()
          onSeekTo(0)
          break
        case 'End':
          if (!unshifted || onRange) {
            handled = false
            break
          }
          if (isLive && onGoToLive) {
            event.preventDefault()
            onGoToLive()
          } else if (duration > 0) {
            event.preventDefault()
            onSeekTo(Math.max(0, duration - 0.1))
          } else {
            handled = false
          }
          break
        case 'Escape':
          if (debugConsoleOpen && onToggleDebugConsole) {
            event.preventDefault()
            onToggleDebugConsole()
          } else if (menuOpen) {
            event.preventDefault()
            onCloseMenu()
          } else if (hasError) {
            event.preventDefault()
            if (fullscreen) {
              if (onExitFullscreen) onExitFullscreen()
              else onToggleFullscreen()
            } else if (onDismissError) {
              onDismissError()
            }
          } else if (isMini) {
            event.preventDefault()
            onClose?.()
          } else {
            handled = false
          }
          break
        default:
          handled = false
          break
      }
      if (handled) onRevealControls()
    },
    [
      duration,
      volume,
      chapters.length,
      isLive,
      menuOpen,
      hasError,
      fullscreen,
      isMini,
      debugConsoleOpen,
      onToggleDebugConsole,
      onExpand,
      onClose,
      onDismissError,
      onExitFullscreen,
      onGoToLive,
      onTogglePlay,
      onSeekBy,
      onSeekTo,
      onPreviousChapter,
      onNextChapter,
      onChangeVolume,
      onToggleMute,
      onToggleFullscreen,
      onToggleCaptions,
      onTogglePip,
      onToggleLoop,
      onStepSpeed,
      onCloseMenu,
      onRevealControls,
      onPreviousVideo,
      onNextVideo
    ]
  )

  useEffect(() => {
    const handleWindowKeyDown = (event: KeyboardEvent): void => {
      if (document.querySelector('.modal-backdrop')) return
      if (hasOpenDismissableLayer() && event.key !== 'Escape') return
      if (event.key === 'Escape' && hasOpenDismissableLayer()) return

      const active = document.activeElement
      if (active && isTypingTarget(active)) return

      // While minimized to the floating corner player, do not hijack scrolling
      // or browsing shortcuts unless focus is inside the miniplayer itself.
      if (isMini && (!active || !containerRef.current?.contains(active))) {
        if (event.key !== 'Escape') return
      }

      // Let focused buttons, links, and summaries handle Space natively.
      if (isSpaceKey(event) && active !== null && isActivatable(active)) {
        return
      }
      onKeyDown(event)
    }

    window.addEventListener('keydown', handleWindowKeyDown)
    return () => window.removeEventListener('keydown', handleWindowKeyDown)
  }, [onKeyDown, containerRef, isMini])
}
