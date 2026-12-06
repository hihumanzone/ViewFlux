import { usePresence } from '../lib/usePresence'

/**
 * Smooth CSS-grid (`0fr` ↔ `1fr`) collapsible container powered by `@starting-style`
 * that animates both expansion and collapse cleanly and unmounts children once collapsed.
 */
export function Collapsible({
  open,
  durationMs = 240,
  className,
  children
}: {
  open: boolean
  durationMs?: number
  className?: string
  children: React.ReactNode
}): React.JSX.Element | null {
  const presence = usePresence(open, durationMs)

  if (!presence.mounted) return null

  return (
    <div
      className={['collapsible', className].filter(Boolean).join(' ')}
      data-state={presence.state}
      onTransitionEnd={(e) => {
        if (e.propertyName === 'grid-template-rows') {
          presence.onTransitionEnd(e)
        }
      }}
    >
      <div className="collapsible__inner">{children}</div>
    </div>
  )
}
