import { useEffect, type MutableRefObject, type RefObject } from 'react'
import { appendPlayerDebugLog } from './usePlayerDebugLogs'

export interface UsePlaybackWatchdogProps {
  videoRef: RefObject<HTMLVideoElement | null>
  scrubbingRef: RefObject<boolean>
  videoId: string
  manifestUrl: string
  statusRef: MutableRefObject<'loading' | 'ready' | 'error'>
  isRecoveringRef: MutableRefObject<boolean>
  recoveryActiveRef: MutableRefObject<boolean>
  recoveryCountRef: MutableRefObject<number>
  lastRecoveryRef: MutableRefObject<number>
  lastProgressRef: MutableRefObject<{ t: number; at: number }>
  recoverPlaybackRef: MutableRefObject<((reason: string) => Promise<void>) | null>
}

/**
 * Monitors active playback progress every second and invokes stream recovery
 * when the playhead freezes without being paused, hidden, or scrubbed.
 */
export function usePlaybackWatchdog({
  videoRef,
  scrubbingRef,
  videoId,
  manifestUrl,
  statusRef,
  isRecoveringRef,
  recoveryActiveRef,
  recoveryCountRef,
  lastRecoveryRef,
  lastProgressRef,
  recoverPlaybackRef
}: UsePlaybackWatchdogProps): void {
  useEffect(() => {
    const id = window.setInterval(() => {
      const video = videoRef.current
      if (!video || statusRef.current !== 'ready') return
      if (isRecoveringRef.current || recoveryActiveRef.current || recoveryCountRef.current >= 3) return
      if (document.hidden || scrubbingRef.current) {
        lastProgressRef.current = { t: video.currentTime, at: Date.now() }
        return
      }
      if (video.paused && !video.seeking) {
        lastProgressRef.current = { t: video.currentTime, at: Date.now() }
        return
      }
      const now = Date.now()
      const lp = lastProgressRef.current
      const deltaT = Math.abs(video.currentTime - lp.t)
      const elapsedMs = now - lp.at
      if (deltaT > 0.15) {
        lastProgressRef.current = { t: video.currentTime, at: now }
        return
      }
      if (elapsedMs < 5_000) return
      if (now - lastRecoveryRef.current < 6_000) return

      appendPlayerDebugLog({
        level: 'WARN',
        subsystem: 'WATCHDOG',
        action: 'SILENT_STALL',
        message: `Silent stall detected: playhead frozen at ${video.currentTime.toFixed(1)}s for ${(elapsedMs / 1000).toFixed(1)}s without pause or seek`,
        trigger: 'Playhead progress watchdog interval (1000ms)',
        nextStep: 'Triggering automatic stream recovery',
        data: {
          currentTime: video.currentTime,
          elapsedMs,
          paused: video.paused,
          readyState: video.readyState
        }
      })
      void recoverPlaybackRef.current?.(
        `silent stall: frozen at ${video.currentTime.toFixed(1)}s for ${(elapsedMs / 1000).toFixed(0)}s`
      )
    }, 1000)

    return () => window.clearInterval(id)
  }, [
    videoId,
    manifestUrl,
    scrubbingRef,
    videoRef,
    statusRef,
    isRecoveringRef,
    recoveryActiveRef,
    recoveryCountRef,
    lastRecoveryRef,
    lastProgressRef,
    recoverPlaybackRef
  ])
}
