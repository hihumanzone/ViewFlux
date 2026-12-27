import type shaka from 'shaka-player'
import { appendPlayerDebugLog } from './usePlayerDebugLogs'
import { applyTrackPreferences } from './shakaConfig'
import {
  clampResumePosition,
  classifyShakaError,
  getBufferedAheadSeconds,
  selectRecoveryTier,
  shouldTriggerStallWatchdog,
  type RecoveryBudget
} from './recoveryPolicy'
import {
  formatPlayerError,
  type AudioTrack,
  type PlayerProps,
  type VariantTrack
} from './types'

export interface ShakaRecoveryDeps {
  player: shaka.Player
  video: HTMLVideoElement
  videoId: string
  manifestUrl: string
  startPosition: number
  isDisposed: () => boolean
  scrubbingRef: React.RefObject<boolean>
  statusRef: React.RefObject<'loading' | 'ready' | 'error'>
  playingRef: React.RefObject<boolean>
  liveRef: React.RefObject<boolean>
  isOnlineRef: React.RefObject<boolean>
  recoveryBudgetRef: React.RefObject<RecoveryBudget>
  isRecoveringRef: React.RefObject<boolean>
  recoveryActiveRef: React.RefObject<boolean>
  recoverySuccessTimeRef: React.RefObject<number>
  recoveryResumePosRef: React.RefObject<number>
  recoveryGenRef: React.RefObject<number>
  lastProgressRef: React.RefObject<{ t: number; at: number }>
  lastNetworkActivityRef: React.RefObject<number>
  progressiveTriedRef: React.RefObject<boolean>
  progressiveActiveRef: React.RefObject<boolean>
  selectedHeightRef: React.RefObject<number | null>
  selectedAudioTierRef: React.RefObject<string | null>
  preferredQualityRef: React.RefObject<PlayerProps['preferredQuality']>
  initialVolumeRef: React.RefObject<number>
  initialSpeedRef: React.RefObject<number>
  preservePitchRef: React.RefObject<boolean>
  autoplayRef: React.RefObject<boolean>
  onOsdRef: React.RefObject<((text: string, icon?: string) => void) | undefined>
  pickVariant: (
    tracks: VariantTrack[],
    matches?: (t: VariantTrack) => boolean,
    rank?: (a: VariantTrack, b: VariantTrack) => number
  ) => VariantTrack | undefined
  reapplyAudioAfterLoad: () => void
  reapplyCaptionsAfterLoad: () => Promise<void>
  setVariantTracks: (tracks: VariantTrack[]) => void
  setAudioTracks: (tracks: AudioTrack[]) => void
  setDuration: (d: number) => void
  setStatus: (s: 'loading' | 'ready' | 'error') => void
  setErrorMsg: (msg: string) => void
  setErrorTitle: (title: string) => void
  setErrorCode: (code: number | undefined) => void
  setBusy: (busy: boolean) => void
  setStatusText: React.Dispatch<React.SetStateAction<string>>
  setCaptionsLoading: (loading: boolean) => void
}

export interface ShakaRecoveryController {
  backgroundHeal: (reason: string) => Promise<boolean>
  recoverPlayback: (reason: string, opts?: { skipBackgroundRetry?: boolean }) => Promise<void>
  failPermanently: (errOrReason: unknown) => void
  markNetworkActivity: () => void
  onPlayerError: (event: Event) => void
  onShakaBuffering: (event: Event) => void
  onStreamingFailure: (error: shaka.util.Error) => void
  onDownloadFailed: (event: Event) => void
  onOffline: () => void
  onOnline: () => void
  clearBufferingWatchdog: () => void
  dispose: () => void
}

/**
 * Per-player-mount recovery controller preserving all tiered healing logic:
 * - Tier 1: progress-aware buffering watchdog + offline budget pause
 * - Tier 2: silent background `player.retryStreaming()` while buffer > 3s
 * - Tier 3: bounded `player.load()` refresh with `RecoveryBudget` & position clamp
 * - Tier 4: progressive muxed fallback before permanent error surface
 */
export function createShakaRecoveryController(
  deps: ShakaRecoveryDeps
): ShakaRecoveryController {
  const {
    player,
    video,
    videoId,
    manifestUrl,
    startPosition,
    isDisposed,
    scrubbingRef,
    statusRef,
    playingRef,
    liveRef,
    isOnlineRef,
    recoveryBudgetRef,
    isRecoveringRef,
    recoveryActiveRef,
    recoverySuccessTimeRef,
    recoveryResumePosRef,
    recoveryGenRef,
    lastProgressRef,
    lastNetworkActivityRef,
    progressiveTriedRef,
    progressiveActiveRef,
    selectedHeightRef,
    selectedAudioTierRef,
    preferredQualityRef,
    initialVolumeRef,
    initialSpeedRef,
    preservePitchRef,
    autoplayRef,
    onOsdRef,
    pickVariant,
    reapplyAudioAfterLoad,
    reapplyCaptionsAfterLoad,
    setVariantTracks,
    setAudioTracks,
    setDuration,
    setStatus,
    setErrorMsg,
    setErrorTitle,
    setErrorCode,
    setBusy,
    setStatusText,
    setCaptionsLoading
  } = deps

  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let retryPending = false
  let bgHealInFlight = false
  let bufferingTimer: ReturnType<typeof setTimeout> | null = null
  let bufferingStartAt = 0

  const readBufferedAhead = (): number => {
    const ranges: [number, number][] = []
    for (let i = 0; i < video.buffered.length; i++) {
      ranges.push([video.buffered.start(i), video.buffered.end(i)])
    }
    return getBufferedAheadSeconds(ranges, video.currentTime)
  }

  const markNetworkActivity = (): void => {
    lastNetworkActivityRef.current = Date.now()
  }

  const failPermanently = (errOrReason: unknown): void => {
    if (isDisposed()) return
    recoveryGenRef.current += 1
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
    retryPending = false
    isRecoveringRef.current = false
    recoveryActiveRef.current = false
    try {
      video.pause()
    } catch {
      /* ignore */
    }
    setBusy(false)
    setStatusText('')
    const formatted = formatPlayerError(
      errOrReason || { message: 'Playback failed after multiple recovery attempts' }
    )
    setErrorTitle(formatted.title || 'Playback failed')
    setErrorMsg(
      formatted.message ||
        'Video stopped playing and could not be recovered after multiple attempts. Please check your connection or try retrying.'
    )
    setErrorCode(formatted.code)
    setStatus('error')

    const rawErr =
      errOrReason instanceof Error
        ? errOrReason.stack || errOrReason.message
        : typeof errOrReason === 'object' && errOrReason !== null
          ? JSON.stringify(errOrReason, Object.getOwnPropertyNames(errOrReason))
          : String(errOrReason)

    const reloadCount = recoveryBudgetRef.current.getReloadCount()
    appendPlayerDebugLog({
      level: 'ERROR',
      subsystem: 'RECOVERY',
      action: 'PERMANENT_FAILURE',
      message: `Playback failed permanently after ${reloadCount} reload attempt(s): ${formatted.title}`,
      trigger: String(errOrReason),
      nextStep: 'Displaying player error card with debug console and manual retry option',
      rawError: rawErr,
      data: { formattedCode: formatted.code, reloads: reloadCount, videoTime: video.currentTime }
    })
  }

  const tryProgressiveFallback = async (resumeAt: number): Promise<boolean> => {
    if (isDisposed() || liveRef.current || progressiveTriedRef.current) return false
    progressiveTriedRef.current = true
    setStatusText('DASH unavailable — switching to compatibility mode…')
    appendPlayerDebugLog({
      level: 'WARN',
      subsystem: 'RECOVERY',
      action: 'PROGRESSIVE_FALLBACK_START',
      message: 'Attempting progressive muxed stream fallback after exhausting DASH attempts',
      trigger: 'DASH recovery exhausted',
      nextStep: 'Requesting progressive muxed URL via window.api.getProgressiveUrl'
    })
    try {
      const progressiveUrl = await window.api.getProgressiveUrl(videoId)
      if (isDisposed() || !progressiveUrl) return false

      await player.unload().catch(() => undefined)
      await player.detach().catch(() => undefined)
      if (isDisposed()) return false

      const loadedOk = await new Promise<boolean>((resolve) => {
        let settled = false
        const finish = (ok: boolean): void => {
          if (settled) return
          settled = true
          window.clearTimeout(timeoutId)
          video.removeEventListener('loadedmetadata', onLoaded)
          video.removeEventListener('error', onErr)
          resolve(ok)
        }
        const onLoaded = (): void => finish(true)
        const onErr = (): void => finish(false)
        const timeoutId = window.setTimeout(() => finish(false), 18_000)
        video.addEventListener('loadedmetadata', onLoaded, { once: true })
        video.addEventListener('error', onErr, { once: true })
        video.src = progressiveUrl
        video.load()
      })

      if (isDisposed() || !loadedOk) return false

      progressiveActiveRef.current = true
      video.preservesPitch = preservePitchRef.current
      video.playbackRate = initialSpeedRef.current
      if (video.dataset.vfAudioGraph !== '1') {
        video.volume = Math.min(1, Math.max(0, initialVolumeRef.current))
      }
      const end = video.duration || 0
      const target = clampResumePosition(resumeAt, end, false)
      if (target !== undefined) {
        try {
          video.currentTime = target
        } catch {
          /* ignore seek error */
        }
      }
      if (Number.isFinite(end) && end > 0) setDuration(end)
      setVariantTracks([])
      setAudioTracks([])
      setStatus('ready')
      setBusy(false)
      setStatusText('')
      setErrorMsg('')
      setErrorTitle('')
      setErrorCode(undefined)
      lastProgressRef.current = { t: video.currentTime, at: Date.now() }
      markNetworkActivity()
      if (autoplayRef.current) {
        void video.play().catch(() => undefined)
      }
      onOsdRef.current?.('Switched to compatibility mode', 'tune')
      appendPlayerDebugLog({
        level: 'INFO',
        subsystem: 'RECOVERY',
        action: 'PROGRESSIVE_FALLBACK_ACTIVE',
        message: 'Switched playback cleanly to progressive muxed fallback stream',
        trigger: 'getProgressiveUrl succeeded',
        nextStep: 'Playing muxed stream directly on HTMLVideoElement'
      })
      return true
    } catch {
      return false
    }
  }

  const attemptFallbackOrFail = async (resumeAt: number, reason: unknown): Promise<void> => {
    if (isDisposed()) return
    const switched = await tryProgressiveFallback(resumeAt)
    if (!switched) failPermanently(reason)
  }

  const backgroundHeal = async (reason: string): Promise<boolean> => {
    if (isDisposed() || bgHealInFlight || isRecoveringRef.current || progressiveActiveRef.current) {
      return false
    }
    if (!isOnlineRef.current) return false
    if (!recoveryBudgetRef.current.canBackgroundRetry()) return false

    bgHealInFlight = true
    const attempt = recoveryBudgetRef.current.recordBackgroundRetry()
    const bufferedAhead = readBufferedAhead()
    appendPlayerDebugLog({
      level: 'INFO',
      subsystem: 'RECOVERY',
      action: 'BACKGROUND_HEAL_START',
      message: `Background stream heal (${attempt}/${recoveryBudgetRef.current.maxBackgroundRetries}) while ${bufferedAhead.toFixed(1)}s buffered: ${reason}`,
      trigger: reason,
      nextStep: 'Refreshing URL registry silently and calling player.retryStreaming()',
      data: { attempt, bufferedAhead }
    })

    try {
      await window.api.refreshManifest(videoId).catch(() => false)
      if (isDisposed() || isRecoveringRef.current) return false
      const retried = player.retryStreaming()
      if (retried) {
        markNetworkActivity()
        recoverySuccessTimeRef.current = Date.now()
        recoveryResumePosRef.current = video.currentTime
        appendPlayerDebugLog({
          level: 'INFO',
          subsystem: 'RECOVERY',
          action: 'BACKGROUND_HEAL_SUCCESS',
          message: `Background heal resumed Shaka streaming silently (${bufferedAhead.toFixed(1)}s buffer preserved)`,
          trigger: 'player.retryStreaming() returned true'
        })
        return true
      }
      return false
    } catch {
      return false
    } finally {
      bgHealInFlight = false
    }
  }

  const recoverPlayback = async (
    reason: string,
    opts: { skipBackgroundRetry?: boolean } = {}
  ): Promise<void> => {
    if (isDisposed()) return
    if (!isOnlineRef.current) {
      setStatusText('Offline — waiting for connection…')
      return
    }
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
      retryPending = false
    }
    if (isRecoveringRef.current || retryPending) {
      appendPlayerDebugLog({
        level: 'DEBUG',
        subsystem: 'RECOVERY',
        action: 'RECOVERY_DEBOUNCED',
        message: `Recovery already in progress, skipping duplicate trigger: ${reason}`,
        trigger: reason,
        nextStep: 'Awaiting completion of ongoing recovery cycle'
      })
      return
    }

    if (!opts.skipBackgroundRetry && !progressiveActiveRef.current && readBufferedAhead() > 3) {
      const healed = await backgroundHeal(reason)
      if (healed) return
    }

    if (!recoveryBudgetRef.current.canReload()) {
      await attemptFallbackOrFail(video.currentTime || startPosition, reason)
      return
    }

    const myGen = ++recoveryGenRef.current
    isRecoveringRef.current = true
    recoveryActiveRef.current = true
    const attempt = recoveryBudgetRef.current.recordReload()
    const maxAttempts = recoveryBudgetRef.current.maxReloads
    const resumeAt = video.currentTime

    const startAt = clampResumePosition(resumeAt, video.duration || 0, player.isLive() || liveRef.current)
    setBusy(true)

    const statusMsg =
      attempt === 1
        ? `Refreshing stream (attempt 1 of ${maxAttempts})…`
        : attempt === 2
          ? `Fetching fresh stream URLs (attempt 2 of ${maxAttempts})…`
          : `Reinitializing stream (attempt ${attempt} of ${maxAttempts})…`

    setStatusText(statusMsg)
    onOsdRef.current?.(`Recovering playback (${attempt}/${maxAttempts})…`, 'refresh')

    appendPlayerDebugLog({
      level: 'WARN',
      subsystem: 'RECOVERY',
      action: 'RECOVERY_START',
      message: `Initiating stream reload (attempt ${attempt}/${maxAttempts}) due to: ${reason}`,
      trigger: reason,
      nextStep: 'Requesting fresh CDN manifest from main process and reloading Shaka player',
      data: { attempt, maxAttempts, resumeAt, startAt, isLive: player.isLive() || liveRef.current }
    })

    try {
      let recoveryTimer: ReturnType<typeof setTimeout> | null = null
      const timeoutPromise = new Promise<never>((_, reject) => {
        recoveryTimer = setTimeout(() => {
          if (recoveryGenRef.current === myGen) {
            recoveryGenRef.current += 1
          }
          reject(new Error('Stream recovery timed out after 25s'))
        }, 25_000)
      })

      try {
        await Promise.race([
          (async () => {
            // Refresh manifest BEFORE detaching progressive fallback so a failed
            // refresh never leaves a blank video element.
            await window.api.refreshManifest(videoId)
            if (isDisposed() || recoveryGenRef.current !== myGen) return

            if (progressiveActiveRef.current) {
              progressiveActiveRef.current = false
              progressiveTriedRef.current = false
              video.removeAttribute('src')
              video.load()
              await player.attach(video)
              if (isDisposed() || recoveryGenRef.current !== myGen) return
            }

            const sep = manifestUrl.includes('?') ? '&' : '?'
            const reloadStartAt = player.isLive() || liveRef.current ? -2 : startAt
            await player.load(`${manifestUrl}${sep}_t=${Date.now()}`, reloadStartAt)
          })(),
          timeoutPromise
        ])
      } finally {
        if (recoveryTimer) clearTimeout(recoveryTimer)
      }
      if (isDisposed() || recoveryGenRef.current !== myGen) return

      appendPlayerDebugLog({
        level: 'INFO',
        subsystem: 'RECOVERY',
        action: 'RECOVERY_LOAD_SUCCESS',
        message: `Shaka player re-loaded fresh manifest successfully (attempt ${attempt}/${maxAttempts})`,
        trigger: 'player.load resolved',
        nextStep: 'Reapplying audio tracks, quality selections, and playhead position',
        data: { attempt, resumeAt }
      })

      const freshTracks = player.getVariantTracks()
      setVariantTracks(freshTracks)

      applyTrackPreferences(player, {
        tracks: freshTracks,
        selectedHeight: selectedHeightRef.current,
        selectedAudioTier: selectedAudioTierRef.current,
        preferredQuality: preferredQualityRef.current,
        pickVariant
      })
      reapplyAudioAfterLoad()
      await reapplyCaptionsAfterLoad()
      if (isDisposed() || recoveryGenRef.current !== myGen) return

      try {
        if (player.isLive()) {
          const seekRange = player.seekRange()
          video.currentTime = Math.max(seekRange.start, seekRange.end - 2)
        } else {
          const end = player.seekRange().end || video.duration || 0
          const clamped = clampResumePosition(resumeAt, end, false)
          if (clamped !== undefined) {
            video.currentTime = clamped
          }
        }
      } catch {
        /* keep position */
      }

      lastProgressRef.current = { t: video.currentTime, at: Date.now() }
      markNetworkActivity()
      setBusy(false)
      setStatusText('')
      setErrorMsg('')
      setErrorTitle('')
      setErrorCode(undefined)
      setStatus('ready')

      try {
        await video.play()
      } catch {
        /* user can press play */
      }

      if (
        !isDisposed() &&
        recoveryGenRef.current === myGen &&
        !player.isLive() &&
        Number.isFinite(resumeAt) &&
        resumeAt > 0.5 &&
        Math.abs(video.currentTime - resumeAt) > 3
      ) {
        try {
          video.currentTime = resumeAt
        } catch {
          /* keep playing */
        }
      }

      recoveryResumePosRef.current = video.currentTime
      recoverySuccessTimeRef.current = Date.now()
      recoveryActiveRef.current = false

      appendPlayerDebugLog({
        level: 'INFO',
        subsystem: 'RECOVERY',
        action: 'RECOVERY_SUCCESS',
        message: `Stream reload attempt ${attempt}/${maxAttempts} completed at ${video.currentTime.toFixed(2)}s`,
        trigger: 'Playback resumed',
        nextStep: 'Monitoring for sustained forward playback progress (>=5s)',
        data: { attempt, targetPosition: resumeAt, actualPosition: video.currentTime }
      })
    } catch (err) {
      recoveryActiveRef.current = false
      if (isDisposed()) return
      const rawErr = (err as Error)?.stack || String(err)
      const exhausted = !recoveryBudgetRef.current.canReload()
      const backoffMs = Math.min(6_000, 1_500 * 2 ** Math.max(0, attempt - 1))
      appendPlayerDebugLog({
        level: 'ERROR',
        subsystem: 'RECOVERY',
        action: 'RECOVERY_FAIL',
        message: `Recovery attempt ${attempt}/${maxAttempts} failed: ${(err as Error)?.message || String(err)}`,
        trigger: 'Error in recoverPlayback promise',
        nextStep: exhausted ? 'Exhausted reload budget -> fallback/fail' : `Scheduling retry in ${backoffMs}ms`,
        rawError: rawErr,
        data: { attempt, error: String(err) }
      })
      if (exhausted) {
        await attemptFallbackOrFail(resumeAt, err)
      } else {
        setStatusText(`Recovery attempt ${attempt} of ${maxAttempts} failed — retrying…`)
        retryPending = true
        if (retryTimer) clearTimeout(retryTimer)
        retryTimer = setTimeout(() => {
          retryTimer = null
          retryPending = false
          if (!isDisposed() && statusRef.current !== 'error' && isOnlineRef.current) {
            void recoverPlayback(reason, { skipBackgroundRetry: true })
          }
        }, backoffMs)
      }
    } finally {
      if (recoveryGenRef.current === myGen || !isRecoveringRef.current) {
        isRecoveringRef.current = false
      }
    }
  }

  const onPlayerError = (event: Event): void => {
    if (isDisposed()) return
    const errObj =
      (event as unknown as { detail?: unknown; error?: unknown }).detail ??
      (event as unknown as { error?: unknown }).error ??
      event
    const classified = classifyShakaError(errObj, liveRef.current)
    const detail = errObj as { message?: string; code?: number }

    if (classified.kind === 'load_interrupted') return

    if (classified.kind === 'text_nonfatal') {
      console.warn('[player] non-fatal text track error ignored to protect playback:', detail)
      appendPlayerDebugLog({
        level: 'WARN',
        subsystem: 'SHAKA',
        action: 'TEXT_TRACK_ERROR',
        message: `Subtitle track error ignored to protect playback: ${detail?.message || 'Text error'}`,
        trigger: 'shaka.Player "error" event (Category.TEXT === 2)',
        nextStep: 'Leaving video playing; resetting subtitle spinner'
      })
      onOsdRef.current?.('Subtitles unavailable', 'captions')
      setCaptionsLoading(false)
      return
    }

    const bufferedAhead = readBufferedAhead()
    const tier = selectRecoveryTier({
      classified,
      bufferedAheadSec: bufferedAhead,
      isOnline: isOnlineRef.current,
      isPlaying: !video.paused && !video.ended,
      backgroundRetriesUsed: recoveryBudgetRef.current.getBackgroundCount(),
      reloadsUsed: recoveryBudgetRef.current.getReloadCount(),
      maxBackgroundRetries: recoveryBudgetRef.current.maxBackgroundRetries,
      maxReloads: recoveryBudgetRef.current.maxReloads
    })

    const rawErr =
      typeof errObj === 'object' && errObj !== null
        ? JSON.stringify(errObj, Object.getOwnPropertyNames(errObj))
        : String(errObj)

    appendPlayerDebugLog({
      level: classified.severity < 2 ? 'WARN' : 'ERROR',
      subsystem: 'SHAKA',
      action: 'PLAYER_ERROR',
      message: `Shaka error [${classified.kind}] code=${classified.code ?? 'unknown'}${classified.httpStatus ? ` HTTP ${classified.httpStatus}` : ''}: ${detail?.message || 'Media/network failure'}`,
      trigger: 'shaka.Player "error" event',
      nextStep: `Escalator selected tier="${tier}" (bufferedAhead=${bufferedAhead.toFixed(1)}s, online=${isOnlineRef.current})`,
      rawError: rawErr,
      data: {
        kind: classified.kind,
        code: classified.code,
        httpStatus: classified.httpStatus,
        severity: classified.severity,
        category: classified.category,
        bufferedAhead,
        tier
      }
    })

    if (classified.severity < 2 && classified.kind !== 'manifest_changed') {
      if (statusRef.current === 'ready' && !playingRef.current && bufferedAhead < 1) {
        setBusy(true)
        setStatusText('Buffering…')
      }
      return
    }

    if (!isOnlineRef.current) {
      setStatusText('Offline — waiting for connection…')
      return
    }

    if (tier === 'ignore') return
    if (tier === 'fallback_or_fail') {
      void attemptFallbackOrFail(video.currentTime || startPosition, errObj)
      return
    }
    if (tier === 'background_retry') {
      void backgroundHeal(`${classified.kind} (${classified.httpStatus ?? classified.code ?? 'err'})`)
      return
    }
    if (isRecoveringRef.current || recoveryActiveRef.current) return
    void recoverPlayback(
      `${classified.kind} (${classified.httpStatus ?? classified.code ?? 'err'})`,
      { skipBackgroundRetry: classified.skipBackgroundRetry }
    )
  }

  const clearBufferingWatchdog = (): void => {
    if (bufferingTimer) {
      clearTimeout(bufferingTimer)
      bufferingTimer = null
    }
    bufferingStartAt = 0
  }

  const scheduleBufferingCheck = (): void => {
    if (bufferingTimer) clearTimeout(bufferingTimer)
    if (isDisposed() || scrubbingRef.current || isRecoveringRef.current || recoveryActiveRef.current) return
    if (!bufferingStartAt) bufferingStartAt = Date.now()
    bufferingTimer = setTimeout(() => {
      bufferingTimer = null
      if (isDisposed() || scrubbingRef.current || isRecoveringRef.current || recoveryActiveRef.current) return
      const now = Date.now()
      const elapsedMs = now - bufferingStartAt
      const elapsedNetMs = now - lastNetworkActivityRef.current
      const shouldFire = shouldTriggerStallWatchdog({
        kind: 'buffering',
        paused: video.paused,
        ended: video.ended,
        scrubbing: scrubbingRef.current,
        isOnline: isOnlineRef.current,
        isRecovering: isRecoveringRef.current || recoveryActiveRef.current,
        elapsedMs,
        elapsedSinceNetworkActivityMs: elapsedNetMs,
        isLive: liveRef.current
      })
      if (!shouldFire) {
        if (isOnlineRef.current && elapsedMs >= 6_000) {
          setStatusText('Slow connection — still loading…')
        } else if (!isOnlineRef.current) {
          setStatusText('Offline — waiting for connection…')
        }
        scheduleBufferingCheck()
        return
      }
      if (!recoveryBudgetRef.current.canReload()) {
        void attemptFallbackOrFail(video.currentTime || startPosition, 'buffering stall after recovery attempts exhausted')
        return
      }
      appendPlayerDebugLog({
        level: 'WARN',
        subsystem: 'WATCHDOG',
        action: 'BUFFERING_STALL',
        message: `Buffering stall watchdog fired after ${(elapsedMs / 1000).toFixed(1)}s (no network bytes for ${(elapsedNetMs / 1000).toFixed(1)}s)`,
        trigger: 'Progress-aware buffering watchdog',
        nextStep: 'Invoking tiered stream recovery'
      })
      void recoverPlayback('buffering stall')
    }, 2_000)
  }

  const onShakaBuffering = (event: Event): void => {
    const isBuffering = (event as unknown as { buffering?: boolean }).buffering ?? false
    if (isDisposed() || statusRef.current !== 'ready') return
    appendPlayerDebugLog({
      level: 'DEBUG',
      subsystem: 'SHAKA',
      action: isBuffering ? 'BUFFERING_START' : 'BUFFERING_END',
      message: isBuffering ? 'Shaka player entered buffering state' : 'Shaka player exited buffering state',
      trigger: 'shaka.Player "buffering" event',
      nextStep: isBuffering ? 'Arming progress-aware buffering watchdog' : 'Clearing buffering watchdog'
    })
    if (isBuffering) {
      setBusy(true)
      setStatusText((prev) =>
        prev === '' || prev === 'Buffering…'
          ? isOnlineRef.current
            ? 'Buffering…'
            : 'Offline — waiting for connection…'
          : prev
      )
      scheduleBufferingCheck()
    } else {
      clearBufferingWatchdog()
      if (!scrubbingRef.current) {
        setBusy(false)
        setStatusText('')
      }
    }
  }

  const onOffline = (): void => {
    isOnlineRef.current = false
    if (isDisposed()) return
    appendPlayerDebugLog({
      level: 'WARN',
      subsystem: 'MEDIA',
      action: 'NETWORK_OFFLINE',
      message: 'Network went offline — pausing recovery budget while buffered media plays',
      trigger: 'window offline event'
    })
    setStatusText((prev) => (readBufferedAhead() > 2 ? prev : 'Offline — waiting for connection…'))
  }

  const onOnline = (): void => {
    isOnlineRef.current = true
    if (isDisposed()) return
    markNetworkActivity()
    lastProgressRef.current = { t: video.currentTime, at: Date.now() }
    appendPlayerDebugLog({
      level: 'INFO',
      subsystem: 'MEDIA',
      action: 'NETWORK_ONLINE',
      message: 'Network connection restored — resuming stream prefetching',
      trigger: 'window online event',
      data: { status: statusRef.current, bufferedAhead: readBufferedAhead() }
    })
    if (statusRef.current === 'error') {
      recoveryBudgetRef.current.reset()
      void recoverPlayback('connection restored', { skipBackgroundRetry: true })
    } else if (!progressiveActiveRef.current) {
      const retried = player.retryStreaming()
      if (!retried && readBufferedAhead() < 2) {
        void recoverPlayback('connection restored')
      }
    }
  }

  const onStreamingFailure = (error: shaka.util.Error): void => {
    if (isDisposed() || !isOnlineRef.current) return
    const classified = classifyShakaError(error, liveRef.current)
    if (classified.kind === 'load_interrupted' || classified.kind === 'text_nonfatal') return
    const bufferedAhead = readBufferedAhead()
    appendPlayerDebugLog({
      level: 'WARN',
      subsystem: 'SHAKA',
      action: 'STREAMING_FAILURE_CALLBACK',
      message: `Shaka streaming.failureCallback invoked [${classified.kind}] (bufferedAhead=${bufferedAhead.toFixed(1)}s)`,
      trigger: 'Shaka StreamingEngine failureCallback',
      data: { kind: classified.kind, code: classified.code, httpStatus: classified.httpStatus, bufferedAhead }
    })
    if (bufferedAhead > 3 && !classified.skipBackgroundRetry && recoveryBudgetRef.current.canBackgroundRetry()) {
      void backgroundHeal(`failureCallback ${classified.kind}`)
    }
  }

  // Intercept non-2xx dead-URL failures (`409 manifest-changed`, `403`, `410`)
  // on the FIRST failed attempt instead of waiting through Shaka's 4× backoff.
  // If we still have healthy buffered content ahead on a 403/410, heal silently
  // in the background instead of tearing down Shaka or pausing playback.
  const onDownloadFailed = (event: Event): void => {
    if (isDisposed() || !isOnlineRef.current) return
    const errObj = (event as unknown as { error?: unknown }).error
    if (!errObj) return
    const classified = classifyShakaError(errObj, liveRef.current)
    if (classified.kind !== 'manifest_changed' && classified.kind !== 'auth_or_expired') {
      return
    }
    if (isRecoveringRef.current || recoveryActiveRef.current) return
    const bufferedAhead = readBufferedAhead()
    if (
      classified.kind === 'auth_or_expired' &&
      bufferedAhead > 3 &&
      !progressiveActiveRef.current &&
      recoveryBudgetRef.current.canBackgroundRetry()
    ) {
      appendPlayerDebugLog({
        level: 'WARN',
        subsystem: 'RECOVERY',
        action: 'FAST_BACKGROUND_HEAL',
        message: `Intercepted ${classified.kind} (HTTP ${classified.httpStatus ?? '?'}) with ${bufferedAhead.toFixed(1)}s buffered — healing silently in background`,
        trigger: 'shaka.Player "downloadfailed" event',
        nextStep: 'Preserving buffer and refreshing stream URLs quietly'
      })
      void backgroundHeal(`${classified.kind} (HTTP ${classified.httpStatus ?? '?'})`)
      return
    }
    appendPlayerDebugLog({
      level: 'WARN',
      subsystem: 'RECOVERY',
      action: 'FAST_SHORT_CIRCUIT',
      message: `Intercepted ${classified.kind} (HTTP ${classified.httpStatus ?? '?'}) on first attempt — skipping dead-URL retries`,
      trigger: 'shaka.Player "downloadfailed" event',
      nextStep: 'Reloading fresh manifest while preserving playback position'
    })
    void recoverPlayback(`${classified.kind} (HTTP ${classified.httpStatus ?? '?'})`, {
      skipBackgroundRetry: true
    })
  }

  const dispose = (): void => {
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
    clearBufferingWatchdog()
  }

  return {
    backgroundHeal,
    recoverPlayback,
    failPermanently,
    markNetworkActivity,
    onPlayerError,
    onShakaBuffering,
    onStreamingFailure,
    onDownloadFailed,
    onOffline,
    onOnline,
    clearBufferingWatchdog,
    dispose
  }
}
