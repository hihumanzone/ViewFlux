import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './Icons'
import { usePresenceValue } from '../lib/usePresence'

interface TooltipPosition {
  top: number
  left: number
  text: string
  copied: boolean
}

export function SelectionCopyTooltip(): React.JSX.Element | null {
  const [pos, setPos] = useState<TooltipPosition | null>(null)
  const timerRef = useRef<number | null>(null)
  const upTimerRef = useRef<number | null>(null)
  const isMouseDownRef = useRef(false)

  useEffect(() => {
    const handlePointerDown = (e: MouseEvent): void => {
      if (e.button === 0) {
        isMouseDownRef.current = true

        const selection = window.getSelection()
        if (selection && !selection.isCollapsed && selection.rangeCount > 0) {
          const target = e.target as HTMLElement | null
          // Do not clear if clicking the copy pill itself
          if (target?.closest('.selection-copy-pill')) {
            return
          }

          try {
            const range = selection.getRangeAt(0)
            const rects = Array.from(range.getClientRects())
            const clickedInside = rects.some(
              (r) =>
                e.clientX >= r.left &&
                e.clientX <= r.right &&
                e.clientY >= r.top &&
                e.clientY <= r.bottom
            )

            if (!clickedInside) {
              selection.removeAllRanges()
              setPos(null)
            }
          } catch {
            selection.removeAllRanges()
            setPos(null)
          }
        }
      }
    }

    const checkSelection = (): void => {
      const selection = window.getSelection()
      if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
        setPos(null)
        return
      }

      const text = selection.toString().trim()
      if (!text) {
        setPos(null)
        return
      }

      // Do not show copy pill when typing/selecting inside standard text inputs
      const anchorNode = selection.anchorNode
      const targetEl = anchorNode instanceof Element ? anchorNode : anchorNode?.parentElement
      if (targetEl?.closest('input, textarea, select, [contenteditable="true"]')) {
        setPos(null)
        return
      }

      try {
        const range = selection.getRangeAt(0)
        const rect = range.getBoundingClientRect()
        if (rect.width === 0 && rect.height === 0) {
          setPos(null)
          return
        }

        const top = rect.top >= 48 ? rect.top - 38 : rect.bottom + 8
        const left = Math.max(12, Math.min(window.innerWidth - 110, rect.left + rect.width / 2 - 45))

        setPos((prev) => ({
          top,
          left,
          text,
          copied: prev?.text === text ? prev.copied : false
        }))
      } catch {
        setPos(null)
      }
    }

    const handlePointerUp = (e: MouseEvent): void => {
      if (e.button === 0) {
        isMouseDownRef.current = false
        if (upTimerRef.current) window.clearTimeout(upTimerRef.current)
        upTimerRef.current = window.setTimeout(() => checkSelection(), 10)
      }
    }

    const handleSelectionChange = (): void => {
      // Don't reposition continuously while user is still actively dragging
      if (isMouseDownRef.current) return
      checkSelection()
    }

    const handleDismiss = (): void => {
      setPos(null)
    }

    const handleKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setPos(null)
    }

    document.addEventListener('pointerdown', handlePointerDown, { capture: true })
    document.addEventListener('pointerup', handlePointerUp)
    document.addEventListener('selectionchange', handleSelectionChange)
    window.addEventListener('scroll', handleDismiss, true)
    window.addEventListener('resize', handleDismiss)
    window.addEventListener('keydown', handleKeyDown)

    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, { capture: true })
      document.removeEventListener('pointerup', handlePointerUp)
      document.removeEventListener('selectionchange', handleSelectionChange)
      window.removeEventListener('scroll', handleDismiss, true)
      window.removeEventListener('resize', handleDismiss)
      window.removeEventListener('keydown', handleKeyDown)
      if (timerRef.current) window.clearTimeout(timerRef.current)
      if (upTimerRef.current) window.clearTimeout(upTimerRef.current)
    }
  }, [])

  const presence = usePresenceValue(pos, 150)
  const displayPos = presence.value
  if (!presence.mounted || !displayPos || typeof document === 'undefined') return null

  const handleCopyClick = (e: React.MouseEvent): void => {
    e.preventDefault()
    e.stopPropagation()
    void navigator.clipboard
      .writeText(displayPos.text)
      .then(() => {
        setPos((prev) => (prev ? { ...prev, copied: true } : null))
        if (timerRef.current) window.clearTimeout(timerRef.current)
        timerRef.current = window.setTimeout(() => {
          setPos((curr) => (curr ? { ...curr, copied: false } : null))
        }, 2000)
      })
      .catch(() => undefined)
  }

  return createPortal(
    <button
      type="button"
      className={`selection-copy-pill${displayPos.copied ? ' selection-copy-pill--copied' : ''}`}
      data-state={presence.state}
      style={{
        top: `${displayPos.top}px`,
        left: `${displayPos.left}px`
      }}
      onAnimationEnd={presence.onAnimationEnd}
      onMouseDown={(e) => {
        // Prevent clearing text selection when clicking the pill
        e.preventDefault()
        e.stopPropagation()
      }}
      onClick={handleCopyClick}
      title="Copy selected text"
      aria-label="Copy selected text"
    >
      <Icon name={displayPos.copied ? 'check' : 'copy'} size={14} />
      <span>{displayPos.copied ? 'Copied!' : 'Copy'}</span>
    </button>,
    document.body
  )
}
