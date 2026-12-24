import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import shaka from 'shaka-player'
import { languageName } from '../../../../shared/media'
import { appendPlayerDebugLog } from './usePlayerDebugLogs'
import {
  applyTrackPreferences,
  audioCodeOf,
  buildLiveStreamingConfig,
  buildShakaPlayerConfig,
  createProxyRequestFilter,
  createRangeResponseFilter,
  resolveOriginalTrack
} from './shakaConfig'
import { usePlaybackWatchdog } from './usePlaybackWatchdog'
import {
  PROACTIVE_PRELOAD_WARN_SEC,
  RecoveryBudget,
  clampResumePosition,
  classifyShakaError,
  getBufferedAheadSeconds,
  selectRecoveryTier,
  shouldTriggerStallWatchdog
} from './recoveryPolicy'
import {
  audioCode,
  formatPlayerError,
  normLang,
  sameLanguage,
  type AudioTrack,
  type PlayerProps,
  type StreamStatsSnapshot,
  type TextTrack,
  type VariantTrack
} from './types'

export interface UseShakaPlayerProps {
  videoRef: React.RefObject<HTMLVideoElement | null>
  /**
   * The player root element. Shaka needs it to build a `UITextDisplayer`, which
   * is what makes captions real DOM we can position and style.
   */
  containerRef: React.RefObject<HTMLDivElement | null>
  videoId: string
  manifestUrl: string
  startPosition: number
  autoplay: boolean
  /**
   * Hint from the main process (`basic_info.is_live`). Manifest-level live
   * settings (presentation delay, `hls.sequenceMode`, `disableText`) are only
   * read while the manifest is being parsed, so they have to be configured
   * *before* `load()` — which means we cannot wait for `player.isLive()`.
   * The authoritative answer still comes from Shaka after loading; this hint
   * only decides what to ask for up front.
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

/**
 * The audio language Shaka is *actually* playing right now, read back from the
 * player rather than remembered.
 */
const activeAudioCode = (player: shaka.Player): string | null => {
  const activeTrack = player.getAudioTracks().find((track) => track.active)
  if (activeTrack) return normLang(audioCodeOf(activeTrack))
  const activeVariant = player.getVariantTracks().find((track) => track.active)
  return activeVariant?.audioLanguage ? normLang(activeVariant.audioLanguage) : null
}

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

  const clearError = useCallback(() => {
    // Reset retry budget on dismiss so subsequent transient stalls can recover cleanly.
    recoveryBudgetRef.current.reset()
    setStatus('ready')
    setErrorMsg('')
    setErrorTitle('')
    setErrorCode(undefined)
    setBusy(false)
    setStatusText('')
  }, [])

  const dismissError = useCallback(() => {
    clearError()
  }, [clearError])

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
  /** Authoritative liveness, as reported by Shaka after the manifest loads. */
  const [live, setLive] = useState(false)
  /** DVR window `[start, end]`, in presentation time. `null` until live. */
  const [liveWindow, setLiveWindow] = useState<{ start: number; end: number } | null>(null)

  const [variantTracks, setVariantTracks] = useState<VariantTrack[]>([])
  const [selectedHeight, setSelectedHeight] = useState<number | null>(null)
  const [selectedAudioTier, setSelectedAudioTier] = useState<string | null>(null)
  const [audioTracks, setAudioTracks] = useState<AudioTrack[]>([])
  const [selectedAudioLang, setSelectedAudioLang] = useState<string | null>(null)
  const [textTracks, setTextTracks] = useState<TextTrack[]>([])
  const [activeTextId, setActiveTextId] = useState<number | null>(null)
  const [textVisible, setTextVisible] = useState(false)
  const [activeTranslationLang, setActiveTranslationLang] = useState<string | null>(null)
  const [captionsLoading, setCaptionsLoading] = useState(false)
  const captionsLoadingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Recovery & watchdog refs
  const statusRef = useRef(status)
  statusRef.current = status
  const playingRef = useRef(playing)
  playingRef.current = playing
  const recoveryBudgetRef = useRef(new RecoveryBudget(3, 3, 120_000))
  const isRecoveringRef = useRef(false)
  const recoveryActiveRef = useRef(false)
  const recoverySuccessTimeRef = useRef(0)
  const recoveryResumePosRef = useRef(0)
  const lastProgressRef = useRef({ t: 0, at: Date.now() })
  const lastNetworkActivityRef = useRef(Date.now())
  const isOnlineRef = useRef(typeof navigator !== 'undefined' ? navigator.onLine : true)
  const liveRef = useRef(false)
  liveRef.current = live
  const recoverPlaybackRef = useRef<
    ((reason: string, opts?: { skipBackgroundRetry?: boolean }) => Promise<void>) | null
  >(null)
  const backgroundHealRef = useRef<((reason: string) => Promise<boolean>) | null>(null)
  const failPermanentlyRef = useRef<((reason: unknown) => void) | null>(null)
  const selectedHeightRef = useRef<number | null>(null)
  selectedHeightRef.current = selectedHeight
  const selectedAudioTierRef = useRef<string | null>(null)
  selectedAudioTierRef.current = selectedAudioTier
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
  const progressiveTriedRef = useRef(false)
  const progressiveActiveRef = useRef(false)
  const recoveryGenRef = useRef(0)
  /**
   * The audio language we want playing: the viewer's explicit pick, or else the
   * original dub. Survives manifest reloads (which rebuild Shaka's adaptation
   * set criteria from scratch) so recovery lands on the same track instead of
   * wherever the manifest happens to list first.
   */
  const audioLangRef = useRef<string | null>(null)
  const defaultLangRef = useRef(defaultAudioLanguage)
  defaultLangRef.current = defaultAudioLanguage
  const captionsRef = useRef(captions)
  captionsRef.current = captions
  const activeTextLangRef = useRef<string | null>(null)
  const activeTranslationLangRef = useRef<string | null>(null)
  activeTranslationLangRef.current = activeTranslationLang
  const textVisibleRef = useRef(textVisible)
  textVisibleRef.current = textVisible
  /**
   * Guards the "Shaka drifted off our language, put it back" re-pin against
   * fighting itself: if a language genuinely cannot be selected, retrying on
   * every adaptation event would spin forever.
   */
  const repinAttemptsRef = useRef(0)
  const lastReportRef = useRef(0)
  const lastDurationRef = useRef(0)
  const onTimeUpdateRef = useRef(onTimeUpdate)
  onTimeUpdateRef.current = onTimeUpdate
  const onEndedRef = useRef(onEnded)
  onEndedRef.current = onEnded
  const loopRef = useRef(loop)
  loopRef.current = loop

  const levelHeights = useMemo(() => {
    const byHeight = new Map<number, number>()
    for (const track of variantTracks) {
      if (!track.height) continue
      byHeight.set(track.height, Math.max(byHeight.get(track.height) ?? 0, track.bandwidth))
    }
    return [...byHeight.entries()]
      .map(([height, bandwidth]) => ({ height, bandwidth }))
      .sort((a, b) => b.height - a.height)
  }, [variantTracks])

  const audioTiers = useMemo(() => {
    const tierOf = (bps: number): string =>
      bps < 96_000 ? 'Low' : bps < 192_000 ? 'Medium' : 'High'
    const present = new Set<string>()
    for (const track of variantTracks) {
      if (track.audioBandwidth) present.add(tierOf(track.audioBandwidth))
    }
    return (['High', 'Medium', 'Low'] as const).filter((tier) => present.has(tier))
  }, [variantTracks])

  const audioLanguages = useMemo(() => {
    const seen = new Set<string>()
    const unique: { code: string; label: string }[] = []
    for (const track of audioTracks) {
      // Normalized so menu codes are canonical: the same codes are compared
      // against the language read back from the player, and the manifest is
      // free to spell them `en-US` where the player says `en-us`.
      const code = normLang(audioCode(track))
      if (seen.has(code)) continue
      seen.add(code)
      unique.push({
        code,
        label: code === 'und' ? 'Original' : languageName(code)
      })
    }
    return unique
  }, [audioTracks])

  const isOriginalLanguage = useCallback(
    (code: string): boolean => {
      const wanted = normLang(defaultAudioLanguage)
      return wanted !== '' && sameLanguage(code, wanted)
    },
    [defaultAudioLanguage]
  )

  /**
   * Tell *Shaka* which language we want, not just ask it for a one-off switch.
   *
   * `selectAudioTrack()` alone is not a setting, it is a request. Shaka builds
   * every later variant decision — the initial one, each ABR quality switch,
   * each `selectVariantTrack()` — from `config.preferredAudio`, which defaults
   * to `[{language: ''}]` (i.e. "no preference, take whatever the manifest
   * lists first"). Worse, `selectVariantTrack()` *overwrites* that preference
   * with the language of the variant it was handed (Shaka's own workaround in
   * `player.js` for issue #1299), so a quality change could quietly repin the
   * player onto a dubbed track. Declaring the language up front makes the
   * preference survive all of that.
   */
  const pinAudioLanguage = useCallback((code: string): void => {
    const player = playerRef.current
    if (!player) return
    player.configure({
      preferredAudio: [
        { language: code, role: '', label: '', channelCount: 0, spatialAudio: false }
      ]
    } as unknown as shaka.extern.PlayerConfiguration)
  }, [])

  /**
   * Put the wanted language on screen, then report back what actually happened.
   *
   * `reconcile` reads the active track from the player instead of trusting the
   * code we just asked for, so a silently-ignored switch can never leave the
   * menu showing a checkmark on a track that isn't playing.
   */
  const applyAudioSelection = useCallback(
    (code: string | null, { select = true }: { select?: boolean } = {}): void => {
      const player = playerRef.current
      if (!player) return
      audioLangRef.current = code
      if (code) pinAudioLanguage(code)
      if (select) {
        const track = player
          .getAudioTracks()
          .find((a) => sameLanguage(audioCode(a), code))
        if (track) {
          try {
            player.selectAudioTrack(track)
          } catch {
            /* single rendition — there is nothing to switch to */
          }
        }
      }
      // Report what the player is really playing, falling back to the requested
      // language only when the player cannot name an active track at all (the
      // brief window around a variant switch). Showing nothing there is worse
      // than showing the intent, and the next `adaptation` event corrects it.
      setSelectedAudioLang(activeAudioCode(player) ?? code)
    },
    [pinAudioLanguage]
  )

  /**
   * Re-state the audio choice after a `load()`. A reload rebuilds Shaka's
   * adaptation set criteria from scratch, so the language has to be applied
   * again; if the remembered track is not in the fresh manifest, fall back to
   * the original dub rather than to whatever the new manifest lists first.
   */
  const reapplyAudioAfterLoad = useCallback((): void => {
    const player = playerRef.current
    if (!player) return
    const fresh = player.getAudioTracks()
    if (fresh.length === 0) return
    setAudioTracks(fresh)
    const remembered = audioLangRef.current
    const stillOffered =
      remembered != null &&
      fresh.some((a) => sameLanguage(audioCode(a), remembered))
    const fallback = resolveOriginalTrack(fresh, defaultLangRef.current)
    // `fresh` is non-empty, so `resolveOriginalTrack` always yields a track.
    const target = stillOffered || !fallback ? remembered : normLang(audioCode(fallback))
    repinAttemptsRef.current = 0
    applyAudioSelection(target)
  }, [applyAudioSelection])

  const reapplyCaptionsAfterLoad = useCallback(async (): Promise<void> => {
    const player = playerRef.current
    if (!player || liveRef.current) return
    const currentCaptions = captionsRef.current
    if (!currentCaptions || currentCaptions.length === 0) {
      setTextTracks(player.getTextTracks())
      return
    }

    for (const caption of currentCaptions) {
      if (playerRef.current !== player) return
      try {
        await player.addTextTrackAsync(
          caption.url,
          caption.languageCode,
          'subtitles',
          'text/vtt',
          undefined,
          caption.name
        )
      } catch {
        /* ignore individual failure */
      }
    }
    if (playerRef.current !== player) return

    const wantedTranslation = activeTranslationLangRef.current
    if (wantedTranslation) {
      const baseTrack = currentCaptions.find((c) => c.isTranslatable) ?? currentCaptions[0]
      if (baseTrack && baseTrack.url) {
        try {
          const urlObj = new URL(baseTrack.url)
          urlObj.searchParams.set('tlang', wantedTranslation)
          const translatedUrl = urlObj.toString()
          const label = `${wantedTranslation} (auto-translated)`
          await player.addTextTrackAsync(
            translatedUrl,
            wantedTranslation,
            'subtitles',
            'text/vtt',
            undefined,
            label
          )
        } catch (e) {
          console.warn('[player] failed to re-add translated caption after reload', e)
        }
      }
    }
    if (playerRef.current !== player) return

    const updated = player.getTextTracks()
    setTextTracks(updated)

    if (textVisibleRef.current) {
      const wantedLang = wantedTranslation || activeTextLangRef.current
      if (wantedLang) {
        const matching = updated.find((t) =>
          wantedTranslation
            ? t.language === wantedTranslation && t.label?.toLowerCase().includes('auto-translated')
            : t.language === wantedLang && !t.label?.toLowerCase().includes('auto-translated')
        )
        if (matching) {
          player.selectTextTrack(matching)
          setActiveTextId(matching.id)
          setTextVisible(true)
          return
        }
      }
      if (updated.length > 0) {
        player.selectTextTrack(updated[0])
        setActiveTextId(updated[0].id)
        setTextVisible(true)
      }
    } else {
      player.selectTextTrack(null)
      setActiveTextId(null)
      setTextVisible(false)
    }
  }, [])

  /**
   * Shaka is authoritative. Whenever it changes tracks on its own (ABR, a
   * quality switch, a manifest update) we re-read the active language, and if it
   * wandered off the wanted one we put it back. The attempt counter stops that
   * from looping when the wanted language genuinely cannot be selected.
   */
  const reconcileAudioSelection = useCallback((): void => {
    const player = playerRef.current
    if (!player) return
    const actual = activeAudioCode(player)
    const wanted = audioLangRef.current
    setSelectedAudioLang(actual ?? wanted)
    if (!wanted || !actual || sameLanguage(actual, wanted)) return
    if (repinAttemptsRef.current >= 3) return
    repinAttemptsRef.current += 1
    applyAudioSelection(wanted)
  }, [applyAudioSelection])

  /**
   * Best variant for a quality/tier request, preferring ones that already carry
   * the wanted audio language.
   *
   * The fallback matters: handing Shaka a variant from another language is what
   * repinned the player onto a dub, but refusing to switch quality at all
   * because the top rendition happens to be on a different track would be its
   * own bug. So try the wanted language first, then accept whatever the viewer
   * explicitly asked for and let the audio re-pin immediately afterwards.
   */
  const pickVariant = useCallback(
    (
      tracks: VariantTrack[],
      matches: (t: VariantTrack) => boolean = () => true,
      rank: (a: VariantTrack, b: VariantTrack) => number = (a, b) => b.bandwidth - a.bandwidth
    ): VariantTrack | undefined => {
      const wanted = audioLangRef.current
      const inLanguage = (t: VariantTrack): boolean =>
        !wanted || sameLanguage(normLang(t.audioLanguage ?? t.language), normLang(wanted))
      return (
        tracks.filter((t) => matches(t) && inLanguage(t)).sort(rank)[0] ??
        tracks.filter(matches).sort(rank)[0]
      )
    },
    []
  )

  // Track selection
  const selectStream = useCallback(
    (height: number | null, audioTier: string | null) => {
      const player = playerRef.current
      if (!player) return
      if (height == null && audioTier == null) {
        appendPlayerDebugLog({
          level: 'INFO',
          subsystem: 'MEDIA',
          action: 'TRACK_SELECT_AUTO',
          message: 'Enabling Shaka ABR (Auto quality mode)',
          trigger: 'selectStream(null, null)',
          nextStep: 'player.configure({ abr: { enabled: true } })'
        })
        player.configure({ abr: { enabled: true } } as unknown as shaka.extern.PlayerConfiguration)
        setSelectedHeight(null)
        setSelectedAudioTier(null)
        // Re-enabling ABR hands Shaka the whole variant list again, so the
        // language it is allowed to land on has to be re-stated here too.
        applyAudioSelection(audioLangRef.current, { select: false })
        reconcileAudioSelection()
        return
      }
      const inTier = (track: VariantTrack): boolean => {
        if (audioTier == null) return true
        const bps = track.audioBandwidth ?? 0
        if (audioTier === 'Low') return bps < 96_000
        if (audioTier === 'Medium') return bps >= 96_000 && bps < 192_000
        return bps >= 192_000
      }
      const best = pickVariant(
        player.getVariantTracks(),
        (track) => (height == null || track.height === height) && inTier(track)
      )
      if (!best) return
      appendPlayerDebugLog({
        level: 'INFO',
        subsystem: 'MEDIA',
        action: 'TRACK_SELECT_MANUAL',
        message: `Selecting variant: height=${best.height}p, bandwidth=${(best.bandwidth / 1000).toFixed(0)}kbps, audio=${best.audioBandwidth ? `${(best.audioBandwidth / 1000).toFixed(0)}kbps` : 'n/a'}`,
        trigger: `selectStream(height=${height}, audioTier=${audioTier})`,
        nextStep: 'Disabling ABR and calling player.selectVariantTrack',
        data: { variantId: best.id, height: best.height, bandwidth: best.bandwidth, videoCodec: best.videoCodec, audioCodec: best.audioCodec }
      })
      player.configure({ abr: { enabled: false } } as unknown as shaka.extern.PlayerConfiguration)
      player.selectVariantTrack(best, true)
      setSelectedHeight(height)
      setSelectedAudioTier(audioTier)
      repinAttemptsRef.current = 0
      applyAudioSelection(audioLangRef.current)
    },
    [applyAudioSelection, pickVariant, reconcileAudioSelection]
  )

  const selectHeight = useCallback(
    (height: number | null) => {
      selectStream(height, selectedAudioTier)
      onOsd?.(`Quality: ${height ? `${height}p` : 'Auto'}`, 'hd')
    },
    [selectStream, selectedAudioTier, onOsd]
  )

  const selectAudioTier = useCallback(
    (tier: string | null) => {
      selectStream(selectedHeight, tier)
      onOsd?.(`Audio: ${tier ?? 'Auto'}`, 'volume')
    },
    [selectStream, selectedHeight, onOsd]
  )

  const selectAudio = useCallback(
    (code: string) => {
      const player = playerRef.current
      if (!player) return
      // Matched by language, not string: the menu hands us a normalized code
      // while the manifest track carries its own spelling (`en-US` vs `en-us`).
      const track = player.getAudioTracks().find((a) => sameLanguage(audioCode(a), code))
      if (!track) return
      // An explicit pick is a fresh decision, so give the drift-correction
      // counter a clean slate.
      repinAttemptsRef.current = 0
      applyAudioSelection(code)
      onOsd?.(`Audio: ${code === 'und' ? 'Original' : languageName(code)}`, 'volume')
    },
    [applyAudioSelection, onOsd]
  )

  const selectCaption = useCallback(
    (id: number | null) => {
      const player = playerRef.current
      if (!player) return
      if (captionsLoadingTimerRef.current) {
        clearTimeout(captionsLoadingTimerRef.current)
        captionsLoadingTimerRef.current = null
      }
      if (id == null) {
        setCaptionsLoading(false)
        player.selectTextTrack(null)
        setActiveTextId(null)
        setTextVisible(false)
        activeTextLangRef.current = null
        activeTranslationLangRef.current = null
        setActiveTranslationLang(null)
        onOsd?.('Subtitles: Off', 'captions')
        onCaptionsToggle?.(false)
      } else {
        const currentTracks = player.getTextTracks()
        const track = currentTracks.find((t) => t.id === id)
        if (track) {
          setCaptionsLoading(true)
          player.selectTextTrack(track)
          setActiveTextId(id)
          setTextVisible(true)
          activeTextLangRef.current = track.language
          if (!track.label?.toLowerCase().includes('auto-translated')) {
            activeTranslationLangRef.current = null
            setActiveTranslationLang(null)
          }
          onOsd?.(`Subtitles: ${track.label || track.language}`, 'captions')
          onCaptionsToggle?.(true)
          captionsLoadingTimerRef.current = setTimeout(() => {
            captionsLoadingTimerRef.current = null
            setCaptionsLoading(false)
          }, 350)
        } else {
          setTextTracks(currentTracks)
          setActiveTranslationLang(null)
          setCaptionsLoading(false)
        }
      }
    },
    [onOsd, onCaptionsToggle]
  )

  const toggleCaptions = useCallback(() => {
    if (textTracks.length === 0) return
    if (textVisible) selectCaption(null)
    else selectCaption(textTracks[0]?.id ?? null)
  }, [textTracks, textVisible, selectCaption])

  const translateCaption = useCallback(
    async (targetLanguageCode: string, targetLanguageName: string) => {
      const player = playerRef.current
      if (!player) return

      if (captionsLoadingTimerRef.current) {
        clearTimeout(captionsLoadingTimerRef.current)
        captionsLoadingTimerRef.current = null
      }
      setCaptionsLoading(true)
      onOsd?.(`Translating subtitles to ${targetLanguageName}…`, 'captions')

      try {
        const existing = player
          .getTextTracks()
          .find(
            (t) =>
              t.language === targetLanguageCode &&
              t.label?.toLowerCase().includes('auto-translated')
          )
        if (existing) {
          player.selectTextTrack(existing)
          setActiveTextId(existing.id)
          setTextVisible(true)
          activeTextLangRef.current = targetLanguageCode
          activeTranslationLangRef.current = targetLanguageCode
          setActiveTranslationLang(targetLanguageCode)
          onOsd?.(`Subtitles: ${targetLanguageName} (auto-translated)`, 'captions')
          onCaptionsToggle?.(true)
          return
        }

        const baseTrack = captions.find((c) => c.isTranslatable) ?? captions[0]
        if (!baseTrack || !baseTrack.url) return

        const urlObj = new URL(baseTrack.url)
        urlObj.searchParams.set('tlang', targetLanguageCode)
        const translatedUrl = urlObj.toString()
        const label = `${targetLanguageName} (auto-translated)`

        const track = await player.addTextTrackAsync(
          translatedUrl,
          targetLanguageCode,
          'subtitles',
          'text/vtt',
          undefined,
          label
        )
        const updated = player.getTextTracks()
        setTextTracks(updated)
        player.selectTextTrack(track)
        setActiveTextId(track.id)
        setTextVisible(true)
        activeTextLangRef.current = targetLanguageCode
        activeTranslationLangRef.current = targetLanguageCode
        setActiveTranslationLang(targetLanguageCode)
        onOsd?.(`Subtitles: ${label}`, 'captions')
        onCaptionsToggle?.(true)
      } catch (err) {
        console.error('[player] Failed to add translated caption track', err)
        setActiveTranslationLang(null)
        activeTranslationLangRef.current = null
        onOsd?.(`Translation to ${targetLanguageName} unavailable`, 'captions')
      } finally {
        setCaptionsLoading(false)
      }
    },
    [captions, onOsd, onCaptionsToggle]
  )

  // Playback control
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
   * `[0, duration]`; for live it is the DVR window, which slides forward
   * constantly — reading it live from the player (rather than from the
   * `liveWindow` state) keeps a click on the seek bar accurate even mid-scrub.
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
    [videoRef]
  )

  const seekAccumulatorRef = useRef<{ total: number; timer: number | null }>({
    total: 0,
    timer: null
  })
  const seekDebounceTimerRef = useRef<number | null>(null)
  const pendingSeekTargetRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (captionsLoadingTimerRef.current) {
        clearTimeout(captionsLoadingTimerRef.current)
        captionsLoadingTimerRef.current = null
      }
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
    [clampToSeekable, videoRef]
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
        const icon = total > 0 ? 'forward' : 'back'
        onOsd?.(formatted, icon)
      }

      appendPlayerDebugLog({
        level: 'DEBUG',
        subsystem: 'MEDIA',
        action: 'SEEK_ACCUMULATE',
        message: `Seek accumulation: delta=${delta > 0 ? '+' : ''}${delta}s, target=${target.toFixed(2)}s, totalRunning=${total}s`,
        trigger: `seekBy(${delta})`,
        nextStep: 'Debouncing CDN range requests by 180ms'
      })

      // Debounce the actual assignment to video.currentTime by 180ms.
      // Rapid arrow presses accumulate smoothly in the UI without firing a flurry
      // of aborted range requests to YouTube's CDN, which triggers rate limits.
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
    [clampToSeekable, onOsd, videoRef]
  )

  /**
   * Jump to the live edge. `seekRange().end` is Shaka's *safe* edge (the true
   * edge minus the presentation delay), which is the furthest-forward position
   * that is guaranteed to have media behind it.
   */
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
  }, [onOsd, videoRef])

  // Shaka Lifecycle
  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    let disposed = false

    // A new video starts from its own original dub, not from whatever language
    // the previous one happened to be left on.
    audioLangRef.current = null
    repinAttemptsRef.current = 0
    progressiveTriedRef.current = false
    progressiveActiveRef.current = false
    setSelectedAudioLang(null)
    setAudioTracks([])

    if (!shaka.Player.isBrowserSupported()) {
      setStatus('error')
      setErrorMsg('This system does not support the required media playback APIs.')
      return
    }

    const player = new shaka.Player()
    playerRef.current = player

    // Without a video container Shaka falls back to `NativeTextDisplayer`, which
    // renders captions as <track> children *inside* the <video> element: they land
    // at the very bottom of the frame (buried under our control bar) and cannot be
    // styled from CSS at all. Passing the player root makes Shaka build a
    // `UITextDisplayer` instead, which appends a `.shaka-text-container` div that
    // our stylesheet can position above the controls and restyle per user
    // preference. The trade-off is the standard web-player one: DOM captions do
    // not appear in the Picture-in-Picture window.
    if (containerRef.current) {
      player.setVideoContainer(containerRef.current)
    }

    let retryTimer: ReturnType<typeof setTimeout> | null = null
    let retryPending = false
    let bgHealInFlight = false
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
      if (disposed) return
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
      if (disposed || liveRef.current || progressiveTriedRef.current) return false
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
        if (disposed || !progressiveUrl) return false

        await player.unload().catch(() => undefined)
        await player.detach().catch(() => undefined)
        if (disposed) return false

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

        if (disposed || !loadedOk) {
          return false
        }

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
      if (disposed) return
      const switched = await tryProgressiveFallback(resumeAt)
      if (!switched) failPermanently(reason)
    }

    /**
     * Tier 2 recovery: heals buffering failures in the background while the
     * viewer keeps watching already-buffered content — refreshes stream URLs
     * inside `StreamRegistry` and invokes `player.retryStreaming()` with ZERO
     * `player.load()` teardown, ZERO buffer wipe, and NO blocking spinner.
     */
    const backgroundHeal = async (reason: string): Promise<boolean> => {
      if (disposed || bgHealInFlight || isRecoveringRef.current || progressiveActiveRef.current) {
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
        if (disposed || isRecoveringRef.current) return false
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
    backgroundHealRef.current = backgroundHeal

    const recoverPlayback = async (
      reason: string,
      opts: { skipBackgroundRetry?: boolean } = {}
    ): Promise<void> => {
      if (disposed) return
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

      // If we still have healthy buffered video ahead, try silent background
      // healing first instead of tearing down Shaka and wiping the buffer.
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
            // Bump generation so the timed-out inner work stops before mutating player state.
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
              if (disposed || recoveryGenRef.current !== myGen) return

              if (progressiveActiveRef.current) {
                progressiveActiveRef.current = false
                progressiveTriedRef.current = false
                video.removeAttribute('src')
                video.load()
                await player.attach(video)
                if (disposed || recoveryGenRef.current !== myGen) return
              }

              const sep = manifestUrl.includes('?') ? '&' : '?'
              const reloadStartAt = (player.isLive() || liveRef.current) ? -2 : startAt
              await player.load(`${manifestUrl}${sep}_t=${Date.now()}`, reloadStartAt)
            })(),
            timeoutPromise
          ])
        } finally {
          if (recoveryTimer) clearTimeout(recoveryTimer)
        }
        if (disposed || recoveryGenRef.current !== myGen) return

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
        // Re-apply audio language AFTER applyTrackPreferences (selectVariantTrack
        // copies the variant's audio language onto Shaka's adaptation criteria).
        reapplyAudioAfterLoad()
        await reapplyCaptionsAfterLoad()
        if (disposed || recoveryGenRef.current !== myGen) return

        try {
          if (player.isLive()) {
            const seekRange = player.seekRange()
            const liveEdge = Math.max(seekRange.start, seekRange.end - 2)
            video.currentTime = liveEdge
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
          !disposed &&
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
        if (disposed) return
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
            if (!disposed && statusRef.current !== 'error' && isOnlineRef.current) {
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
    recoverPlaybackRef.current = recoverPlayback
    failPermanentlyRef.current = failPermanently

    const onPlayerError = (event: Event): void => {
      if (disposed) return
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
    player.addEventListener('error', onPlayerError)

    let bufferingTimer: ReturnType<typeof setTimeout> | null = null

    const clearBufferingWatchdog = (): void => {
      if (bufferingTimer) {
        clearTimeout(bufferingTimer)
        bufferingTimer = null
      }
      bufferingStartAt = 0
    }

    const scheduleBufferingCheck = (): void => {
      if (bufferingTimer) clearTimeout(bufferingTimer)
      if (disposed || scrubbingRef.current || isRecoveringRef.current || recoveryActiveRef.current) return
      if (!bufferingStartAt) bufferingStartAt = Date.now()
      bufferingTimer = setTimeout(() => {
        bufferingTimer = null
        if (disposed || scrubbingRef.current || isRecoveringRef.current || recoveryActiveRef.current) return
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
      if (disposed || statusRef.current !== 'ready') return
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
    player.addEventListener('buffering', onShakaBuffering)
    video.addEventListener('playing', clearBufferingWatchdog)
    video.addEventListener('pause', clearBufferingWatchdog)

    const onOffline = (): void => {
      isOnlineRef.current = false
      if (disposed) return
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
      if (disposed) return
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
    window.addEventListener('offline', onOffline)
    window.addEventListener('online', onOnline)

    const onAudioMaybeChanged = (): void => {
      if (!disposed) reconcileAudioSelection()
    }
    const onAdaptation = (): void => {
      markNetworkActivity()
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

    const onStreamingFailure = (error: shaka.util.Error): void => {
      if (disposed || !isOnlineRef.current) return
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

    const config = buildShakaPlayerConfig(isLive, defaultLangRef.current, onStreamingFailure)

    let proxyBase = ''
    try {
      proxyBase = new URL(manifestUrl).origin
    } catch {
      /* ignore */
    }

    const requestFilter = createProxyRequestFilter(proxyBase)
    player.getNetworkingEngine()?.registerRequestFilter(requestFilter)

    const onDownloadActivity = (): void => {
      markNetworkActivity()
    }

    // Intercept non-2xx dead-URL failures (`409 manifest-changed`, `403`, `410`)
    // on the FIRST failed attempt instead of waiting through Shaka's 4× backoff
    // (SmartTube lesson — MediaProxy has already attempted PO + URL refresh).
    const onDownloadFailed = (event: Event): void => {
      if (disposed || !isOnlineRef.current) return
      const errObj = (event as unknown as { error?: unknown }).error
      if (!errObj) return
      const classified = classifyShakaError(errObj, liveRef.current)
      if (classified.kind !== 'manifest_changed' && classified.kind !== 'auth_or_expired') {
        return
      }
      if (isRecoveringRef.current || recoveryActiveRef.current) return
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

    player.addEventListener('downloadheadersreceived', onDownloadActivity)
    player.addEventListener('downloadcompleted', onDownloadActivity)
    player.addEventListener('downloadfailed', onDownloadFailed)

    const responseFilter = createRangeResponseFilter({
      onNetworkActivity: markNetworkActivity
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
        // Starting 2 seconds behind the live edge ensures buffered media is
        // immediately available to decode without stalling.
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

        appendPlayerDebugLog({
          level: 'INFO',
          subsystem: 'SHAKA',
          action: 'LOAD_SUCCESS',
          message: `Manifest loaded successfully. Liveness=${player.isLive()}`,
          trigger: 'player.load resolved',
          nextStep: 'Configuring variant tracks, audio selections, and playhead'
        })

        // The hint can be wrong (a replayed broadcast is served as a live
        // playlist for a while, and vice versa), so trust Shaka from here on.
        const isLiveStream = player.isLive()
        if (isLiveStream !== liveRef.current) {
          liveRef.current = isLiveStream
          setLive(isLiveStream)
        }
        if (isLiveStream && !isLive) {
          // The manifest is already parsed, so the parse-time settings above are
          // locked in; only the live-adjustable streaming knobs can still be
          // applied. Retrying the load would be far more disruptive than the
          // difference between the VOD and live buffer goals.
          player.configure({ streaming: buildLiveStreamingConfig() } as unknown as shaka.extern.PlayerConfiguration)
        }

        const tracks = player.getVariantTracks()
        setVariantTracks(tracks)

        const audio = player.getAudioTracks()
        setAudioTracks(audio)
        if (audio.length > 0) {
          // `preferredAudio` in the pre-load config has already steered the
          // first variant decision; this resolves the language we actually want
          // against the tracks this manifest really offers (the MPD code may be
          // a looser match than the player response suggested) and records it so
          // a later reload can restore it.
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
          // `video.duration` is `Infinity` while live and `seekRange().end` is an
          // ever-growing presentation timestamp, so neither is a duration. The
          // DVR window length is only meaningful for the live UI, which reads
          // `liveWindow` directly.
          setDuration(0)
        } else if (Number.isFinite(dur) && dur > 0) {
          setDuration(dur)
        }

        /**
         * Pinning a quality hands Shaka one specific variant, and Shaka copies
         * that variant's audio language into the adaptation set criteria. Picking
         * inside the language we already selected keeps that from repinning the
         * player onto a dub; if nothing matches, the viewer's explicit quality
         * still wins and the audio is re-applied straight afterwards.
         */
        const pinQuality = (best: VariantTrack | undefined): void => {
          if (!best) return
          player.configure({ abr: { enabled: false } } as unknown as shaka.extern.PlayerConfiguration)
          player.selectVariantTrack(best, true)
          setSelectedHeight(best.height)
          // `selectVariantTrack()` has just repinned the criteria to `best`'s
          // language, so restate ours. Cheap and idempotent when they agree.
          repinAttemptsRef.current = 0
          applyAudioSelection(audioLangRef.current)
        }

        if (preferredQuality === 'max') {
          pinQuality(
            pickVariant(
              tracks.filter((t) => t.height != null),
              undefined,
              (a, b) => (b.height ?? 0) - (a.height ?? 0) || b.bandwidth - a.bandwidth
            )
          )
        } else if (
          preferredQuality !== 'auto' &&
          tracks.some((t) => t.height === Number(preferredQuality))
        ) {
          pinQuality(
            pickVariant(tracks, (t) => t.height === Number(preferredQuality))
          )
        }

        if (isLiveStream) {
          // The DVR window slides forward on every playlist poll, so a position
          // from history is either outside the window or points at a different
          // moment of the broadcast. Either way the only useful landing spot is
          // the live edge; `goToLive` exists for the viewer to come back.
          const range = player.seekRange()
          const liveEdge = Math.max(range.start, range.end - 2)
          if (Math.abs(video.currentTime - liveEdge) > 2) {
            try {
              video.currentTime = liveEdge
            } catch {
              /* the playhead is already inside the window */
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
        markNetworkActivity()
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
        void recoverPlayback('initial load failed')
      }
    })()

    return () => {
      disposed = true
      recoveryGenRef.current += 1
      if (retryTimer) clearTimeout(retryTimer)
      clearBufferingWatchdog()
      window.removeEventListener('offline', onOffline)
      window.removeEventListener('online', onOnline)
      video.removeEventListener('playing', clearBufferingWatchdog)
      video.removeEventListener('pause', clearBufferingWatchdog)
      recoverPlaybackRef.current = null
      backgroundHealRef.current = null
      failPermanentlyRef.current = null
      player.removeEventListener('error', onPlayerError)
      player.removeEventListener('buffering', onShakaBuffering)
      player.removeEventListener('audiotrackschanged', onAudioMaybeChanged)
      player.removeEventListener('adaptation', onAdaptation)
      player.removeEventListener('downloadheadersreceived', onDownloadActivity)
      player.removeEventListener('downloadcompleted', onDownloadActivity)
      player.removeEventListener('downloadfailed', onDownloadFailed)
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
    // The three audio callbacks are referentially stable (each depends only on
    // refs and stable setters), so listing them does not re-create the player.
  }, [
    containerRef,
    videoId,
    manifestUrl,
    applyAudioSelection,
    reapplyAudioAfterLoad,
    reconcileAudioSelection
  ])

  /**
   * Track the live window while a stream is playing. The DVR window slides
   * forward on every playlist poll, so it has to be re-read on a timer rather
   * than captured once at load — the seek bar maps positions against it and the
   * "behind live" badge is measured from it. 500 ms keeps the badge from
   * visibly stuttering between `timeupdate` ticks.
   */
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
  }, [live, scrubbingRef, videoRef])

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

  // Video listeners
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

    const onTime = (): void => {
      const budget = recoveryBudgetRef.current
      const hasRecoveryHistory = budget.getReloadCount() > 0 || budget.getBackgroundCount() > 0

      // Auto-recover if video is genuinely advancing (>1s) despite an earlier cleared error:
      if (statusRef.current === 'error' && !hasRecoveryHistory && !video.paused && !video.ended) {
        const deltaFromProgress = Math.abs(video.currentTime - lastProgressRef.current.t)
        if (deltaFromProgress > 1.0) {
          console.log('[player] playback auto-recovered, clearing error overlay')
          setStatus('ready')
          setErrorMsg('')
          setErrorTitle('')
          setErrorCode(undefined)
          setBusy(false)
          setStatusText('')
        }
      }
      // If video has made sustained forward progress (>=5s), reset the recovery budget.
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

      // Proactive low-buffer health check: if VOD buffer shrinks below 10s while
      // no bytes have arrived for > 12s and we are online, quietly nudge background heal.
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
      maybeSkip(video.currentTime)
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
      const budget = recoveryBudgetRef.current
      if (statusRef.current === 'error' && budget.getReloadCount() === 0) {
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

    const onPlaying = (): void => {
      clearSeekWatchdog()
      setPlaying(true)
      if (statusRef.current === 'error' && recoveryBudgetRef.current.getReloadCount() === 0) {
        console.log('[player] playback resumed during error, clearing error overlay')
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
  }, [maybeSkip, scrubbingRef, videoRef])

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

  // Seconds behind the live edge, and whether that is close enough to still
  // read as "live". Derived rather than stored so it tracks `currentTime` at
  // `timeupdate` rate without a second timer.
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
      variantTracks,
      selectedHeight,
      selectedAudioTier,
      audioTracks,
      selectedAudioLang,
      textTracks,
      activeTextId,
      textVisible,
      activeTranslationLang,
      captionsLoading,
      audioLanguages,
      audioTiers,
      levelHeights,
      isOriginalLanguage,
      selectStream,
      selectHeight,
      selectAudioTier,
      selectAudio,
      selectCaption,
      translateCaption,
      togglePlay,
      toggleCaptions,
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
      variantTracks,
      selectedHeight,
      selectedAudioTier,
      audioTracks,
      selectedAudioLang,
      textTracks,
      activeTextId,
      textVisible,
      activeTranslationLang,
      captionsLoading,
      audioLanguages,
      audioTiers,
      levelHeights,
      isOriginalLanguage,
      selectStream,
      selectHeight,
      selectAudioTier,
      selectAudio,
      selectCaption,
      translateCaption,
      togglePlay,
      toggleCaptions,
      seekTo,
      seekBy,
      getStreamStats
    ]
  )
}
