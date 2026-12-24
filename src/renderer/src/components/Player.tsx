import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState
} from 'react'
import { Icon } from './Icons'
import { Spinner } from './EmptyState'
import { usePresence } from '../lib/usePresence'
import { useMediaSession } from '../lib/mediaSession'
import {
  useSleepTimer,
  setSleepTimer,
  registerActivePlayer,
  updateEndOfVideoRemaining,
  onEndOfVideoReached
} from '../lib/sleepTimer'
import { DebugConsoleBridge } from './player/DebugConsoleBridge'
import { MiniPlayerControls } from './player/MiniPlayerControls'
import { PlayerControls } from './player/PlayerControls'
import { PlayerErrorOverlay } from './player/PlayerErrorOverlay'
import { PlayerMenus } from './player/PlayerMenus'
import { PlayerOsd } from './player/PlayerOsd'
import { SeekBar } from './player/SeekBar'
import { useControlsAutoHide } from './player/useControlsAutoHide'
import { usePlayerAudioGraph } from './player/usePlayerAudioGraph'
import { usePlayerHotkeys } from './player/usePlayerHotkeys'
import { useShakaPlayer } from './player/useShakaPlayer'
import { useStagePointerGestures } from './player/useStagePointerGestures'
import { useSubtitleMetrics } from './player/useSubtitleMetrics'
import type { Chapter, MenuKind, OsdState, PlayerHandle, PlayerProps } from './player/types'
import type { SponsorSegment } from '../../../shared/types'
import { DEFAULT_SUBTITLE_STYLE, subtitleCssVars } from '../../../shared/subtitles'

export type { PlayerHandle, PlayerProps }

const EMPTY_CHAPTERS: Chapter[] = []
const EMPTY_SEGMENTS: SponsorSegment[] = []
const SUBTITLE_CLEARANCE = 14
const SUBTITLE_RESTING_GAP = 16

export const Player = forwardRef<PlayerHandle, PlayerProps>(function Player(
  props,
  ref
): React.JSX.Element {
  const {
    videoId,
    manifestUrl,
    isLive,
    translationLanguages = [],
    captions,
    poster,
    startPosition,
    autoplay,
    segments,
    autoSkip,
    sponsorBlockEnabled,
    alwaysShowCaptions,
    subtitleStyle = DEFAULT_SUBTITLE_STYLE,
    initialVolume,
    initialSpeed = 1,
    preferredQuality,
    preservePitch,
    skipSilence,
    defaultAudioLanguage,
    defaultLoop = false,
    chapters = [],
    onPitchChange,
    onSkipSilenceChange,
    onSubtitleStyleChange,
    isMini = false,
    onExpand,
    onClose,
    title,
    author
  } = props

  const safeInitialSpeed = Number.isFinite(initialSpeed) && initialSpeed >= 0.25 ? initialSpeed : 1

  const videoRef = useRef<HTMLVideoElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const [overlayEl, setOverlayEl] = useState<HTMLDivElement | null>(null)
  const skipRef = useRef<Map<string, 'skipped' | 'unskipped'>>(new Map())
  const scrubbingRef = useRef(false)

  const segmentsRef = useRef(segments)
  const autoSkipRef = useRef(autoSkip)
  const enabledRef = useRef(sponsorBlockEnabled)
  const onSkippedRef = useRef(props.onSkipped)
  segmentsRef.current = segments
  autoSkipRef.current = autoSkip
  enabledRef.current = sponsorBlockEnabled
  onSkippedRef.current = props.onSkipped

  const [menu, setMenu] = useState<MenuKind | null>(null)
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null)
  const menuRef = useRef<MenuKind | null>(menu)
  menuRef.current = menu
  const [fullscreen, setFullscreen] = useState(
    () => typeof document !== 'undefined' && Boolean(document.fullscreenElement)
  )
  const [posterVisible, setPosterVisible] = useState(true)
  const [showDebugConsole, setShowDebugConsole] = useState(false)
  const [osd, setOsd] = useState<OsdState | null>(null)
  const osdTimerRef = useRef<number | null>(null)
  const [loop, setLoop] = useState(defaultLoop)

  useEffect(() => {
    return () => {
      if (osdTimerRef.current) window.clearTimeout(osdTimerRef.current)
    }
  }, [])

  const showOsd = useCallback((text: string, icon?: string) => {
    if (osdTimerRef.current) window.clearTimeout(osdTimerRef.current)
    setOsd({ id: Date.now(), text, icon })
    osdTimerRef.current = window.setTimeout(() => setOsd(null), 850)
  }, [])

  const toggleDebugConsole = useCallback(() => {
    setShowDebugConsole((prev) => {
      const next = !prev
      showOsd(next ? 'Debug console: On' : 'Debug console: Off', 'terminal')
      return next
    })
  }, [showOsd])

  const toggleLoop = useCallback(() => {
    setLoop((prev) => {
      const next = !prev
      showOsd(next ? 'Loop: On' : 'Loop: Off', 'repeat')
      return next
    })
  }, [showOsd])

  const { minutes: sleepTimerMinutes, remainingSec: sleepTimerRemainingSec } = useSleepTimer()

  useEffect(() => registerActivePlayer(videoRef.current, showOsd), [showOsd])

  const handleSetSleepTimer = useCallback((minutes: number | null) => {
    setSleepTimer(minutes, videoRef.current)
  }, [])

  useEffect(() => {
    if (sleepTimerMinutes !== -1) return
    const v = videoRef.current
    if (!v) return
    const updateEndRemaining = (): void => {
      if (Number.isFinite(v.duration) && v.duration > 0) {
        updateEndOfVideoRemaining(Math.max(0, Math.round(v.duration - v.currentTime)))
      }
    }
    updateEndRemaining()
    v.addEventListener('timeupdate', updateEndRemaining)
    return () => v.removeEventListener('timeupdate', updateEndRemaining)
  }, [sleepTimerMinutes])

  const maybeSkip = useCallback((time: number) => {
    if (!enabledRef.current || !autoSkipRef.current) return
    for (const seg of segmentsRef.current) {
      if (skipRef.current.has(seg.uuid)) continue
      const [start, end] = seg.segment
      if (time >= start - 0.2 && time < end - 0.5) {
        skipRef.current.set(seg.uuid, 'skipped')
        const video = videoRef.current
        if (video) video.currentTime = end + 0.01
        onSkippedRef.current(seg)
        return
      }
    }
  }, [])

  const shaka = useShakaPlayer({
    videoRef,
    containerRef,
    videoId,
    manifestUrl,
    isLive,
    startPosition,
    autoplay,
    preferredQuality,
    alwaysShowCaptions,
    defaultAudioLanguage,
    captions,
    initialVolume: initialVolume ?? 1,
    safeInitialSpeed,
    preservePitch,
    scrubbingRef,
    loop: loop && sleepTimerMinutes !== -1,
    onTimeUpdate: props.onTimeUpdate,
    onEnded: props.onEnded,
    maybeSkip,
    onCaptionsToggle: props.onCaptionsToggle,
    onOsd: showOsd
  })

  const liveStream = shaka.status === 'ready' ? shaka.live : Boolean(isLive || shaka.live)
  const visibleChapters = liveStream ? EMPTY_CHAPTERS : chapters
  const visibleSegments = liveStream ? EMPTY_SEGMENTS : segments

  const audioGraph = usePlayerAudioGraph({
    videoRef,
    isLive: liveStream,
    initialVolume,
    initialSpeed: safeInitialSpeed,
    preservePitch,
    skipSilence: liveStream ? false : skipSilence,
    playing: shaka.playing,
    status: shaka.status,
    onPitchChange,
    onSkipSilenceChange,
    onRateChange: props.onSpeedChange,
    onVolumeChange: props.onVolumeChange,
    onOsd: showOsd
  })

  const autoHide = useControlsAutoHide({ playing: shaka.playing, menu, scrubbingRef })
  const { controls: controlsHeight, stage: stageHeight } = useSubtitleMetrics(containerRef, overlayEl)

  useEffect(() => {
    const onFsChange = (): void => {
      const isFs = Boolean(document.fullscreenElement)
      setFullscreen(isFs)
      props.onFullscreenChange?.(isFs)
    }
    setFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', onFsChange)
    return () => document.removeEventListener('fullscreenchange', onFsChange)
  }, [props.onFullscreenChange])

  const exitFullscreen = useCallback(() => {
    if (document.fullscreenElement) {
      void document
        .exitFullscreen()
        .then(() => showOsd('Exit fullscreen', 'fullscreenExit'))
        .catch(() => undefined)
    }
  }, [showOsd])

  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) {
      exitFullscreen()
    } else {
      void document.documentElement
        .requestFullscreen()
        .then(() => showOsd('Fullscreen', 'fullscreen'))
        .catch(() => undefined)
    }
  }, [exitFullscreen, showOsd])

  const togglePip = useCallback(() => {
    const video = videoRef.current
    if (!video) return
    if (document.pictureInPictureElement) {
      void document
        .exitPictureInPicture()
        .then(() => showOsd('Picture-in-picture off', 'pip'))
        .catch(() => undefined)
    } else {
      void video
        .requestPictureInPicture()
        .then(() => showOsd('Picture-in-picture on', 'pip'))
        .catch(() => undefined)
    }
  }, [showOsd])

  useEffect(() => {
    if (sleepTimerMinutes !== -1) return
    const video = videoRef.current
    if (!video) return
    const onEnded = (): void => onEndOfVideoReached(video)
    video.addEventListener('ended', onEnded)
    return () => video.removeEventListener('ended', onEnded)
  }, [sleepTimerMinutes])

  useEffect(() => {
    const video = videoRef.current
    if (!video || !posterVisible) return
    const hide = (): void => setPosterVisible(false)
    video.addEventListener('loadeddata', hide, { once: true })
    video.addEventListener('playing', hide, { once: true })
    if (video.readyState >= 2 || video.currentTime > 0.1) hide()
    return () => {
      video.removeEventListener('loadeddata', hide)
      video.removeEventListener('playing', hide)
    }
  }, [posterVisible, videoId])

  const seekToPreviousChapter = useCallback(() => {
    if (shaka.live) {
      if (shaka.liveWindow) shaka.seekTo(shaka.liveWindow.start)
      return
    }
    if (chapters.length === 0) {
      shaka.seekTo(0)
      return
    }
    const current = chapters.find((c) => shaka.currentTime >= c.start && shaka.currentTime < c.end)
    if (!current) {
      shaka.seekTo(0)
      return
    }
    if (shaka.currentTime - current.start > 3) {
      shaka.seekTo(current.start)
      showOsd(`Chapter: ${current.title}`, 'chapters')
    } else {
      const prev = chapters[Math.max(0, chapters.indexOf(current) - 1)]
      shaka.seekTo(prev.start)
      showOsd(`Chapter: ${prev.title}`, 'chapters')
    }
  }, [chapters, shaka, showOsd])

  const seekToNextChapter = useCallback(() => {
    if (shaka.live) {
      shaka.goToLive()
      return
    }
    if (chapters.length === 0) return
    const current = chapters.find((c) => shaka.currentTime >= c.start && shaka.currentTime < c.end)
    if (!current) {
      shaka.seekTo(chapters[0].start)
      showOsd(`Chapter: ${chapters[0].title}`, 'chapters')
      return
    }
    const idx = chapters.indexOf(current)
    if (idx < chapters.length - 1) {
      const next = chapters[idx + 1]
      shaka.seekTo(next.start)
      showOsd(`Chapter: ${next.title}`, 'chapters')
    }
  }, [chapters, shaka, showOsd])

  useImperativeHandle(
    ref,
    (): PlayerHandle => ({
      seekTo: shaka.seekTo,
      seekBy: shaka.seekBy,
      getCurrentTime: () => videoRef.current?.currentTime ?? 0,
      play: () => videoRef.current?.play().catch(() => undefined),
      pause: () => videoRef.current?.pause(),
      nextChapter: seekToNextChapter,
      previousChapter: seekToPreviousChapter,
      unskip: (segment: SponsorSegment) => {
        skipRef.current.set(segment.uuid, 'unskipped')
        shaka.seekTo(segment.segment[0])
      }
    }),
    [shaka.seekTo, shaka.seekBy, seekToNextChapter, seekToPreviousChapter]
  )

  const media = props.mediaSession
  const mediaHandlers = useMemo(
    () => ({
      play: () => videoRef.current?.play().catch(() => undefined),
      pause: () => videoRef.current?.pause(),
      seekBackward: (seconds: number) => shaka.seekBy(-seconds),
      seekForward: (seconds: number) => shaka.seekBy(seconds),
      seekTo: (time: number) => shaka.seekTo(time),
      previous: media?.onPreviousTrack ?? seekToPreviousChapter,
      next: media?.onNextTrack ?? seekToNextChapter
    }),
    [shaka.seekBy, shaka.seekTo, media?.onPreviousTrack, media?.onNextTrack, seekToPreviousChapter, seekToNextChapter]
  )

  useMediaSession(
    {
      title: media?.title ?? props.videoId,
      artist: media?.artist ?? '',
      album: media?.album,
      artwork: media?.artwork ?? props.poster ?? null,
      playing: shaka.playing,
      position: shaka.currentTime,
      duration: shaka.duration,
      playbackRate: audioGraph.rate,
      active: Boolean(media) && shaka.status === 'ready'
    },
    mediaHandlers
  )

  const closeMenu = useCallback((): void => {
    setMenu(null)
    setMenuAnchor(null)
  }, [])

  const toggleMenu = useCallback(
    (kind: MenuKind, element: HTMLElement): void => {
      autoHide.clearTimer()
      autoHide.revealControls(true)
      if (menu === kind) {
        closeMenu()
        return
      }
      setMenu(kind)
      setMenuAnchor(element)
    },
    [menu, closeMenu, autoHide]
  )

  useEffect(() => {
    if (isMini && menu !== null) closeMenu()
  }, [isMini, menu, closeMenu])

  usePlayerHotkeys({
    containerRef,
    duration: shaka.duration,
    volume: audioGraph.volume,
    chapters,
    isLive: liveStream,
    menuOpen: menu !== null,
    hasError: shaka.status === 'error',
    fullscreen,
    isMini,
    debugConsoleOpen: showDebugConsole,
    onToggleDebugConsole: toggleDebugConsole,
    onExpand,
    onClose,
    onDismissError: shaka.dismissError,
    onExitFullscreen: exitFullscreen,
    onGoToLive: shaka.goToLive,
    onTogglePlay: shaka.togglePlay,
    onSeekBy: shaka.seekBy,
    onSeekTo: shaka.seekTo,
    onPreviousChapter: seekToPreviousChapter,
    onNextChapter: seekToNextChapter,
    onChangeVolume: audioGraph.changeVolume,
    onToggleMute: audioGraph.toggleMute,
    onToggleFullscreen: toggleFullscreen,
    onToggleCaptions: shaka.toggleCaptions,
    onTogglePip: togglePip,
    onToggleLoop: toggleLoop,
    onStepSpeed: audioGraph.stepSpeed,
    onCloseMenu: closeMenu,
    onRevealControls: () => autoHide.revealControls(false),
    onPreviousVideo: props.playlistNavigation?.onPrevious,
    onNextVideo: props.playlistNavigation?.onNext
  })

  const { handlePlayerClick, handlePlayerDoubleClick } = useStagePointerGestures({
    isMini,
    menuRef,
    closeMenu,
    togglePlay: shaka.togglePlay,
    toggleFullscreen
  })

  const isControlsVisible = autoHide.controlsVisible || menu !== null
  const isCursorHidden =
    autoHide.cursorHidden &&
    shaka.playing &&
    !shaka.busy &&
    shaka.status === 'ready' &&
    !isMini &&
    menu === null &&
    !scrubbingRef.current

  const subtitleVars = useMemo<React.CSSProperties>(() => {
    const resting = Math.max(SUBTITLE_RESTING_GAP, Math.round(stageHeight * 0.04))
    const bottom = isControlsVisible
      ? Math.max(resting, controlsHeight + SUBTITLE_CLEARANCE)
      : resting
    return {
      '--subtitles-bottom': `${bottom}px`,
      ...subtitleCssVars(subtitleStyle, stageHeight)
    } as React.CSSProperties
  }, [controlsHeight, isControlsVisible, stageHeight, subtitleStyle])

  const liveSeekWindow = useMemo(
    () =>
      liveStream && shaka.liveWindow
        ? { ...shaka.liveWindow, behind: shaka.behindLive }
        : null,
    [liveStream, shaka.liveWindow, shaka.behindLive]
  )

  const currentChapter = useMemo(() => {
    if (!chapters.length || !isControlsVisible) return null
    const time = shaka.currentTime
    return (
      chapters.find((c) => time >= c.start && time < c.end) ??
      (time < chapters[0].start ? null : chapters[chapters.length - 1])
    )
  }, [chapters, shaka.currentTime, isControlsVisible])

  const onSelectHeightMenu = useCallback(
    (h: number) => {
      shaka.selectHeight(h)
      closeMenu()
    },
    [shaka.selectHeight, closeMenu]
  )
  const onTranslateCaptionMenu = useCallback(
    (code: string, name: string) => {
      void shaka.translateCaption(code, name)
      closeMenu()
    },
    [shaka.translateCaption, closeMenu]
  )
  const onSelectCaptionMenu = useCallback(
    (id: number | null) => {
      shaka.selectCaption(id)
      closeMenu()
    },
    [shaka.selectCaption, closeMenu]
  )
  const onSelectAudioMenu = useCallback(
    (code: string) => {
      shaka.selectAudio(code)
      closeMenu()
    },
    [shaka.selectAudio, closeMenu]
  )
  const onSelectAudioTierMenu = useCallback(
    (tier: string | null) => {
      shaka.selectAudioTier(tier)
      closeMenu()
    },
    [shaka.selectAudioTier, closeMenu]
  )

  const menuPresence = usePresence(menu !== null, 200)
  const debugPresence = usePresence(showDebugConsole, 180)
  const subtitleLoadingPresence = usePresence(shaka.captionsLoading && shaka.textVisible, 160)
  const errorPresence = usePresence(shaka.status === 'error', 170)

  return (
    <div
      ref={containerRef}
      className={`player${fullscreen ? ' player--fullscreen' : ''}${
        isCursorHidden ? ' player--hide-cursor' : ''
      }`}
      style={subtitleVars}
      onClick={handlePlayerClick}
      onDoubleClick={handlePlayerDoubleClick}
      onPointerMove={autoHide.handlePointerMove}
      onPointerDown={autoHide.handlePointerDown}
      onPointerEnter={autoHide.handlePointerEnter}
      onPointerLeave={autoHide.handlePointerLeave}
      onFocus={() => autoHide.revealControls(false)}
    >
      <video ref={videoRef} className="player__video" playsInline />
      {poster && (
        <img
          className={`player__poster${posterVisible ? '' : ' player__poster--hidden'}`}
          src={poster}
          alt=""
        />
      )}

      {(shaka.status === 'loading' || shaka.busy) && shaka.status !== 'error' && (
        <div className="player__center">
          <Spinner />
          {shaka.statusText !== '' && <div className="player__status">{shaka.statusText}</div>}
        </div>
      )}

      {subtitleLoadingPresence.mounted && (
        <div
          className="player__subtitle-loading"
          data-state={subtitleLoadingPresence.state}
          onAnimationEnd={subtitleLoadingPresence.onAnimationEnd}
          role="status"
          aria-live="polite"
        >
          <Spinner className="spinner--sm" />
          <span>Loading subtitles…</span>
        </div>
      )}

      {errorPresence.mounted && (
        <PlayerErrorOverlay
          isMini={isMini}
          state={errorPresence.state}
          errorTitle={shaka.errorTitle}
          errorMsg={shaka.errorMsg}
          errorCode={shaka.errorCode}
          fullscreen={fullscreen}
          onRetry={shaka.retryPlayback}
          onDismiss={shaka.dismissError}
          onToggleFullscreen={toggleFullscreen}
          onOpenDebugConsole={() => setShowDebugConsole(true)}
          onNextVideo={props.playlistNavigation?.onNext}
          onAnimationEnd={errorPresence.onAnimationEnd}
        />
      )}

      {shaka.status === 'ready' && (
        <>
          <div className="player__stage" />
          <PlayerOsd osd={osd} isMini={isMini} />

          {isMini ? (
            <MiniPlayerControls
              playing={shaka.playing}
              currentTime={shaka.currentTime}
              duration={shaka.duration}
              isLive={liveStream}
              liveWindow={liveSeekWindow}
              buffered={shaka.buffered}
              chapters={visibleChapters}
              segments={visibleSegments}
              title={title}
              author={author}
              visible={isControlsVisible}
              playlistNavigation={props.playlistNavigation}
              onTogglePlay={shaka.togglePlay}
              onSeek={shaka.seekTo}
              onScrubStart={autoHide.onScrubStart}
              onScrubEnd={autoHide.onScrubEnd}
              onExpand={onExpand}
              onClose={onClose}
              onHeaderPointerDown={props.onMiniHeaderPointerDown}
              onResizePointerDown={props.onMiniResizePointerDown}
            />
          ) : (
            <>
              <div
                className={`player__center player__center--play${
                  !shaka.playing && !shaka.busy ? ' player__center--play-visible' : ''
                }`}
                aria-hidden={shaka.playing || shaka.busy}
              >
                <button
                  type="button"
                  className="player__big-play"
                  aria-label="Play"
                  tabIndex={!shaka.playing && !shaka.busy ? 0 : -1}
                >
                  <Icon name="play" size={34} />
                </button>
              </div>

              <div
                ref={setOverlayEl}
                className={`player__overlay${isControlsVisible ? '' : ' player__overlay--hidden'}`}
                inert={!isControlsVisible || undefined}
              >
                <SeekBar
                  duration={shaka.duration}
                  currentTime={shaka.currentTime}
                  buffered={shaka.buffered}
                  chapters={visibleChapters}
                  segments={visibleSegments}
                  live={liveSeekWindow}
                  onSeek={shaka.seekTo}
                  onScrubStart={autoHide.onScrubStart}
                  onScrubEnd={autoHide.onScrubEnd}
                />

                <PlayerControls
                  playing={shaka.playing}
                  muted={audioGraph.muted}
                  volume={audioGraph.volume}
                  displayTime={shaka.currentTime}
                  duration={shaka.duration}
                  isLive={liveStream}
                  behindLive={shaka.behindLive}
                  hasChapters={visibleChapters.length > 0}
                  currentChapter={currentChapter}
                  textTracks={shaka.textTracks}
                  textVisible={shaka.textVisible}
                  audioTracks={shaka.audioTracks}
                  skipSilence={liveStream ? false : skipSilence}
                  sleepTimerActive={sleepTimerMinutes !== null}
                  loop={loop}
                  fullscreen={fullscreen}
                  activeMenu={menu}
                  playlistNavigation={props.playlistNavigation}
                  onTogglePlay={shaka.togglePlay}
                  onToggleMute={audioGraph.toggleMute}
                  onChangeVolume={audioGraph.changeVolume}
                  onToggleMenu={toggleMenu}
                  onTogglePip={togglePip}
                  onToggleFullscreen={toggleFullscreen}
                  onGoToLive={shaka.goToLive}
                />
              </div>

              {menuPresence.mounted && (
                <PlayerMenus
                  menu={menu}
                  menuAnchor={menuAnchor}
                  onClose={closeMenu}
                  isLive={liveStream}
                  rate={audioGraph.rate}
                  onChangeRate={audioGraph.changeRate}
                  preservePitch={preservePitch}
                  onTogglePitch={audioGraph.togglePitch}
                  skipSilence={liveStream ? false : skipSilence}
                  onToggleSkipSilence={audioGraph.toggleSkipSilence}
                  loop={loop}
                  onToggleLoop={toggleLoop}
                  levelHeights={shaka.levelHeights}
                  selectedHeight={shaka.selectedHeight}
                  selectedAudioTier={shaka.selectedAudioTier}
                  onSelectStream={shaka.selectStream}
                  onSelectHeight={onSelectHeightMenu}
                  textTracks={shaka.textTracks}
                  textVisible={shaka.textVisible}
                  activeTextId={shaka.activeTextId}
                  onSelectCaption={onSelectCaptionMenu}
                  translationLanguages={translationLanguages}
                  activeTranslationLang={shaka.activeTranslationLang}
                  captionsLoading={shaka.captionsLoading}
                  onTranslateCaption={onTranslateCaptionMenu}
                  subtitleStyle={subtitleStyle}
                  onSubtitleStyleChange={onSubtitleStyleChange}
                  audioTracks={shaka.audioTracks}
                  audioLanguages={shaka.audioLanguages}
                  selectedAudioLang={shaka.selectedAudioLang}
                  audioTiers={shaka.audioTiers}
                  isOriginalLanguage={shaka.isOriginalLanguage}
                  onSelectAudio={onSelectAudioMenu}
                  onSelectAudioTier={onSelectAudioTierMenu}
                  onOpenMenu={(kind) => setMenu(kind)}
                  onTogglePip={togglePip}
                  sleepTimerMinutes={sleepTimerMinutes}
                  sleepTimerRemainingSec={sleepTimerRemainingSec}
                  onSetSleepTimer={handleSetSleepTimer}
                  showDebugConsole={showDebugConsole}
                  onToggleDebugConsole={toggleDebugConsole}
                  videoId={videoId}
                  currentTime={shaka.currentTime}
                  chapters={visibleChapters}
                  onSeekTo={shaka.seekTo}
                />
              )}
            </>
          )}
        </>
      )}

      {debugPresence.mounted && (
        <DebugConsoleBridge
          getStats={shaka.getStreamStats}
          closing={debugPresence.closing}
          onAnimationEnd={debugPresence.onAnimationEnd}
          onClose={() => setShowDebugConsole(false)}
        />
      )}
    </div>
  )
})
