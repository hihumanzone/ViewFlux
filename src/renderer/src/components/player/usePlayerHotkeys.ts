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
  menuOpen: boolean
  hasError?: boolean
  fullscreen?: boolean
  isMini?: boolean
  debugConsoleOpen?: boolean
  onToggleDebugConsole?: () => void
  onExpand?: () => void
  onClose?: () => void
  onDismissError?: () => void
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

export function usePlayerHotkeys({
  containerRef,
  duration,
  volume,
  chapters = [],
  menuOpen,
  hasError,
  fullscreen,
  isMini,
  debugConsoleOpen,
  onToggleDebugConsole,
  onExpand,
  onClose,
  onDismissError,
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

      if (noMods && /^[0-9]$/.test(event.key) && duration > 0) {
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
          if (!noMods) {
            handled = false
            break
          }
          event.preventDefault()
          onTogglePlay()
          break
        case 'j':
        case 'J':
          if (!noMods) {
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
          event.preventDefault()
          onSeekBy(10)
          break
        case 'ArrowLeft':
          if (event.altKey) {
            handled = false
            break
          }
          event.preventDefault()
          if ((event.ctrlKey || event.metaKey) && chapters.length > 0) {
            onPreviousChapter()
          } else if (noMods) {
            onSeekBy(-5)
          } else {
            handled = false
          }
          break
        case 'ArrowRight':
          if (event.altKey) {
            handled = false
            break
          }
          event.preventDefault()
          if ((event.ctrlKey || event.metaKey) && chapters.length > 0) {
            onNextChapter()
          } else if (noMods) {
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
          if (!noMods) {
            handled = false
            break
          }
          event.preventDefault()
          onChangeVolume(volume + 0.05)
          break
        case 'ArrowDown':
          if (!noMods) {
            handled = false
            break
          }
          event.preventDefault()
          onChangeVolume(volume - 0.05)
          break
        case 'm':
        case 'M':
          if (!noMods) {
            handled = false
            break
          }
          event.preventDefault()
          onToggleMute()
          break
        case 'f':
        case 'F':
          if (!noMods) {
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

          if (isCtrlOrMeta && !event.altKey) {
            if (hasSelection) {
              void navigator.clipboard.writeText(selectedText).catch(() => undefined)
              return
            }
            event.preventDefault()
            onToggleCaptions()
            break
          }
          if (!noMods) {
            handled = false
            break
          }
          event.preventDefault()
          onToggleCaptions()
          break
        }
        case 'd':
        case 'D':
          if (noMods && onToggleDebugConsole) {
            event.preventDefault()
            onToggleDebugConsole()
          } else {
            handled = false
          }
          break
        case 'r':
        case 'R':
          if (noMods && onToggleLoop) {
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
          if (!noMods) {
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
          if (!noMods) {
            handled = false
            break
          }
          event.preventDefault()
          onSeekTo(0)
          break
        case 'End':
          if (noMods && duration > 0) {
            event.preventDefault()
            onSeekTo(duration - 0.1)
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
              onToggleFullscreen()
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
      menuOpen,
      hasError,
      fullscreen,
      isMini,
      debugConsoleOpen,
      onToggleDebugConsole,
      onExpand,
      onClose,
      onDismissError,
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

      const active = document.activeElement
      if (active && isTypingTarget(active)) return

      // Only suppress Space default activation on non-player controls inside the player
      // container; leave Page links/buttons untouched outside Watch view.
      if (isSpaceKey(event) && active !== null && isActivatable(active)) {
        if (containerRef.current?.contains(active)) {
          event.preventDefault()
        } else {
          return
        }
      }
      onKeyDown(event)
    }

    window.addEventListener('keydown', handleWindowKeyDown)
    return () => window.removeEventListener('keydown', handleWindowKeyDown)
  }, [onKeyDown, containerRef])
}
