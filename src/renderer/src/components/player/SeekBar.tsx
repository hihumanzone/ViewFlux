import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { formatTime as fmt } from '../../lib/format'
import { usePresenceValue } from '../../lib/usePresence'
import { SponsorLayer } from './SponsorLayer'
import { clamp, clamp01, type Chapter, type LiveWindow, type SponsorSegment } from './types'

export interface SeekBarProps {
  duration: number
  currentTime: number
  buffered: [number, number][]
  chapters?: Chapter[]
  segments: SponsorSegment[]
  live?: (LiveWindow & { behind: number }) | null
  onSeek: (time: number) => void
  onScrubStart?: () => void
  onScrubEnd?: () => void
}

const MIN_SPAN = 0.5

function formatLiveOffset(secondsBehind: number): string {
  const s = Math.round(secondsBehind)
  if (s < 1) return 'LIVE'
  return s >= 60 ? `-${fmt(s)}` : `-${s}s`
}

export const SeekBar = memo(function SeekBar({
  duration,
  currentTime,
  buffered,
  chapters = [],
  segments,
  live = null,
  onSeek,
  onScrubStart,
  onScrubEnd
}: SeekBarProps): React.JSX.Element {
  const [scrubbing, setScrubbing] = useState(false)
  const [scrubTime, setScrubTime] = useState(0)
  const [seekTarget, setSeekTarget] = useState<number | null>(null)
  const [hoverFraction, setHoverFraction] = useState<number | null>(null)
  const [hoverX, setHoverX] = useState<number | null>(null)
  const [barWidth, setBarWidth] = useState<number | null>(null)
  const [tooltipWidth, setTooltipWidth] = useState<number>(100)
  const barRef = useRef<HTMLDivElement>(null)
  const barRectRef = useRef<DOMRect | null>(null)
  const tooltipRef = useRef<HTMLDivElement>(null)
  const scrubTimeRef = useRef(0)
  const resetTimerRef = useRef<number | null>(null)

  useEffect(() => {
    const el = barRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      const rect = el.getBoundingClientRect()
      barRectRef.current = rect
      if (rect.width > 0) setBarWidth(rect.width)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const scheduleSeekTargetReset = (): void => {
    if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current)
    resetTimerRef.current = window.setTimeout(() => {
      resetTimerRef.current = null
      setSeekTarget(null)
    }, 350)
  }

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current)
    }
  }, [])

  const rangeStart = live ? live.start : 0
  const rangeEnd = live ? live.end : duration
  const span = rangeEnd - rangeStart
  const hasRange = Number.isFinite(span) && span >= MIN_SPAN
  const displayTime = seekTarget ?? (scrubbing ? scrubTime : currentTime)

  const timeFromFraction = (fraction: number): number =>
    rangeStart + fraction * (hasRange ? span : 0)

  const getBarRect = (el: HTMLDivElement): DOMRect => {
    const rect = el.getBoundingClientRect()
    barRectRef.current = rect
    return rect
  }

  const fractionFromEvent = (event: React.PointerEvent<HTMLDivElement>, refreshRect = false): number => {
    const rect =
      refreshRect || !barRectRef.current
        ? getBarRect(event.currentTarget)
        : barRectRef.current
    const width = rect.width || 1
    return clamp01((event.clientX - rect.left) / width)
  }

  const onSeekDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (!hasRange || event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    const rect = getBarRect(event.currentTarget)
    if (rect.width > 0) setBarWidth(rect.width)
    setScrubbing(true)
    onScrubStart?.()
    const time = timeFromFraction(clamp01((event.clientX - rect.left) / (rect.width || 1)))
    scrubTimeRef.current = time
    setScrubTime(time)
  }

  const onSeekMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (scrubbing) {
      const time = timeFromFraction(fractionFromEvent(event))
      scrubTimeRef.current = time
      setScrubTime(time)
    } else if (hasRange) {
      const rect = barRectRef.current ?? getBarRect(event.currentTarget)
      const width = rect.width || 1
      const localX = event.clientX - rect.left
      setHoverFraction(clamp01(localX / width))
      setHoverX(localX)
      if (barWidth !== width) setBarWidth(width)
    }
  }

  const onSeekUp = (): void => {
    if (!scrubbing) return
    setScrubbing(false)
    setSeekTarget(scrubTimeRef.current)
    onSeek(scrubTimeRef.current)
    onScrubEnd?.()
    scheduleSeekTargetReset()
  }

  const onSeekCancel = (): void => {
    if (!scrubbing) return
    setScrubbing(false)
    onScrubEnd?.()
  }

  const onPointerLeave = (): void => {
    if (!scrubbing) {
      setHoverFraction(null)
      setHoverX(null)
      barRectRef.current = null
    }
  }

  const onSeekKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (!hasRange) return
    const target = (() => {
      switch (event.key) {
        case 'ArrowLeft':
        case 'ArrowDown':
          return displayTime - 5
        case 'ArrowRight':
        case 'ArrowUp':
          return displayTime + 5
        case 'PageDown':
          return displayTime - 60
        case 'PageUp':
          return displayTime + 60
        case 'Home':
          return rangeStart
        case 'End':
          return live ? rangeEnd : Math.max(rangeStart, rangeEnd - 0.1)
        default:
          return null
      }
    })()
    if (target == null) return
    event.preventDefault()
    event.stopPropagation()
    const clamped = clamp(target, rangeStart, rangeEnd)
    setSeekTarget(clamped)
    scrubTimeRef.current = clamped
    onSeek(clamped)
    scheduleSeekTargetReset()
  }

  const playheadPct = hasRange ? clamp01((displayTime - rangeStart) / span) * 100 : 0
  const maxBufferedTime = buffered.length > 0 ? Math.max(...buffered.map(([, end]) => end)) : 0
  const hasChapters = !live && chapters.length > 0
  const behindPct = live && hasRange ? clamp01((rangeEnd - displayTime) / span) * 100 : 0
  const behindSeconds = live ? Math.max(0, rangeEnd - displayTime) : 0

  const chapterMetas = useMemo(
    () =>
      chapters.map((ch) => ({
        title: ch.title,
        start: ch.start,
        end: ch.end,
        chDur: Math.max(0.1, ch.end - ch.start)
      })),
    [chapters]
  )

  const hoverTime = hoverFraction != null && hasRange ? timeFromFraction(hoverFraction) : null
  const hoverPct = hoverFraction != null ? clamp01(hoverFraction) * 100 : null

  const activeChapter = useMemo(() => {
    if (!hasChapters) return null
    return chapters.find((c) => displayTime >= c.start && displayTime < c.end) ?? null
  }, [displayTime, hasChapters, chapters])

  const hoverChapter = useMemo(() => {
    if (hoverTime == null || !hasChapters) return null
    return chapters.find((c) => hoverTime >= c.start && hoverTime < c.end) ?? null
  }, [hoverTime, hasChapters, chapters])

  const showTooltip = hoverPct != null && hoverTime != null && !scrubbing
  const activeHoverData = useMemo(
    () => (showTooltip ? { pct: hoverPct, time: hoverTime, chapter: hoverChapter } : null),
    [showTooltip, hoverPct, hoverTime, hoverChapter]
  )
  const tooltipPresence = usePresenceValue(activeHoverData, 120)
  const displayHover = tooltipPresence.value

  useEffect(() => {
    if (!showTooltip || !tooltipRef.current || typeof ResizeObserver === 'undefined') return
    const el = tooltipRef.current
    const ro = new ResizeObserver(() => {
      const w = el.offsetWidth
      if (w > 0) setTooltipWidth(w)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [showTooltip])

  const lastTooltipLeftRef = useRef<number | null>(null)
  const tooltipStyle = useMemo(() => {
    if (hoverX != null && barWidth != null) {
      const tw = tooltipWidth || 100
      const pad = 8
      const maxLeft = Math.max(pad, barWidth - tw - pad)
      const clampedLeft = Math.max(pad, Math.min(maxLeft, hoverX - tw / 2))
      lastTooltipLeftRef.current = clampedLeft
      return { left: `${clampedLeft}px`, transform: 'none' }
    }
    if (lastTooltipLeftRef.current != null && tooltipPresence.mounted) {
      return { left: `${lastTooltipLeftRef.current}px`, transform: 'none' }
    }
    return undefined
  }, [hoverX, barWidth, tooltipWidth, tooltipPresence.mounted])

  useEffect(() => {
    if (!tooltipPresence.mounted) lastTooltipLeftRef.current = null
  }, [tooltipPresence.mounted])

  const ariaValue = live
    ? {
        'aria-valuemin': 0,
        'aria-valuemax': Math.max(0, Math.round(span)),
        'aria-valuenow': Math.max(0, Math.round(displayTime - rangeStart)),
        'aria-valuetext':
          behindSeconds <= 1 ? 'Live' : `Live, ${Math.round(behindSeconds)} seconds behind`
      }
    : {
        'aria-valuemin': 0,
        'aria-valuemax': Math.max(0, Math.floor(duration)),
        'aria-valuenow': Math.floor(displayTime),
        'aria-valuetext': activeChapter
          ? `${fmt(displayTime)} of ${fmt(duration)}, ${activeChapter.title}`
          : `${fmt(displayTime)} of ${fmt(duration)}`
      }

  return (
    <div
      ref={barRef}
      className={`seek${scrubbing ? ' seek--scrubbing' : ''}${live ? ' seek--live' : ''}`}
      role="slider"
      tabIndex={0}
      aria-label={live ? 'Live stream position' : 'Seek'}
      aria-valuemin={ariaValue['aria-valuemin']}
      aria-valuemax={ariaValue['aria-valuemax']}
      aria-valuenow={ariaValue['aria-valuenow']}
      aria-valuetext={ariaValue['aria-valuetext']}
      onPointerDown={onSeekDown}
      onPointerMove={onSeekMove}
      onPointerUp={onSeekUp}
      onPointerCancel={onSeekCancel}
      onPointerLeave={onPointerLeave}
      onKeyDown={onSeekKeyDown}
    >
      {tooltipPresence.mounted && displayHover && (
        <div
          ref={tooltipRef}
          className="seek__tooltip"
          data-state={tooltipPresence.state}
          style={tooltipStyle ?? { left: `${displayHover.pct}%` }}
          onAnimationEnd={tooltipPresence.onAnimationEnd}
          aria-hidden="true"
        >
          {live ? (
            <span className="seek__tooltip-time seek__tooltip-time--live">
              {formatLiveOffset(rangeEnd - displayHover.time)}
            </span>
          ) : (
            <span className="seek__tooltip-time">{fmt(displayHover.time)}</span>
          )}
          {displayHover.chapter && (
            <span className="seek__tooltip-chapter">{displayHover.chapter.title}</span>
          )}
        </div>
      )}

      {hasChapters ? (
        <div className="seek__chapters">
          {chapterMetas.map((ch, idx) => {
            const playedInCh = Math.max(0, Math.min(displayTime - ch.start, ch.chDur))
            const chPlayedPct = (playedInCh / ch.chDur) * 100
            const bufInCh = Math.max(0, Math.min(maxBufferedTime - ch.start, ch.chDur))
            const chBufPct = (bufInCh / ch.chDur) * 100

            return (
              <div
                key={`${ch.start}-${idx}`}
                className="seek__chapter-segment"
                style={{ flex: ch.chDur }}
              >
                <div className="seek__chapter-buffered" style={{ width: `${chBufPct}%` }} />
                <div className="seek__chapter-played" style={{ width: `${chPlayedPct}%` }} />
              </div>
            )
          })}
          {duration > 0 && <SponsorLayer segments={segments} duration={duration} />}
        </div>
      ) : (
        <div className="seek__track">
          {hasRange &&
            buffered.map(([bStart, bEnd], i) => {
              const left = clamp01((bStart - rangeStart) / span) * 100
              const right = clamp01((bEnd - rangeStart) / span) * 100
              if (right <= left) return null
              return (
                <div
                  key={`${i}-${Math.round(bStart)}`}
                  className="seek__buffered"
                  style={{ left: `${left}%`, width: `${right - left}%` }}
                />
              )
            })}
          {hoverPct != null && (
            <div className="seek__hover-preview" style={{ width: `${hoverPct}%` }} />
          )}
          {live ? (
            <>
              <div
                className="seek__live-ahead"
                style={{ left: `${playheadPct}%`, width: `${behindPct}%` }}
              />
              <div className="seek__live-edge" aria-hidden="true" />
            </>
          ) : (
            <div className="seek__played" style={{ width: `${playheadPct}%` }} />
          )}
          {!live && duration > 0 && <SponsorLayer segments={segments} duration={duration} />}
        </div>
      )}
      <div className="seek__thumb" style={{ left: `${playheadPct}%` }} />
    </div>
  )
})
