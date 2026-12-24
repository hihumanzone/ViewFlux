import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import shaka from 'shaka-player'
import { appendPlayerDebugLog } from './usePlayerDebugLogs'
import {
  buildLiveStreamingConfig,
  buildShakaPlayerConfig,
  createProxyRequestFilter,
  createRangeResponseFilter,
  resolveOriginalTrack
} from './shakaConfig'
import { createShakaRecoveryController } from './shakaRecovery'
import { useMediaClock } from './useMediaClock'
import { usePlaybackWatchdog } from './usePlaybackWatchdog'
import { useSeekController } from './useSeekController'
import { useShakaTracks } from './useShakaTracks'
import { RecoveryBudget } from './recoveryPolicy'
import {
  audioCode,
  normLang,
  type PlayerProps,
  type StreamStatsSnapshot,
  type VariantTrack
} from './types'

export interface UseShakaPlayerProps {
  videoRef: React.RefObject<HTMLVideoElement | null>
  /**
   * The player root element. Shaka needs it to build a `UITextDisplayer`, which
   * renders captions as real DOM that CSS can position and style.
   */
  containerRef: React.RefObject<HTMLDivElement | null>
  videoId: string
  manifestUrl: string
  startPosition: number
  autoplay: boolean
  /**
   * Hint from the main process (`basic_info.is_live`). Parse-time live settings
   * must be applied before `load()`; Shaka becomes authoritative afterwards.
   */
  isLive: boolean
  preferredQuality: PlayerProps['preferredQuality']
  alwaysShowCaptions: boolean
  defaultAudioLanguage: string | null
  captions: PlayerProps['captions']
  initialVolume: number
  safeInitialSpeed: number
  preservePitch: boolean
  scrubbingRef: React.RefObject<boolean>
  loop?: boolean
  onTimeUpdate: (position: number, duration: number) => void
  onEnded: () => void
  maybeSkip: (time: number) => void
  onCaptionsToggle?: (visible: boolean) => void
  onOsd?: (text: string, icon?: string) => void
}

/** How far behind the live edge we still count as "live" for the UI. */
const LIVE_EDGE_TOLERANCE = 8

export function useShakaPlayer({
  videoRef,
  containerRef,
  videoId,
  manifestUrl,
  startPosition,
  autoplay,
  isLive,
  preferredQuality,
  alwaysShowCaptions,
  defaultAudioLanguage,
  captions,
  initialVolume,
  safeInitialSpeed,
  preservePitch,
  scrubbingRef,
  loop,
  onTimeUpdate,
  onEnded,
  maybeSkip,
  onCaptionsToggle,
  onOsd
}: UseShakaPlayerProps) {
  const playerRef = useRef<shaka.Player | null>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [errorMsg, setErrorMsg] = useState('')
  const [errorTitle, setErrorTitle] = useState('')
  const [errorCode, setErrorCode] = useState<number | undefined>(undefined)
  const [busy, setBusy] = useState(true)
  const [statusText, setStatusText] = useState('Loading video…')
  const [playing, setPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [buffered, setBuffered] = useState<[number, number][]>([])
  /** Authoritative liveness, as reported by Shaka after the manifest loads. */
  const [live, setLive] = useState(false)
  /** DVR window `[start, end]`, in presentation time. `null` until live. */
  const [liveWindow, setLiveWindow] = useState<{ start: number; end: number } | null>(null)

  const statusRef = useRef(status)
  statusRef.current = status
  const playingRef = useRef(playing)
  playingRef.current = playing
  const liveRef = useRef(false)
  liveRef.current = live
  const recoveryBudgetRef = useRef(new RecoveryBudget(3, 3, 120_000))
  const isRecoveringRef = useRef(false)
  const recoveryActiveRef = useRef(false)
  const recoverySuccessTimeRef = useRef(0)
  const recoveryResumePosRef = useRef(0)
  const recoveryGenRef = useRef(0)
  const lastProgressRef = useRef({ t: 0, at: Date.now() })
  const lastNetworkActivityRef = useRef(Date.now())
  const isOnlineRef = useRef(typeof navigator !== 'undefined' ? navigator.onLine : true)
  const progressiveTriedRef = useRef(false)
  const progressiveActiveRef = useRef(false)
  const lastReportRef = useRef(0)
  const lastDurationRef = useRef(0)

  const recoverPlaybackRef = useRef<
    ((reason: string, opts?: { skipBackgroundRetry?: boolean }) => Promise<void>) | null
  >(null)
  const backgroundHealRef = useRef<((reason: string) => Promise<boolean>) | null>(null)

  const preferredQualityRef = useRef(preferredQuality)
  preferredQualityRef.current = preferredQuality
  const initialVolumeRef = useRef(initialVolume)
  initialVolumeRef.current = initialVolume
  const initialSpeedRef = useRef(safeInitialSpeed)
  initialSpeedRef.current = safeInitialSpeed
  const preservePitchRef = useRef(preservePitch)
  preservePitchRef.current = preservePitch
  const autoplayRef = useRef(autoplay)
  autoplayRef.current = autoplay
  const alwaysShowCaptionsRef = useRef(alwaysShowCaptions)
  alwaysShowCaptionsRef.current = alwaysShowCaptions
  const onOsdRef = useRef(onOsd)
  onOsdRef.current = onOsd
  const onTimeUpdateRef = useRef(onTimeUpdate)
  onTimeUpdateRef.current = onTimeUpdate
  const onEndedRef = useRef(onEnded)
  onEndedRef.current = onEnded
  const loopRef = useRef(loop)
  loopRef.current = loop

  const tracks = useShakaTracks({
    playerRef,
    liveRef,
    defaultAudioLanguage,
    captions,
    onCaptionsToggle,
    onOsd
  })

  const {
    togglePlay,
    seekTo,
    seekBy,
    goToLive
  } = useSeekController({
    videoRef,
    playerRef,
    liveRef,
    lastProgressRef,
    setCurrentTime,
    onOsd
  })

  const dismissError = useCallback(() => {
    recoveryBudgetRef.current.reset()
    setStatus('ready')
    setErrorMsg('')
    setErrorTitle('')
    setErrorCode(undefined)
    setBusy(false)
    setStatusText('')
  }, [])

  const retryPlayback = useCallback(async (): Promise<void> => {
    appendPlayerDebugLog({
      level: 'INFO',
      subsystem: 'RECOVERY',
      action: 'USER_RETRY',
      message: 'User initiated manual playback retry',
      trigger: 'User clicked Retry button',
      nextStep: 'Resetting recovery budget and invoking recoverPlayback("user retry")'
    })
    recoveryBudgetRef.current.reset()
    recoverySuccessTimeRef.current = 0
    recoveryResumePosRef.current = 0
    recoveryActiveRef.current = false
    isRecoveringRef.current = false
    progressiveTriedRef.current = false
    progressiveActiveRef.current = false
    setErrorMsg('')
    setErrorTitle('')
    setErrorCode(undefined)
    setStatus('loading')
    setStatusText('Reconnecting to stream…')
    setBusy(true)
    if (recoverPlaybackRef.current) {
      await recoverPlaybackRef.current('user retry', { skipBackgroundRetry: true })
    }
  }, [])

  const {
    applyAudioSelection,
    reapplyAudioAfterLoad,
    reapplyCaptionsAfterLoad,
    reconcileAudioSelection,
    pickVariant,
    resetTracksForNewVideo,
    setVariantTracks,
    setAudioTracks,
    setSelectedHeight,
    setActiveTextId,
    setTextVisible,
    setCaptionsLoading,
    selectedHeightRef,
    selectedAudioTierRef,
    audioLangRef,
    defaultLangRef,
    activeTextLangRef,
    repinAttemptsRef
  } = tracks

  // Shaka lifecycle
  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    let disposed = false

    resetTracksForNewVideo()
    progressiveTriedRef.current = false
    progressiveActiveRef.current = false

    if (!shaka.Player.isBrowserSupported()) {
      setStatus('error')
      setErrorMsg('This system does not support the required media playback APIs.')
      return
    }

    const player = new shaka.Player()
    playerRef.current = player
    if (containerRef.current) {
      player.setVideoContainer(containerRef.current)
    }

    const recovery = createShakaRecoveryController({
      player,
      video,
      videoId,
      manifestUrl,
      startPosition,
      isDisposed: () => disposed,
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
    })
    backgroundHealRef.current = recovery.backgroundHeal
    recoverPlaybackRef.current = recovery.recoverPlayback

    player.addEventListener('error', recovery.onPlayerError)
    player.addEventListener('buffering', recovery.onShakaBuffering)
    video.addEventListener('playing', recovery.clearBufferingWatchdog)
    video.addEventListener('pause', recovery.clearBufferingWatchdog)
    window.addEventListener('offline', recovery.onOffline)
    window.addEventListener('online', recovery.onOnline)

    const onAudioMaybeChanged = (): void => {
      if (!disposed) reconcileAudioSelection()
    }
    const onAdaptation = (): void => {
      recovery.markNetworkActivity()
      appendPlayerDebugLog({
        level: 'DEBUG',
        subsystem: 'SHAKA',
        action: 'ADAPTATION',
        message: 'Shaka ABR adaptation triggered (active rendition adjusted)',
        trigger: 'shaka.Player "adaptation" event',
        nextStep: 'Reconciling audio language selection'
      })
      if (!disposed) reconcileAudioSelection()
    }
    player.addEventListener('audiotrackschanged', onAudioMaybeChanged)
    player.addEventListener('adaptation', onAdaptation)

    const config = buildShakaPlayerConfig(isLive, defaultLangRef.current, recovery.onStreamingFailure)

    let proxyBase = ''
    try {
      proxyBase = new URL(manifestUrl).origin
    } catch {
      /* ignore */
    }

    const requestFilter = createProxyRequestFilter(proxyBase)
    player.getNetworkingEngine()?.registerRequestFilter(requestFilter)
    player.addEventListener('downloadheadersreceived', recovery.markNetworkActivity)
    player.addEventListener('downloadcompleted', recovery.markNetworkActivity)
    player.addEventListener('downloadfailed', recovery.onDownloadFailed)

    const responseFilter = createRangeResponseFilter({
      onNetworkActivity: recovery.markNetworkActivity
    })
    player.getNetworkingEngine()?.registerResponseFilter(responseFilter)

    void (async () => {
      try {
        appendPlayerDebugLog({
          level: 'INFO',
          subsystem: 'SHAKA',
          action: 'INIT_ATTACH',
          message: `Attaching Shaka player to video element for videoId: ${videoId}`,
          trigger: 'useShakaPlayer mount',
          nextStep: 'Configuring streaming parameters and calling player.load()'
        })
        const mountStartAt =
          !isLive && Number.isFinite(startPosition) && startPosition > 0.5
            ? startPosition
            : isLive
              ? -2
              : undefined
        await player.attach(video)
        player.configure(config)
        appendPlayerDebugLog({
          level: 'INFO',
          subsystem: 'MANIFEST',
          action: 'LOAD_START',
          message: `Calling player.load("${manifestUrl}", startAt=${mountStartAt ?? 'default'})`,
          trigger: 'Initial stream load execution',
          nextStep: 'Shaka parsing DASH MPD / HLS playlist and initializing SourceBuffers',
          data: { manifestUrl, mountStartAt, isLive }
        })
        await player.load(manifestUrl, mountStartAt)
        if (disposed) return

        const isLiveStream = player.isLive()
        if (isLiveStream !== liveRef.current) {
          liveRef.current = isLiveStream
          setLive(isLiveStream)
        }
        if (isLiveStream && !isLive) {
          player.configure({ streaming: buildLiveStreamingConfig() } as unknown as shaka.extern.PlayerConfiguration)
        }

        const loadedTracks = player.getVariantTracks()
        setVariantTracks(loadedTracks)

        const audio = player.getAudioTracks()
        setAudioTracks(audio)
        if (audio.length > 0) {
          const original = resolveOriginalTrack(audio, defaultLangRef.current)
          if (original) {
            repinAttemptsRef.current = 0
            applyAudioSelection(normLang(audioCode(original)))
          }
        }

        await reapplyCaptionsAfterLoad()
        if (disposed) return

        if (alwaysShowCaptionsRef.current && player.getTextTracks().length > 0) {
          const first = player.getTextTracks()[0]
          player.selectTextTrack(first)
          setActiveTextId(first.id)
          setTextVisible(true)
          activeTextLangRef.current = first.language
        }

        video.preservesPitch = preservePitchRef.current
        video.playbackRate = initialSpeedRef.current
        if (video.dataset.vfAudioGraph !== '1') {
          video.volume = Math.min(1, Math.max(0, initialVolumeRef.current))
        }

        const dur = video.duration
        if (isLiveStream) {
          setDuration(0)
        } else if (Number.isFinite(dur) && dur > 0) {
          setDuration(dur)
        }

        const pinQuality = (best: VariantTrack | undefined): void => {
          if (!best) return
          player.configure({ abr: { enabled: false } } as unknown as shaka.extern.PlayerConfiguration)
          player.selectVariantTrack(best, true)
          setSelectedHeight(best.height)
          repinAttemptsRef.current = 0
          applyAudioSelection(audioLangRef.current)
        }

        if (preferredQualityRef.current === 'max') {
          pinQuality(
            pickVariant(
              loadedTracks.filter((t) => t.height != null),
              undefined,
              (a, b) => (b.height ?? 0) - (a.height ?? 0) || b.bandwidth - a.bandwidth
            )
          )
        } else if (
          preferredQualityRef.current !== 'auto' &&
          loadedTracks.some((t) => t.height === Number(preferredQualityRef.current))
        ) {
          pinQuality(
            pickVariant(loadedTracks, (t) => t.height === Number(preferredQualityRef.current))
          )
        }

        if (isLiveStream) {
          const range = player.seekRange()
          const liveEdge = Math.max(range.start, range.end - 2)
          if (Math.abs(video.currentTime - liveEdge) > 2) {
            try {
              video.currentTime = liveEdge
            } catch {
              /* inside window */
            }
          }
          setCurrentTime(liveEdge)
          setLiveWindow(range)
        } else if (
          startPosition > 0.5 &&
          (!dur || (startPosition < dur - 5 && startPosition / dur < 0.95))
        ) {
          setCurrentTime(startPosition)
          if (Math.abs(video.currentTime - startPosition) > 2) {
            try {
              video.currentTime = startPosition
            } catch {
              /* keep */
            }
          }
        }

        setStatus('ready')
        setBusy(false)
        setStatusText('')
        lastProgressRef.current = { t: video.currentTime, at: Date.now() }
        recovery.markNetworkActivity()
        if (autoplayRef.current) {
          try {
            await video.play()
          } catch {
            /* autoplay rejected */
          }
        }
      } catch (err) {
        if (disposed) return
        const rawErr = (err as Error)?.stack || String(err)
        appendPlayerDebugLog({
          level: 'ERROR',
          subsystem: 'SHAKA',
          action: 'INIT_LOAD_FAILED',
          message: `Initial player.load failed: ${(err as Error)?.message || String(err)}`,
          trigger: 'player.load rejected',
          nextStep: 'Triggering automatic recoverPlayback("initial load failed")',
          rawError: rawErr,
          data: { manifestUrl, error: String(err) }
        })
        console.warn('[player] initial stream load failed, initiating automatic recovery:', err)
        void recovery.recoverPlayback('initial load failed')
      }
    })()

    return () => {
      disposed = true
      recoveryGenRef.current += 1
      recovery.dispose()
      window.removeEventListener('offline', recovery.onOffline)
      window.removeEventListener('online', recovery.onOnline)
      video.removeEventListener('playing', recovery.clearBufferingWatchdog)
      video.removeEventListener('pause', recovery.clearBufferingWatchdog)
      recoverPlaybackRef.current = null
      backgroundHealRef.current = null
      player.removeEventListener('error', recovery.onPlayerError)
      player.removeEventListener('buffering', recovery.onShakaBuffering)
      player.removeEventListener('audiotrackschanged', onAudioMaybeChanged)
      player.removeEventListener('adaptation', onAdaptation)
      player.removeEventListener('downloadheadersreceived', recovery.markNetworkActivity)
      player.removeEventListener('downloadcompleted', recovery.markNetworkActivity)
      player.removeEventListener('downloadfailed', recovery.onDownloadFailed)
      player.getNetworkingEngine()?.unregisterRequestFilter(requestFilter)
      player.getNetworkingEngine()?.unregisterResponseFilter(responseFilter)
      if (progressiveActiveRef.current) {
        try {
          video.pause()
          video.removeAttribute('src')
          video.load()
        } catch {
          /* ignore */
        }
        progressiveActiveRef.current = false
      }
      playerRef.current = null
      void player.destroy().catch(() => undefined)
    }
  }, [
    containerRef,
    videoId,
    manifestUrl,
    applyAudioSelection,
    reapplyAudioAfterLoad,
    reconcileAudioSelection,
    reapplyCaptionsAfterLoad,
    pickVariant,
    resetTracksForNewVideo,
    setActiveTextId,
    setAudioTracks,
    setCaptionsLoading,
    setSelectedHeight,
    setTextVisible,
    setVariantTracks,
    selectedHeightRef,
    selectedAudioTierRef,
    audioLangRef,
    defaultLangRef,
    activeTextLangRef,
    repinAttemptsRef,
    scrubbingRef,
    videoRef
  ])

  const handleSlowConnection = useCallback((active: boolean) => {
    setStatusText((prev) => {
      if (active && (prev === '' || prev === 'Buffering…' || prev === 'Slow connection — still loading…')) {
        return 'Slow connection — still loading…'
      }
      if (!active && prev === 'Slow connection — still loading…') {
        return ''
      }
      return prev
    })
  }, [])

  usePlaybackWatchdog({
    videoRef,
    scrubbingRef,
    videoId,
    manifestUrl,
    isLiveRef: liveRef,
    statusRef,
    isRecoveringRef,
    recoveryActiveRef,
    recoveryBudgetRef,
    lastProgressRef,
    lastNetworkActivityRef,
    isOnlineRef,
    onSlowConnection: handleSlowConnection,
    recoverPlaybackRef
  })

  useMediaClock({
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
  })

  const getStreamStats = useCallback((): StreamStatsSnapshot => {
    const player = playerRef.current
    const video = videoRef.current
    const activeVariant = player?.getVariantTracks().find((t) => t.active)
    const shakaStats = player?.getStats()
    let bufferedAheadSec = 0
    if (video) {
      const t = video.currentTime
      for (let i = 0; i < video.buffered.length; i++) {
        const s = video.buffered.start(i)
        const e = video.buffered.end(i)
        if (t >= s - 0.1 && t <= e) {
          bufferedAheadSec = Math.max(bufferedAheadSec, e - t)
        }
      }
    }
    const quality = video?.getVideoPlaybackQuality?.()
    const resolution =
      activeVariant?.width && activeVariant?.height
        ? `${activeVariant.width}×${activeVariant.height}`
        : video?.videoWidth && video?.videoHeight
          ? `${video.videoWidth}×${video.videoHeight}`
          : null

    return {
      mode: progressiveActiveRef.current
        ? 'Progressive Fallback'
        : player
          ? 'DASH'
          : 'Unknown',
      resolution,
      videoCodec: activeVariant?.videoCodec ?? null,
      audioCodec: activeVariant?.audioCodec ?? null,
      estimatedBandwidthKbps:
        shakaStats?.estimatedBandwidth && Number.isFinite(shakaStats.estimatedBandwidth)
          ? Math.round(shakaStats.estimatedBandwidth / 1000)
          : null,
      bufferedAheadSec: Number(bufferedAheadSec.toFixed(1)),
      droppedFrames: quality?.droppedVideoFrames ?? shakaStats?.droppedFrames ?? 0,
      decodedFrames: quality?.totalVideoFrames ?? shakaStats?.decodedFrames ?? 0
    }
  }, [videoRef])

  const behindLive = live && liveWindow ? Math.max(0, liveWindow.end - currentTime) : 0

  return useMemo(
    () => ({
      playerRef,
      status,
      errorMsg,
      errorTitle,
      errorCode,
      dismissError,
      retryPlayback,
      busy,
      statusText,
      playing,
      currentTime,
      duration,
      buffered,
      live,
      liveWindow,
      behindLive,
      atLiveEdge: live && behindLive <= LIVE_EDGE_TOLERANCE,
      goToLive,
      variantTracks: tracks.variantTracks,
      selectedHeight: tracks.selectedHeight,
      selectedAudioTier: tracks.selectedAudioTier,
      audioTracks: tracks.audioTracks,
      selectedAudioLang: tracks.selectedAudioLang,
      textTracks: tracks.textTracks,
      activeTextId: tracks.activeTextId,
      textVisible: tracks.textVisible,
      activeTranslationLang: tracks.activeTranslationLang,
      captionsLoading: tracks.captionsLoading,
      audioLanguages: tracks.audioLanguages,
      audioTiers: tracks.audioTiers,
      levelHeights: tracks.levelHeights,
      isOriginalLanguage: tracks.isOriginalLanguage,
      selectStream: tracks.selectStream,
      selectHeight: tracks.selectHeight,
      selectAudioTier: tracks.selectAudioTier,
      selectAudio: tracks.selectAudio,
      selectCaption: tracks.selectCaption,
      translateCaption: tracks.translateCaption,
      togglePlay,
      toggleCaptions: tracks.toggleCaptions,
      seekTo,
      seekBy,
      getStreamStats
    }),
    [
      status,
      errorMsg,
      errorTitle,
      errorCode,
      dismissError,
      retryPlayback,
      busy,
      statusText,
      playing,
      currentTime,
      duration,
      buffered,
      live,
      liveWindow,
      behindLive,
      goToLive,
      tracks,
      togglePlay,
      seekTo,
      seekBy,
      getStreamStats
    ]
  )
}
