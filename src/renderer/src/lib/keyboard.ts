import type { KeyboardEvent } from 'react'

/** Enter or Space: the two keys that activate a native `<button>`. */
function isActivationKey(event: KeyboardEvent): boolean {
  return event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar'
}

/**
 * True when the event came from a nested control that already handles the key
 * itself — a channel-name button, an overflow menu, a text input.
 */
function isFromNestedControl(event: KeyboardEvent): boolean {
  const target = event.currentTarget as HTMLElement | null
  const origin = event.target as HTMLElement | null
  if (!target || !origin || origin === target) return false
  if (origin.isContentEditable) return true
  if (origin.tagName === 'INPUT' || origin.tagName === 'TEXTAREA' || origin.tagName === 'SELECT') {
    return true
  }
  return origin !== target && origin.closest('button, a[href], [role="button"]') !== null
}

/**
 * Props that make a non-interactive element behave like a button: role,
 * tab stop, and Enter/Space key activation.
 */
export function activationProps(onActivate: () => void): {
  role: 'button'
  tabIndex: 0
  onKeyDown: (event: KeyboardEvent) => void
} {
  return {
    role: 'button',
    tabIndex: 0,
    onKeyDown: (event) => {
      if (isFromNestedControl(event)) return
      if (!isActivationKey(event)) return
      event.preventDefault()
      onActivate()
    }
  }
}

/**
 * LIFO stack of open dismissable layers (dialogs, menus, popovers).
 *
 * Every layer pushes its unique ID on open and pops it on close. Escape checks
 * `isTopDismissableLayer(id)` so only the topmost layer dismisses itself —
 * nested dialogs and menus inside dialogs always unwind strictly inside-out.
 */
const layerStack: string[] = []
let fallbackSeq = 0

export function pushDismissableLayer(id?: string): string {
  const layerId = id ?? `layer-${++fallbackSeq}`
  const existing = layerStack.indexOf(layerId)
  if (existing !== -1) layerStack.splice(existing, 1)
  layerStack.push(layerId)
  return layerId
}

export function popDismissableLayer(id?: string): void {
  if (!id) {
    layerStack.pop()
    return
  }
  const idx = layerStack.lastIndexOf(id)
  if (idx !== -1) layerStack.splice(idx, 1)
}

export function isTopDismissableLayer(id: string): boolean {
  return layerStack.length > 0 && layerStack[layerStack.length - 1] === id
}

export function hasOpenDismissableLayer(): boolean {
  return layerStack.length > 0
}
