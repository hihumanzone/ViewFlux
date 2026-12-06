import { useEffect, useId, useRef } from 'react'
import { createPortal } from 'react-dom'
import { hasOpenDismissableLayer } from '../lib/keyboard'
import { usePresence } from '../lib/usePresence'

/** Selector for the controls a Tab key should cycle through inside a dialog. */
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * The one modal shell in the app.
 *
 * Before this existed every dialog re-implemented the same three things and
 * usually got one of them wrong: dismiss on a backdrop click, dismiss on
 * Escape, and give the panel the right dialog semantics. Escape in particular
 * was missing from the bookmark and playlist dialogs, so a user who opened a
 * dialog with the keyboard had no obvious way out of it.
 *
 * Behaviour worth knowing about:
 * - Escape and backdrop clicks both route through `onClose`, so callers only
 *   implement "dismiss" once.
 * - Escape is captured on the window (not just the panel) so it still works
 *   while focus sits on an input inside the panel, and it stops propagation so
 *   a parent handler cannot double-fire.
 * - The panel is focusable and gets the dialog role, its title is wired up via
 *   `aria-labelledby`, and `aria-modal` tells assistive tech that the rest of
 *   the app is inert behind it.
 * - Tab is trapped inside the panel. Without this, tabbing out of a dialog
 *   walked straight into the sidebar behind it, which read as the dialog
 *   having closed.
 * - `initialFocus` lets a caller skip the autofocus step (`'auto'`) when the
 *   dialog already autofocuses a real control, or when focusing the panel
 *   itself is the right announcement for a confirmation.
 * - The shell is portalled to `document.body`, for the same reason `<Menu>` is.
 *   A `position: fixed` element is laid out against its *nearest transformed
 *   ancestor*, not the viewport, and cards lift on hover (`.channel-card:hover
 *   { transform: translateY(-3px) }`). Rendering the backdrop in place meant
 *   that opening "Bookmark channel" from a search result captured the modal in
 *   the card: the scrim and blur were clipped to the card's box and the panel
 *   was offset by the card's origin, then snapped to a real full-screen dialog
 *   the moment the pointer left the card and the hover transform animated out.
 *   That flip-flop read as the dialog flickering between two different menus.
 *   Portalling also lifts the `z-index` and the `backdrop-filter` out of any
 *   ancestor stacking context, and keeps the scrim out of reach of an
 *   `overflow: hidden` page container.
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
  const panelRef = useRef<HTMLDivElement>(null)
  const presence = usePresence(open, 200)

  useEffect(() => {
    if (!open) return
    const previouslyFocused = document.activeElement as HTMLElement | null
    if (initialFocus !== 'auto') {
      panelRef.current?.focus()
    }
    return () => {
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
    if (!open || !onClose) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        // A menu opened from inside this dialog owns the key. Our capture-phase
        // listener runs before the menu's, so without this check one Escape
        // would dismiss the dropdown and the dialog behind it.
        if (hasOpenDismissableLayer()) return
        event.preventDefault()
        event.stopPropagation()
        onClose()
        return
      }
      if (event.key !== 'Tab') return

      // Keep Tab inside the panel. Elements are collected in DOM order, which
      // matches the visual order, so the wrap-around is predictable.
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
    // Capture so Escape wins over the player and menu shortcut handlers, which
    // are also listening on the window.
    window.addEventListener('keydown', onKeyDown, { capture: true })
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true })
  }, [open, onClose])

  if (!presence.mounted) return null

  const shell = (
    <div
      className="modal-backdrop"
      role="presentation"
      data-state={presence.state}
      onClick={(event) => {
        // React portals still bubble events along the React tree, so without this
        // a scrim click would also reach the clickable card that renders this
        // dialog (search-result `ChannelCard` navigates to the channel) and open
        // the page behind the dialog the user just dismissed.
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
