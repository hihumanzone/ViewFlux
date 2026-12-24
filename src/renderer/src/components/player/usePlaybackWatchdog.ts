import { useEffect, type MutableRefObject, type RefObject } from 'react'
import { appendPlayerDebugLog } from './usePlayerDebugLogs'
import { shouldTriggerPlayheadWatchdog, type RecoveryBudget } from './recoveryPolicy'

export interface UsePlaybackWatchdogProps {
  videoRef: RefObject<HTMLVideoElement | null>
  scrubbingRef: RefObject<boolean>
  videoId: string
  manifestUrl: string
  isLiveRef: MutableRefObject<boolean>
  statusRef: MutableRefObject<'loading' | 'ready' | 'error'>
  isRecoveringRef: MutableRefObject<boolean>
  recoveryActiveRef: MutableRefObject<boolean>
  recoveryBudgetRef: MutableRefObject<RecoveryBudget>
  lastProgressRef: MutableRefObject<{ t: number; at: number }>
  lastNetworkActivityRef: MutableRefObject<number>
  isOnlineRef: MutableRefObject<boolean>
  onSlowConnection?: (active: boolean) => void
  recoverPlaybackRef: MutableRefObject<((reason: string, opts?: { skipBackgroundRetry?: boolean }) => Promise<void>) | null>
}

/**
 * Monitors active playback progress every second using progress-aware rules:
 * - Patient on slow connections while bytes are still arriving (shows a calm
 *   "Slow connection — still loading…" hint instead of aborting).
 * - Paused while offline (never burns the retry budget).
 * - Triggers recovery only when the playhead genuinely stalls past thresholds.
 */
export function usePlaybackWatchdog({
  videoRef,
  scrubbingRef,
  videoId,
  manifestUrl,
  isLiveRef,
  statusRef,
  isRecoveringRef,
  recoveryActiveRef,
  recoveryBudgetRef,
  lastProgressRef,
  lastNetworkActivityRef,
  isOnlineRef,
  onSlowConnection,
  recoverPlaybackRef
}: UsePlaybackWatchdogProps): void {
  useEffect(() => {
    let lastSlowNotice = false
    const setSlow = (next: boolean): void => {
      if (next !== lastSlowNotice) {
        lastSlowNotice = next
        onSlowConnection?.(next)
      }
    }

    const id = window.setInterval(() => {
      const video = videoRef.current
      if (!video || statusRef.current !== 'ready') {
        setSlow(false)
        return
      }
      if (document.hidden || scrubbingRef.current || video.paused || video.ended) {
        lastProgressRef.current = { t: video.currentTime, at: Date.now() }
        setSlow(false)
        return
      }

      const now = Date.now()
      const lp = lastProgressRef.current
      if (Math.abs(video.currentTime - lp.t) > 0.15) {
        lastProgressRef.current = { t: video.currentTime, at: now }
        setSlow(false)
        return
      }

      const budget = recoveryBudgetRef.current
      const decision = shouldTriggerPlayheadWatchdog({
        status: statusRef.current,
        paused: video.paused,
        ended: video.ended,
        seeking: video.seeking,
        hidden: document.hidden,
        scrubbing: scrubbingRef.current,
        isOnline: isOnlineRef.current,
        isRecovering: isRecoveringRef.current || recoveryActiveRef.current,
        reloadsExhausted: !budget.canReload(now),
        elapsedSinceProgressMs: now - lp.at,
        elapsedSinceNetworkActivityMs: now - lastNetworkActivityRef.current,
        elapsedSinceLastRecoveryMs: now - budget.getLastRecoveryAt(),
        cooldownMs: budget.getCooldownMs(now),
        isLive: isLiveRef.current
      })

      setSlow(decision.slowNotice)
      if (!decision.trigger || !decision.reason) return

      appendPlayerDebugLog({
        level: 'WARN',
        subsystem: 'WATCHDOG',
        action: 'SILENT_STALL',
        message: decision.reason,
        trigger: 'Progress-aware playhead watchdog (1000ms)',
        nextStep: 'Invoking tiered stream recovery',
        data: {
          currentTime: video.currentTime,
          elapsedSinceProgressMs: now - lp.at,
          elapsedSinceNetworkActivityMs: now - lastNetworkActivityRef.current,
          paused: video.paused,
          readyState: video.readyState,
          isOnline: isOnlineRef.current
        }
      })
      void recoverPlaybackRef.current?.(decision.reason)
    }, 1000)

    return () => {
      window.clearInterval(id)
      setSlow(false)
    }
  }, [
    videoId,
    manifestUrl,
    scrubbingRef,
    videoRef,
    isLiveRef,
    statusRef,
    isRecoveringRef,
    recoveryActiveRef,
    recoveryBudgetRef,
    lastProgressRef,
    lastNetworkActivityRef,
    isOnlineRef,
    onSlowConnection,
    recoverPlaybackRef
  ])
}
