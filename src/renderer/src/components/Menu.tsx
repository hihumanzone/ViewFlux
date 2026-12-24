import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Icon, type IconName } from './Icons'
import { Spinner } from './EmptyState'
import { isTopDismissableLayer, popDismissableLayer, pushDismissableLayer } from '../lib/keyboard'
import { usePresence } from '../lib/usePresence'

/** Distance between the anchor and the panel, and the minimum gap to the window edges. */
const GAP = 8
const MARGIN = 8
const MAX_PANEL_HEIGHT = 420

interface Placement {
  top?: number
  bottom?: number
  left: number
  maxHeight: number
}

interface MenuProps {
  /** Element the panel is positioned against. */
  anchor: HTMLElement | null
  open: boolean
  onClose: () => void
  align?: 'start' | 'end' | 'center'
  title?: string
  className?: string
  /** Space left between the anchor and the panel (raise it to clear nearby chrome). */
  gap?: number
  /**
   * Pin the panel to one side of the anchor instead of auto-flipping. Player
   * menus use `above` so they always open over the video, clear of the seek
   * bar — auto-flip near the boundary is what made them visibly jump.
   */
  prefer?: 'above' | 'below'
  /**
   * Marks the panel as a set of mutually exclusive choices (quality, audio
   * language, sort). Its items are then exposed as `menuitemradio` with
   * `aria-checked`, instead of plain actions.
   */
  checkable?: boolean
  header?: React.ReactNode
  children: React.ReactNode
}

/**
 * Lets a panel declare "my items are radio choices" once, instead of every
 * `MenuItem` in a quality or audio menu having to repeat it.
 */
const CheckableContext = createContext(false)

/**
 * Returns a stable bounding rect for the anchor element, neutralizing any CSS scale
 * transforms that may be active during :hover or :active interactions.
 * This guarantees consistent positioning whether the menu mounts mid-click or
 * re-positions while hovering or unfocused.
 */
function getAnchorRect(anchor: HTMLElement): {
  top: number
  bottom: number
  left: number
  right: number
  width: number
  height: number
} {
  const rect = anchor.getBoundingClientRect()
  const offsetWidth = anchor.offsetWidth
  const offsetHeight = anchor.offsetHeight

  // If offset dimensions are unavailable or element is not scaled, return rect directly.
  if (
    !offsetWidth ||
    !offsetHeight ||
    (Math.abs(rect.width - offsetWidth) < 0.5 && Math.abs(rect.height - offsetHeight) < 0.5)
  ) {
    return rect
  }

  // Calculate the center of the element, which remains invariant under center-scaled CSS transforms
  // (e.g. scale(0.92) or scale(1.06) on button hover/active states).
  const cx = rect.left + rect.width / 2
  const cy = rect.top + rect.height / 2

  const left = cx - offsetWidth / 2
  const top = cy - offsetHeight / 2

  return {
    left,
    top,
    right: left + offsetWidth,
    bottom: top + offsetHeight,
    width: offsetWidth,
    height: offsetHeight
  }
}

/**
 * Floating panel used for every option list in the app (player settings, quality,
 * audio, captions, channel sort, card overflow menus and settings dropdowns).
 *
 * It is rendered into `document.body` so it can never be clipped by the player or a
 * scrolling grid, it flips above the anchor when there is no room below, it is
 * clamped to the window, it closes on outside click or Escape, and it follows the
 * anchor while scrolling or resizing.
 */
export function Menu({
  anchor,
  open,
  onClose,
  align = 'start',
  title,
  className,
  gap = GAP,
  prefer,
  checkable = false,
  header,
  children
}: MenuProps): React.JSX.Element | null {
  const layerId = `menu:${useId()}`
  const panelRef = useRef<HTMLDivElement>(null)
  const lastAnchorRef = useRef<HTMLElement | null>(null)
  const lastPortalTargetRef = useRef<HTMLElement | null>(null)
  const [placement, setPlacement] = useState<Placement | null>(null)
  const presence = usePresence(open, 170)

  useLayoutEffect(() => {
    if (open && anchor) lastAnchorRef.current = anchor
  }, [open, anchor])
  const effectiveAnchor = open ? anchor : (lastAnchorRef.current ?? anchor)

  const place = useCallback((): void => {
    const panel = panelRef.current
    if (!panel || !effectiveAnchor) return

    const rect = getAnchorRect(effectiveAnchor)
    const width = panel.offsetWidth
    const spaceBelow = window.innerHeight - rect.bottom - gap - MARGIN
    const spaceAbove = rect.top - gap - MARGIN

    let flip: boolean
    if (prefer === 'above') {
      // Stay above unless there is genuinely no room (then take below).
      flip = spaceAbove >= 140 || spaceAbove >= spaceBelow
    } else if (prefer === 'below') {
      flip = spaceBelow < 140 && spaceAbove > spaceBelow
    } else {
      const needed = Math.min(panel.scrollHeight || 200, MAX_PANEL_HEIGHT)
      flip = needed > spaceBelow && spaceAbove > spaceBelow
    }

    const availableSpace = flip ? spaceAbove : spaceBelow
    const maxHeight = Math.round(
      Math.max(140, Math.min(availableSpace, MAX_PANEL_HEIGHT))
    )

    const top = flip ? undefined : Math.round(rect.bottom + gap)
    const bottom = flip ? Math.round(window.innerHeight - rect.top + gap) : undefined

    const preferred =
      align === 'end'
        ? rect.right - width
        : align === 'center'
          ? rect.left + rect.width / 2 - width / 2
          : rect.left
    const left = Math.round(
      Math.min(
        Math.max(MARGIN, preferred),
        Math.max(MARGIN, window.innerWidth - width - MARGIN)
      )
    )

    setPlacement((prev) =>
      prev &&
      prev.top === top &&
      prev.bottom === bottom &&
      prev.left === left &&
      prev.maxHeight === maxHeight
        ? prev
        : { top, bottom, left, maxHeight }
    )
  }, [effectiveAnchor, align, gap, prefer])

  // Position on open, keep placement pinned while closing, and clear only once unmounted.
  useLayoutEffect(() => {
    if (!presence.mounted) {
      lastAnchorRef.current = null
      lastPortalTargetRef.current = null
      setPlacement(null)
      return
    }
    if (!open) return
    place()
    const panel = panelRef.current
    if (!panel || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => place())
    observer.observe(panel)
    return () => observer.disconnect()
  }, [open, presence.mounted, place])

  // The anchor never moves for most menus, but a window resize, a fullscreen change or a scroll
  // of any container shifts every viewport-relative rect, so follow those.
  useEffect(() => {
    if (!open) return
    window.addEventListener('resize', place)
    // Capture phase: menus anchored inside scrolling containers (settings, filter bars) must
    // stay glued to their trigger while that container scrolls. Ignore scroll events originating
    // from inside the menu panel itself so internal scrolling never triggers re-positioning.
    const onScroll = (event: Event): void => {
      const target = event.target as Node | null
      if (target && panelRef.current?.contains(target)) {
        return
      }
      place()
    }
    window.addEventListener('scroll', onScroll, true)
    document.addEventListener('fullscreenchange', place)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', onScroll, true)
      document.removeEventListener('fullscreenchange', place)
    }
  }, [open, place])

  // Close when clicking anywhere outside the panel or its anchor.
  useEffect(() => {
    if (!open) return
    // Claim Escape while open so an enclosing Dialog leaves the key to us.
    pushDismissableLayer(layerId)
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node | null
      if (!target) return
      if (panelRef.current?.contains(target) || anchor?.contains(target)) return
      onClose()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && isTopDismissableLayer(layerId)) {
        event.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
      popDismissableLayer(layerId)
    }
  }, [open, anchor, onClose, layerId])

  if (!presence.mounted) return null

  const onPanelKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const items = Array.from(
      panelRef.current?.querySelectorAll<HTMLElement>('[data-menu-item]:not([disabled])') ?? []
    )
    if (items.length === 0) return
    event.preventDefault()
    const current = items.indexOf(document.activeElement as HTMLElement)
    const next =
      event.key === 'ArrowDown'
        ? (current + 1) % items.length
        : (current - 1 + items.length) % items.length
    items[next]?.focus()
  }

  const resolvedTarget =
    (effectiveAnchor?.closest(':fullscreen') as HTMLElement | null) ??
    (effectiveAnchor?.closest('.player--fullscreen') as HTMLElement | null) ??
    (typeof document !== 'undefined' ? (document.fullscreenElement as HTMLElement | null) : null) ??
    (typeof document !== 'undefined' ? document.body : null)
  const portalTarget = open
    ? resolvedTarget
    : (lastPortalTargetRef.current && lastPortalTargetRef.current.isConnected
        ? lastPortalTargetRef.current
        : resolvedTarget)

  useLayoutEffect(() => {
    if (open && resolvedTarget) lastPortalTargetRef.current = resolvedTarget
  }, [open, resolvedTarget])

  if (!portalTarget) return null

  return createPortal(
    <CheckableContext.Provider value={checkable}>
      <div
        ref={panelRef}
        className={['menu', 'popover', className].filter(Boolean).join(' ')}
        role="menu"
        data-state={presence.state}
        data-side={placement?.bottom != null ? 'top' : 'bottom'}
        aria-hidden={!open || undefined}
        onAnimationEnd={presence.onAnimationEnd}
        onPointerDown={(event) => event.stopPropagation()}
        onKeyDown={onPanelKeyDown}
        style={
          placement
            ? {
                top: placement.top != null ? `${placement.top}px` : undefined,
                bottom: placement.bottom != null ? `${placement.bottom}px` : undefined,
                left: `${placement.left}px`,
                maxHeight: `${placement.maxHeight}px`
              }
            : { top: 0, left: 0, visibility: 'hidden' }
        }
      >
        {title ? <div className="menu__title">{title}</div> : null}
        {header ? <div className="menu__header">{header}</div> : null}
        <div className="menu__content">{children}</div>
      </div>
    </CheckableContext.Provider>,
    portalTarget
  )
}

interface MenuItemProps {
  /** An {@link IconName} (rendered as an icon) or any node for custom art. */
  icon?: IconName | React.ReactNode
  label: string
  hint?: string
  selected?: boolean
  loading?: boolean
  danger?: boolean
  onSelect: () => void
}

/** A selectable option inside a {@link Menu}. */
export function MenuItem({
  icon,
  label,
  hint,
  selected,
  loading,
  danger,
  onSelect
}: MenuItemProps): React.JSX.Element {
  // Inside a `checkable` panel the items are alternatives, not actions, so
  // they need `aria-checked` for assistive tech to report which one is current.
  const checkable = useContext(CheckableContext)
  return (
    <button
      type="button"
      role={checkable ? 'menuitemradio' : 'menuitem'}
      aria-checked={checkable ? Boolean(selected) : undefined}
      data-menu-item=""
      className={['menu__item', selected && 'menu__item--active', danger && 'menu__item--danger']
        .filter(Boolean)
        .join(' ')}
      onClick={(event) => {
        // Menus are portalled, so React still bubbles this through the React tree —
        // stop here or a menu opened over a card would also activate the card.
        event.stopPropagation()
        onSelect()
      }}
    >
      {typeof icon === 'string' ? (
        <span className="menu__item-icon">
          <Icon name={icon as IconName} size={18} />
        </span>
      ) : icon ? (
        <span className="menu__item-icon">{icon}</span>
      ) : null}
      <span className="menu__item-label">{label}</span>
      {hint ? <span className="menu__item-hint">{hint}</span> : null}
      {loading ? (
        <span className="menu__item-check">
          <Spinner className="spinner--sm" />
        </span>
      ) : selected ? (
        <span className="menu__item-check">
          <Icon name="check" size={16} />
        </span>
      ) : null}
    </button>
  )
}
