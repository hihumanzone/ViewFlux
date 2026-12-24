import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type shaka from 'shaka-player'
import { languageName } from '../../../../shared/media'
import { appendPlayerDebugLog } from './usePlayerDebugLogs'
import { audioCodeOf, resolveOriginalTrack } from './shakaConfig'
import {
  audioCode,
  normLang,
  sameLanguage,
  type AudioTrack,
  type PlayerProps,
  type TextTrack,
  type VariantTrack
} from './types'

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

export interface UseShakaTracksOptions {
  playerRef: React.RefObject<shaka.Player | null>
  liveRef: React.RefObject<boolean>
  defaultAudioLanguage: string | null
  captions: PlayerProps['captions']
  onCaptionsToggle?: (visible: boolean) => void
  onOsd?: (text: string, icon?: string) => void
}

export function useShakaTracks({
  playerRef,
  liveRef,
  defaultAudioLanguage,
  captions,
  onCaptionsToggle,
  onOsd
}: UseShakaTracksOptions) {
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

  const selectedHeightRef = useRef<number | null>(null)
  selectedHeightRef.current = selectedHeight
  const selectedAudioTierRef = useRef<string | null>(null)
  selectedAudioTierRef.current = selectedAudioTier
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

  useEffect(() => {
    return () => {
      if (captionsLoadingTimerRef.current) {
        clearTimeout(captionsLoadingTimerRef.current)
        captionsLoadingTimerRef.current = null
      }
    }
  }, [])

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
   * Tell *Shaka* which language we want via `config.preferredAudio`, not just a
   * one-off `selectAudioTrack()`, so quality changes and ABR switches keep the
   * preference alive.
   */
  const pinAudioLanguage = useCallback((code: string): void => {
    const player = playerRef.current
    if (!player) return
    player.configure({
      preferredAudio: [
        { language: code, role: '', label: '', channelCount: 0, spatialAudio: false }
      ]
    } as unknown as shaka.extern.PlayerConfiguration)
  }, [playerRef])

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
      setSelectedAudioLang(activeAudioCode(player) ?? code)
    },
    [pinAudioLanguage, playerRef]
  )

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
    const target = stillOffered || !fallback ? remembered : normLang(audioCode(fallback))
    repinAttemptsRef.current = 0
    applyAudioSelection(target)
  }, [applyAudioSelection, playerRef])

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
          const label = `${wantedTranslation} (auto-translated)`
          await player.addTextTrackAsync(
            urlObj.toString(),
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
  }, [liveRef, playerRef])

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
  }, [applyAudioSelection, playerRef])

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
    [applyAudioSelection, pickVariant, playerRef, reconcileAudioSelection]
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
      const track = player.getAudioTracks().find((a) => sameLanguage(audioCode(a), code))
      if (!track) return
      repinAttemptsRef.current = 0
      applyAudioSelection(code)
      onOsd?.(`Audio: ${code === 'und' ? 'Original' : languageName(code)}`, 'volume')
    },
    [applyAudioSelection, onOsd, playerRef]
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
    [onOsd, onCaptionsToggle, playerRef]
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
        const label = `${targetLanguageName} (auto-translated)`

        const track = await player.addTextTrackAsync(
          urlObj.toString(),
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
    [captions, onOsd, onCaptionsToggle, playerRef]
  )

  const resetTracksForNewVideo = useCallback((): void => {
    audioLangRef.current = null
    repinAttemptsRef.current = 0
    setSelectedAudioLang(null)
    setAudioTracks([])
  }, [])

  return {
    variantTracks,
    setVariantTracks,
    selectedHeight,
    setSelectedHeight,
    selectedHeightRef,
    selectedAudioTier,
    selectedAudioTierRef,
    audioTracks,
    setAudioTracks,
    selectedAudioLang,
    textTracks,
    activeTextId,
    setActiveTextId,
    textVisible,
    setTextVisible,
    activeTranslationLang,
    captionsLoading,
    setCaptionsLoading,
    audioLangRef,
    defaultLangRef,
    activeTextLangRef,
    repinAttemptsRef,
    levelHeights,
    audioTiers,
    audioLanguages,
    isOriginalLanguage,
    applyAudioSelection,
    reapplyAudioAfterLoad,
    reapplyCaptionsAfterLoad,
    reconcileAudioSelection,
    pickVariant,
    selectStream,
    selectHeight,
    selectAudioTier,
    selectAudio,
    selectCaption,
    toggleCaptions,
    translateCaption,
    resetTracksForNewVideo
  }
}
