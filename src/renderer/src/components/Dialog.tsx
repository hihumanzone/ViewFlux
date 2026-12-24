import { useEffect, useId, useRef } from 'react'
import { createPortal } from 'react-dom'
import {
  isTopDismissableLayer,
  popDismissableLayer,
  pushDismissableLayer
} from '../lib/keyboard'
import { usePresence } from '../lib/usePresence'

/** Selector for controls a Tab key should cycle through inside a dialog. */
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

let openDialogCount = 0
let savedAppInert = false
let savedMainOverflow = ''

function lockAppBackground(): void {
  if (typeof document === 'undefined') return
  openDialogCount += 1
  if (openDialogCount !== 1) return
  const app = document.querySelector<HTMLElement>('.app')
  if (app) {
    savedAppInert = app.inert
    app.inert = true
  }
  const main = document.getElementById('main-content')
  if (main) {
    savedMainOverflow = main.style.overflow
    main.style.overflow = 'hidden'
  }
}

function unlockAppBackground(): void {
  if (typeof document === 'undefined') return
  openDialogCount = Math.max(0, openDialogCount - 1)
  if (openDialogCount !== 0) return
  const app = document.querySelector<HTMLElement>('.app')
  if (app) {
    app.inert = savedAppInert
  }
  const main = document.getElementById('main-content')
  if (main) {
    main.style.overflow = savedMainOverflow
  }
}

/**
 * Shared modal shell portalled to `document.body`.
 * Participates in the LIFO dismissable layer stack so nested dialogs and menus
 * unwind strictly inside-out on Escape, traps Tab focus, and marks `.app` inert
 * while locking `#main-content` scrolling.
 */
export function Dialog({
  title,
  open = true,
  onClose,
  children,
  className,
  initialFocus
}: {
  title: string
  open?: boolean
  onClose: () => void
  children: React.ReactNode
  className?: string
  initialFocus?: 'panel' | 'auto'
}): React.JSX.Element | null {
  const titleId = useId()
  const layerId = `dialog:${titleId}`
  const panelRef = useRef<HTMLDivElement>(null)
  const presence = usePresence(open, 200)

  useEffect(() => {
    if (!open) return
    lockAppBackground()
    const previouslyFocused = document.activeElement as HTMLElement | null
    if (initialFocus !== 'auto') {
      panelRef.current?.focus()
    }
    return () => {
      unlockAppBackground()
      if (previouslyFocused && document.contains(previouslyFocused)) {
        const panel = panelRef.current
        const active = document.activeElement
        if (!active || active === document.body || panel?.contains(active)) {
          previouslyFocused.focus()
        }
      }
    }
  }, [open, initialFocus])

  useEffect(() => {
    if (!open) return
    pushDismissableLayer(layerId)
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!isTopDismissableLayer(layerId)) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose()
        return
      }
      if (event.key !== 'Tab') return

      const panel = panelRef.current
      if (!panel) return
      const focusable = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (el) => el.offsetParent !== null || el === document.activeElement
      )
      if (focusable.length === 0) {
        event.preventDefault()
        return
      }
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      const active = document.activeElement as HTMLElement | null
      if (!active || !panel.contains(active)) {
        event.preventDefault()
        first.focus()
        return
      }
      if (!event.shiftKey && active === last) {
        event.preventDefault()
        first.focus()
      } else if (event.shiftKey && active === first) {
        event.preventDefault()
        last.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown, { capture: true })
    return () => {
      window.removeEventListener('keydown', onKeyDown, { capture: true })
      popDismissableLayer(layerId)
    }
  }, [open, onClose, layerId])

  if (!presence.mounted) return null

  const shell = (
    <div
      className="modal-backdrop"
      role="presentation"
      data-state={presence.state}
      onClick={(event) => {
        event.stopPropagation()
        if (open) onClose()
      }}
    >
      <div
        ref={panelRef}
        className={className ? `modal ${className}` : 'modal'}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-state={presence.state}
        tabIndex={-1}
        onAnimationEnd={presence.onAnimationEnd}
        onClick={(event) => event.stopPropagation()}
      >
        <h2 className="modal__title" id={titleId}>
          {title}
        </h2>
        {children}
      </div>
    </div>
  )

  if (typeof document === 'undefined' || !document.body) return shell
  return createPortal(shell, document.body)
}
