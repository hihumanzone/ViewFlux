import { useCallback, useEffect, useRef } from 'react'
import type shaka from 'shaka-player'
import { appendPlayerDebugLog } from './usePlayerDebugLogs'

export interface UseSeekControllerOptions {
  videoRef: React.RefObject<HTMLVideoElement | null>
  playerRef: React.RefObject<shaka.Player | null>
  liveRef: React.RefObject<boolean>
  lastProgressRef: React.RefObject<{ t: number; at: number }>
  setCurrentTime: (time: number) => void
  onOsd?: (text: string, icon?: string) => void
}

export function useSeekController({
  videoRef,
  playerRef,
  liveRef,
  lastProgressRef,
  setCurrentTime,
  onOsd
}: UseSeekControllerOptions) {
  const seekAccumulatorRef = useRef<{ total: number; timer: number | null }>({
    total: 0,
    timer: null
  })
  const seekDebounceTimerRef = useRef<number | null>(null)
  const pendingSeekTargetRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (seekAccumulatorRef.current.timer) {
        window.clearTimeout(seekAccumulatorRef.current.timer)
        seekAccumulatorRef.current.timer = null
      }
      if (seekDebounceTimerRef.current) {
        window.clearTimeout(seekDebounceTimerRef.current)
        seekDebounceTimerRef.current = null
      }
    }
  }, [])

  const togglePlay = useCallback(() => {
    const video = videoRef.current
    if (!video) return
    if (video.paused || video.ended) {
      void video.play().catch(() => undefined)
      onOsd?.('Playing', 'play')
    } else {
      video.pause()
      onOsd?.('Paused', 'pause')
    }
  }, [onOsd, videoRef])

  /**
   * Clamp a requested position to what is actually seekable. For VOD that is
   * `[0, duration]`; for live it is the DVR window, read live from Shaka so
   * clicks stay accurate even mid-scrub.
   */
  const clampToSeekable = useCallback(
    (time: number): number => {
      const player = playerRef.current
      if (player && liveRef.current) {
        const range = player.seekRange()
        if (range.end > range.start) {
          return Math.min(Math.max(time, range.start), range.end - 0.5)
        }
      }
      const video = videoRef.current
      return Math.max(0, Math.min(video?.duration || Infinity, time))
    },
    [liveRef, playerRef, videoRef]
  )

  const seekTo = useCallback(
    (time: number) => {
      const video = videoRef.current
      if (!video) return
      if (seekDebounceTimerRef.current) {
        window.clearTimeout(seekDebounceTimerRef.current)
        seekDebounceTimerRef.current = null
      }
      pendingSeekTargetRef.current = null
      const target = clampToSeekable(time)
      appendPlayerDebugLog({
        level: 'INFO',
        subsystem: 'MEDIA',
        action: 'SEEK_DIRECT',
        message: `Direct seek requested to ${target.toFixed(2)}s (raw: ${time.toFixed(2)}s)`,
        trigger: `seekTo(${time.toFixed(2)})`,
        nextStep: 'Assigned video.currentTime directly',
        data: { target, rawTime: time }
      })
      video.currentTime = target
      setCurrentTime(target)
    },
    [clampToSeekable, setCurrentTime, videoRef]
  )

  const seekBy = useCallback(
    (delta: number) => {
      const video = videoRef.current
      if (!video) return
      const base = pendingSeekTargetRef.current ?? video.currentTime
      const target = clampToSeekable(base + delta)
      pendingSeekTargetRef.current = target
      setCurrentTime(target)

      if (seekAccumulatorRef.current.timer) {
        window.clearTimeout(seekAccumulatorRef.current.timer)
      }
      seekAccumulatorRef.current.total += delta

      const total = seekAccumulatorRef.current.total
      seekAccumulatorRef.current.timer = window.setTimeout(() => {
        seekAccumulatorRef.current.timer = null
        seekAccumulatorRef.current.total = 0
      }, 850)

      if (total !== 0) {
        const formatted = total > 0 ? `+${total}s` : `${total}s`
        onOsd?.(formatted, total > 0 ? 'forward' : 'back')
      }

      appendPlayerDebugLog({
        level: 'DEBUG',
        subsystem: 'MEDIA',
        action: 'SEEK_ACCUMULATE',
        message: `Seek accumulation: delta=${delta > 0 ? '+' : ''}${delta}s, target=${target.toFixed(2)}s, totalRunning=${total}s`,
        trigger: `seekBy(${delta})`,
        nextStep: 'Debouncing CDN range requests by 180ms'
      })

      // Debounce video.currentTime assignment by 180ms so rapid arrow presses
      // don't flood YouTube's CDN with aborted range requests.
      if (seekDebounceTimerRef.current) {
        window.clearTimeout(seekDebounceTimerRef.current)
      }
      seekDebounceTimerRef.current = window.setTimeout(() => {
        seekDebounceTimerRef.current = null
        const finalTarget = pendingSeekTargetRef.current
        pendingSeekTargetRef.current = null
        if (finalTarget != null && videoRef.current) {
          appendPlayerDebugLog({
            level: 'INFO',
            subsystem: 'MEDIA',
            action: 'SEEK_DISPATCH',
            message: `Dispatching debounced seek: setting video.currentTime = ${finalTarget.toFixed(2)}s`,
            trigger: 'Debounce timer expired (180ms)',
            nextStep: 'Assigned video.currentTime, awaiting HTMLMediaElement:seeked'
          })
          videoRef.current.currentTime = finalTarget
        }
      }, 180)
    },
    [clampToSeekable, onOsd, setCurrentTime, videoRef]
  )

  const goToLive = useCallback(() => {
    const video = videoRef.current
    const player = playerRef.current
    if (!video || !player || !liveRef.current) return
    if (seekDebounceTimerRef.current) {
      window.clearTimeout(seekDebounceTimerRef.current)
      seekDebounceTimerRef.current = null
    }
    pendingSeekTargetRef.current = null
    const range = player.seekRange()
    const target = Math.max(range.start, range.end - 2)
    video.currentTime = target
    setCurrentTime(target)
    lastProgressRef.current = { t: target, at: Date.now() }
    onOsd?.('Jumped to live', 'play')
  }, [lastProgressRef, liveRef, onOsd, playerRef, setCurrentTime, videoRef])

  return { togglePlay, seekTo, seekBy, goToLive }
}
