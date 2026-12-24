import { useEffect, useRef } from 'react'
import type shaka from 'shaka-player'
import { appendPlayerDebugLog } from './usePlayerDebugLogs'
import {
  PROACTIVE_PRELOAD_WARN_SEC,
  getBufferedAheadSeconds,
  shouldTriggerStallWatchdog,
  type RecoveryBudget
} from './recoveryPolicy'

export interface UseMediaClockOptions {
  videoRef: React.RefObject<HTMLVideoElement | null>
  playerRef: React.RefObject<shaka.Player | null>
  scrubbingRef: React.RefObject<boolean>
  live: boolean
  liveRef: React.RefObject<boolean>
  statusRef: React.RefObject<'loading' | 'ready' | 'error'>
  isRecoveringRef: React.RefObject<boolean>
  recoveryActiveRef: React.RefObject<boolean>
  recoveryBudgetRef: React.RefObject<RecoveryBudget>
  recoverySuccessTimeRef: React.RefObject<number>
  recoveryResumePosRef: React.RefObject<number>
  progressiveActiveRef: React.RefObject<boolean>
  isOnlineRef: React.RefObject<boolean>
  lastProgressRef: React.RefObject<{ t: number; at: number }>
  lastNetworkActivityRef: React.RefObject<number>
  lastReportRef: React.RefObject<number>
  lastDurationRef: React.RefObject<number>
  onTimeUpdateRef: React.RefObject<(position: number, duration: number) => void>
  onEndedRef: React.RefObject<() => void>
  onOsdRef: React.RefObject<((text: string, icon?: string) => void) | undefined>
  loopRef: React.RefObject<boolean | undefined>
  backgroundHealRef: React.RefObject<((reason: string) => Promise<boolean>) | null>
  recoverPlaybackRef: React.RefObject<
    ((reason: string, opts?: { skipBackgroundRetry?: boolean }) => Promise<void>) | null
  >
  maybeSkip: (time: number) => void
  setCurrentTime: (t: number) => void
  setDuration: (d: number) => void
  setBuffered: (ranges: [number, number][]) => void
  setPlaying: (playing: boolean) => void
  setBusy: (busy: boolean) => void
  setStatusText: React.Dispatch<React.SetStateAction<string>>
  setStatus: (s: 'loading' | 'ready' | 'error') => void
  setErrorMsg: (msg: string) => void
  setErrorTitle: (title: string) => void
  setErrorCode: (code: number | undefined) => void
  setLiveWindow: (win: { start: number; end: number } | null) => void
}

/**
 * Owns the `<video>` element event listeners (timeupdate, buffered ranges,
 * sustained-progress recovery reset, proactive low-buffer heal nudge,
 * progress-aware seek stall watchdog, ended/loop) and the 500 ms live DVR
 * sliding-window ticker.
 */
export function useMediaClock({
  videoRef,
  playerRef,
  scrubbingRef,
  live,
  liveRef,
  statusRef,
  isRecoveringRef,
  recoveryActiveRef,
  recoveryBudgetRef,
  recoverySuccessTimeRef,
  recoveryResumePosRef,
  progressiveActiveRef,
  isOnlineRef,
  lastProgressRef,
  lastNetworkActivityRef,
  lastReportRef,
  lastDurationRef,
  onTimeUpdateRef,
  onEndedRef,
  onOsdRef,
  loopRef,
  backgroundHealRef,
  recoverPlaybackRef,
  maybeSkip,
  setCurrentTime,
  setDuration,
  setBuffered,
  setPlaying,
  setBusy,
  setStatusText,
  setStatus,
  setErrorMsg,
  setErrorTitle,
  setErrorCode,
  setLiveWindow
}: UseMediaClockOptions): void {
  const maybeSkipRef = useRef(maybeSkip)
  maybeSkipRef.current = maybeSkip

  // Track the sliding live DVR window at 500 ms intervals while visible.
  useEffect(() => {
    if (!live) return
    const id = window.setInterval(() => {
      if (document.hidden || scrubbingRef.current) return
      const player = playerRef.current
      const video = videoRef.current
      if (!player || !video) return
      const range = player.seekRange()
      if (range.end <= range.start) return
      setLiveWindow(range)
      if (video.currentTime < range.start - 0.5) {
        const liveEdge = Math.max(range.start, range.end - 2)
        video.currentTime = liveEdge
        setCurrentTime(liveEdge)
        lastProgressRef.current = { t: liveEdge, at: Date.now() }
      }
    }, 500)
    return () => window.clearInterval(id)
  }, [lastProgressRef, live, playerRef, scrubbingRef, setCurrentTime, setLiveWindow, videoRef])

  useEffect(() => {
    const video = videoRef.current
    if (!video) return

    const collectBuffered = (): void => {
      lastNetworkActivityRef.current = Date.now()
      const ranges: [number, number][] = []
      for (let i = 0; i < video.buffered.length; i++) {
        ranges.push([video.buffered.start(i), video.buffered.end(i)])
      }
      setBuffered(ranges)
    }

    let seekStallTimer: ReturnType<typeof setTimeout> | null = null
    let seekStartAt = 0

    const clearSeekWatchdog = (): void => {
      if (seekStallTimer) {
        clearTimeout(seekStallTimer)
        seekStallTimer = null
      }
      seekStartAt = 0
    }

    const scheduleSeekWatchdog = (): void => {
      if (seekStallTimer) clearTimeout(seekStallTimer)
      if (scrubbingRef.current || isRecoveringRef.current || recoveryActiveRef.current) return
      if (!seekStartAt) seekStartAt = Date.now()
      seekStallTimer = setTimeout(() => {
        seekStallTimer = null
        if (scrubbingRef.current || isRecoveringRef.current || recoveryActiveRef.current) return
        const v = videoRef.current
        if (!v || !v.seeking || statusRef.current !== 'ready') return
        const now = Date.now()
        const elapsedMs = now - seekStartAt
        const elapsedNetMs = now - lastNetworkActivityRef.current
        const shouldFire = shouldTriggerStallWatchdog({
          kind: 'seek',
          paused: v.paused,
          ended: v.ended,
          scrubbing: scrubbingRef.current,
          isOnline: isOnlineRef.current,
          isRecovering: isRecoveringRef.current || recoveryActiveRef.current,
          elapsedMs,
          elapsedSinceNetworkActivityMs: elapsedNetMs,
          isLive: liveRef.current
        })
        if (!shouldFire) {
          if (isOnlineRef.current && elapsedMs >= 6_000) {
            setStatusText('Slow connection — seeking…')
          }
          scheduleSeekWatchdog()
          return
        }
        appendPlayerDebugLog({
          level: 'WARN',
          subsystem: 'WATCHDOG',
          action: 'SEEK_STALL',
          message: `Seek stall watchdog fired after ${(elapsedMs / 1000).toFixed(1)}s at ${v.currentTime.toFixed(1)}s (no network bytes for ${(elapsedNetMs / 1000).toFixed(1)}s)`,
          trigger: 'Progress-aware seek stall watchdog',
          nextStep: 'Initiating recoverPlayback to reload stream and clear seek lock',
          data: { currentTime: v.currentTime, seeking: v.seeking, readyState: v.readyState }
        })
        void recoverPlaybackRef.current?.(`seek stall at ${v.currentTime.toFixed(1)}s`)
      }, 2_000)
    }

    const onTime = (): void => {
      const budget = recoveryBudgetRef.current
      const hasRecoveryHistory = budget.getReloadCount() > 0 || budget.getBackgroundCount() > 0

      if (statusRef.current === 'error' && !hasRecoveryHistory && !video.paused && !video.ended) {
        if (Math.abs(video.currentTime - lastProgressRef.current.t) > 1.0) {
          setStatus('ready')
          setErrorMsg('')
          setErrorTitle('')
          setErrorCode(undefined)
          setBusy(false)
          setStatusText('')
        }
      }

      if (
        hasRecoveryHistory &&
        !isRecoveringRef.current &&
        !recoveryActiveRef.current &&
        recoverySuccessTimeRef.current > 0 &&
        !video.paused &&
        !video.seeking &&
        !video.ended &&
        video.readyState >= 3
      ) {
        const elapsedSinceSuccess = Date.now() - recoverySuccessTimeRef.current
        const forwardProgress = video.currentTime - recoveryResumePosRef.current
        const isLiveStream = playerRef.current?.isLive() ?? liveRef.current
        const hasSustained = isLiveStream
          ? elapsedSinceSuccess >= 5000
          : forwardProgress >= 5.0 && elapsedSinceSuccess >= 4000

        if (hasSustained) {
          appendPlayerDebugLog({
            level: 'INFO',
            subsystem: 'RECOVERY',
            action: 'SUSTAINED_PROGRESS',
            message: `Sustained playback confirmed (advanced ${forwardProgress.toFixed(1)}s over ${(elapsedSinceSuccess / 1000).toFixed(1)}s). Resetting recovery budget.`,
            trigger: 'timeupdate progress check',
            nextStep: 'Continuing normal playback',
            data: {
              reloads: budget.getReloadCount(),
              bgRetries: budget.getBackgroundCount(),
              forwardProgress,
              elapsedSinceSuccess
            }
          })
          budget.reset()
          recoverySuccessTimeRef.current = 0
          recoveryResumePosRef.current = 0
          onOsdRef.current?.('Playback restored', 'play')
        }
      }

      // Proactive low-buffer health check: quietly nudge background heal before
      // playback reaches the end of the buffered range.
      if (
        !liveRef.current &&
        !video.paused &&
        !video.ended &&
        !progressiveActiveRef.current &&
        isOnlineRef.current &&
        !isRecoveringRef.current &&
        !recoveryActiveRef.current &&
        Date.now() - lastNetworkActivityRef.current > 12_000 &&
        Date.now() - budget.getLastRecoveryAt() > budget.getCooldownMs()
      ) {
        const ranges: [number, number][] = []
        for (let i = 0; i < video.buffered.length; i++) {
          ranges.push([video.buffered.start(i), video.buffered.end(i)])
        }
        const ahead = getBufferedAheadSeconds(ranges, video.currentTime)
        const dur = video.duration
        const nearEnd = Number.isFinite(dur) && dur > 0 && dur - video.currentTime <= PROACTIVE_PRELOAD_WARN_SEC + 2
        if (!nearEnd && ahead > 3 && ahead < PROACTIVE_PRELOAD_WARN_SEC && budget.canBackgroundRetry()) {
          void backgroundHealRef.current?.(`low buffer headroom (${ahead.toFixed(1)}s) with stalled preload`)
        }
      }

      setCurrentTime(video.currentTime)
      const dur = video.duration
      if (Number.isFinite(dur) && dur > 0 && Math.abs(dur - lastDurationRef.current) > 0.5) {
        lastDurationRef.current = dur
        setDuration(dur)
      }
      maybeSkipRef.current(video.currentTime)
      if (statusRef.current === 'ready' && !scrubbingRef.current && !video.seeking && video.readyState >= 3) {
        setBusy(false)
        setStatusText('')
      }
      const now = Date.now()
      if (liveRef.current) return
      if (now - lastReportRef.current > 2000) {
        lastReportRef.current = now
        onTimeUpdateRef.current(video.currentTime, video.duration || 0)
      }
    }

    const onPlay = (): void => {
      setPlaying(true)
      if (statusRef.current === 'error' && recoveryBudgetRef.current.getReloadCount() === 0) {
        setStatus('ready')
        setErrorMsg('')
        setErrorTitle('')
        setErrorCode(undefined)
      }
      if (statusRef.current === 'ready' && (video.readyState >= 3 || !video.seeking)) {
        setBusy(false)
        setStatusText('')
      }
    }

    const onPause = (): void => {
      clearSeekWatchdog()
      setPlaying(false)
      if (!liveRef.current && video.currentTime > 0) {
        lastReportRef.current = Date.now()
        onTimeUpdateRef.current(video.currentTime, video.duration || 0)
      }
      if (statusRef.current === 'ready' && !video.seeking) {
        setBusy(false)
        setStatusText('')
      }
    }

    const onWaiting = (): void => {
      clearSeekWatchdog()
      if (statusRef.current === 'ready' && !scrubbingRef.current) {
        setBusy(true)
        setStatusText(isOnlineRef.current ? 'Buffering…' : 'Offline — waiting for connection…')
      }
    }

    const onPlaying = (): void => {
      clearSeekWatchdog()
      setPlaying(true)
      if (statusRef.current === 'error' && recoveryBudgetRef.current.getReloadCount() === 0) {
        setStatus('ready')
        setErrorMsg('')
        setErrorTitle('')
        setErrorCode(undefined)
      }
      setBusy(false)
      setStatusText('')
    }

    const onSeeking = (): void => {
      appendPlayerDebugLog({
        level: 'DEBUG',
        subsystem: 'MEDIA',
        action: 'MEDIA_SEEKING',
        message: `HTMLMediaElement fired seeking event (target=${video.currentTime.toFixed(2)}s)`,
        trigger: 'video:seeking',
        nextStep: 'Arming progress-aware seek stall watchdog'
      })
      if (statusRef.current === 'ready' && !scrubbingRef.current) {
        setBusy(true)
        setStatusText('Seeking…')
        scheduleSeekWatchdog()
      }
    }

    const onSeeked = (): void => {
      appendPlayerDebugLog({
        level: 'DEBUG',
        subsystem: 'MEDIA',
        action: 'MEDIA_SEEKED',
        message: `HTMLMediaElement fired seeked event (settled at ${video.currentTime.toFixed(2)}s)`,
        trigger: 'video:seeked',
        nextStep: 'Clearing seek stall watchdog'
      })
      clearSeekWatchdog()
      if (statusRef.current === 'ready' && !scrubbingRef.current) {
        setBusy(false)
        setStatusText('')
      }
    }

    const handleEnded = (): void => {
      clearSeekWatchdog()
      if (loopRef.current) {
        video.currentTime = 0
        void video.play().catch(() => undefined)
        return
      }
      setPlaying(false)
      setBusy(false)
      setStatusText('')
      onEndedRef.current()
    }

    video.addEventListener('timeupdate', onTime)
    video.addEventListener('progress', collectBuffered)
    video.addEventListener('play', onPlay)
    video.addEventListener('pause', onPause)
    video.addEventListener('waiting', onWaiting)
    video.addEventListener('playing', onPlaying)
    video.addEventListener('seeking', onSeeking)
    video.addEventListener('seeked', onSeeked)
    video.addEventListener('ended', handleEnded)

    return () => {
      clearSeekWatchdog()
      if (
        !liveRef.current &&
        statusRef.current !== 'error' &&
        video.currentTime > 0 &&
        Number.isFinite(video.duration) &&
        video.duration > 0
      ) {
        onTimeUpdateRef.current(video.currentTime, video.duration)
      }
      video.removeEventListener('timeupdate', onTime)
      video.removeEventListener('progress', collectBuffered)
      video.removeEventListener('play', onPlay)
      video.removeEventListener('pause', onPause)
      video.removeEventListener('waiting', onWaiting)
      video.removeEventListener('playing', onPlaying)
      video.removeEventListener('seeking', onSeeking)
      video.removeEventListener('seeked', onSeeked)
      video.removeEventListener('ended', handleEnded)
    }
  }, [
    backgroundHealRef,
    isOnlineRef,
    isRecoveringRef,
    lastDurationRef,
    lastNetworkActivityRef,
    lastProgressRef,
    lastReportRef,
    liveRef,
    loopRef,
    onEndedRef,
    onOsdRef,
    onTimeUpdateRef,
    playerRef,
    progressiveActiveRef,
    recoverPlaybackRef,
    recoveryActiveRef,
    recoveryBudgetRef,
    recoveryResumePosRef,
    recoverySuccessTimeRef,
    scrubbingRef,
    setBuffered,
    setBusy,
    setCurrentTime,
    setDuration,
    setErrorCode,
    setErrorMsg,
    setErrorTitle,
    setPlaying,
    setStatus,
    setStatusText,
    statusRef,
    videoRef
  ])
}
