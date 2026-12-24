import { useEffect, useRef } from 'react'
import { Menu, MenuItem } from '../../Menu'
import { formatTime } from '../../../lib/format'
import type { Chapter } from '../types'

export interface ChaptersMenuProps {
  anchor: HTMLElement | null
  open: boolean
  onClose: () => void
  chapters: Chapter[]
  currentTime: number
  onSeekTo?: (time: number) => void
}

export function ChaptersMenu({
  anchor,
  open,
  onClose,
  chapters,
  currentTime,
  onSeekTo
}: ChaptersMenuProps): React.JSX.Element | null {
  const probeRef = useRef<HTMLSpanElement | null>(null)

  useEffect(() => {
    if (!open) return
    const frame = window.requestAnimationFrame(() => {
      const container = probeRef.current?.closest('.menu')
      const active = container?.querySelector<HTMLElement>('[aria-checked="true"], .menu__item--selected')
      active?.scrollIntoView({ block: 'nearest' })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [open])

  if (chapters.length === 0) return null

  return (
    <Menu
      anchor={anchor}
      open={open}
      onClose={onClose}
      align="start"
      gap={20}
      prefer="above"
      title="Chapters"
      className="menu--chapters"
      checkable
    >
      <span ref={probeRef} hidden />
      {chapters.map((ch) => {
        const active = currentTime >= ch.start && currentTime < ch.end
        return (
          <MenuItem
            key={`${ch.start}-${ch.title}`}
            label={ch.title}
            hint={formatTime(ch.start)}
            selected={active}
            onSelect={() => {
              onSeekTo?.(ch.start)
              onClose()
            }}
          />
        )
      })}
    </Menu>
  )
}
