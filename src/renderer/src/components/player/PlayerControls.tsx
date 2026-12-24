import { memo, useCallback, useEffect, useState } from 'react'
import { Icon } from '../Icons'
import { Slider } from '../Slider'
import { formatTime as fmt } from '../../lib/format'
import type { AudioTrack, Chapter, MenuKind, PlaylistNavigation, TextTrack } from './types'

export interface PlayerControlsProps {
  playing: boolean
  muted: boolean
  volume: number
  displayTime: number
  duration: number
  isLive: boolean
  behindLive: number
  hasChapters: boolean
  currentChapter: Chapter | null
  textTracks: TextTrack[]
  textVisible: boolean
  audioTracks: AudioTrack[]
  skipSilence: boolean
  sleepTimerActive?: boolean
  loop?: boolean
  fullscreen: boolean
  activeMenu?: MenuKind | null
  playlistNavigation?: PlaylistNavigation | null
  onTogglePlay: () => void
  onToggleMute: () => void
  onChangeVolume: (volume: number) => void
  onToggleMenu: (kind: MenuKind, anchor: HTMLElement) => void
  onTogglePip: () => void
  onToggleFullscreen: () => void
  onGoToLive: () => void
}

const LIVE_BEHIND_THRESHOLD = 8
const LIVE_RECOVER_THRESHOLD = 4.5

export const PlayerControls = memo(function PlayerControls({
  playing,
  muted,
  volume,
  displayTime,
  duration,
  isLive,
  behindLive,
  hasChapters,
  currentChapter,
  textTracks,
  textVisible,
  audioTracks,
  skipSilence,
  sleepTimerActive,
  loop = false,
  fullscreen,
  activeMenu,
  playlistNavigation,
  onTogglePlay,
  onToggleMute,
  onChangeVolume,
  onToggleMenu,
  onTogglePip,
  onToggleFullscreen,
  onGoToLive
}: PlayerControlsProps): React.JSX.Element {
  const [isBehind, setIsBehind] = useState(false)

  useEffect(() => {
    if (!isLive) {
      setIsBehind(false)
      return
    }
    if (!isBehind && behindLive > LIVE_BEHIND_THRESHOLD) {
      setIsBehind(true)
    } else if (isBehind && behindLive <= LIVE_RECOVER_THRESHOLD) {
      setIsBehind(false)
    }
  }, [isLive, behindLive, isBehind])

  const handleGoToLive = useCallback(() => {
    setIsBehind(false)
    onGoToLive()
  }, [onGoToLive])

  const settingsHints = [
    sleepTimerActive ? 'Sleep timer active' : null,
    !isLive && skipSilence ? 'Skip silence active' : null,
    !isLive && loop ? 'Loop active' : null
  ].filter(Boolean)
  const settingsTitle =
    settingsHints.length > 0
      ? `Playback settings (${settingsHints.join(', ')})`
      : 'Playback settings'

  return (
    <div className="player__controls">
      {playlistNavigation && (
        <button
          type="button"
          className="icon-btn player__btn--tonal"
          aria-label="Previous video"
          title="Previous video (Shift+P)"
          disabled={!playlistNavigation.hasPrevious}
          onClick={playlistNavigation.onPrevious}
        >
          <Icon name="skipPrevious" size={20} />
        </button>
      )}

      <button
        type="button"
        className="icon-btn player__btn--hero"
        aria-label={playing ? 'Pause' : 'Play'}
        title={playing ? 'Pause (Space)' : 'Play (Space)'}
        onClick={onTogglePlay}
      >
        <Icon name={playing ? 'pause' : 'play'} size={24} />
      </button>

      {playlistNavigation && (
        <button
          type="button"
          className="icon-btn player__btn--tonal"
          aria-label="Next video"
          title="Next video (Shift+N)"
          disabled={!playlistNavigation.hasNext}
          onClick={playlistNavigation.onNext}
        >
          <Icon name="skipNext" size={20} />
        </button>
      )}

      <div className="player__volume">
        <button
          type="button"
          className="icon-btn player__btn--tonal"
          aria-label={muted ? 'Unmute' : 'Mute'}
          title={muted ? 'Unmute (M)' : 'Mute (M)'}
          onClick={onToggleMute}
        >
          <Icon name={muted || volume === 0 ? 'volumeOff' : 'volume'} size={22} />
        </button>
        <div className="player__volume-slider">
          <Slider
            size="sm"
            min={0}
            max={3}
            step={0.05}
            value={muted ? 0 : volume}
            accent={volume > 1 ? 'tertiary' : 'primary'}
            onChange={onChangeVolume}
            aria-label="Volume"
            aria-valuetext={`${Math.round((muted ? 0 : volume) * 100)} percent${
              volume > 1 ? ', amplified' : ''
            }`}
          />
          <span
            className={`player__volume-value${
              volume > 1 ? ' player__volume-value--boosted' : ''
            }`}
          >
            {Math.round((muted ? 0 : volume) * 100)}%
          </span>
        </div>
      </div>

      {isLive ? (
        <>
          {isBehind ? (
            <button
              type="button"
              className="player__live-pill player__live-pill--behind"
              title="Behind live — click to jump to live edge"
              onClick={handleGoToLive}
            >
              LIVE
            </button>
          ) : (
            <span className="player__live-pill" title="Playing at the live edge">
              LIVE
            </span>
          )}
          {isBehind && (
            <button
              type="button"
              className="player__go-live"
              onClick={handleGoToLive}
              title="Jump to the live edge (End)"
            >
              {behindLive >= 60
                ? `${fmt(Math.round(behindLive))} behind`
                : `${Math.round(behindLive)}s behind`}{' '}
              — go live
            </button>
          )}
        </>
      ) : (
        <span className="player__time">
          <span className="player__time-current">{fmt(displayTime)}</span>
          <span className="player__time-total"> / {fmt(duration)}</span>
        </span>
      )}

      {hasChapters && currentChapter && (
        <button
          type="button"
          className={`player__chapter-indicator${activeMenu === 'chapters' ? ' player__chapter-indicator--active' : ''}`}
          aria-haspopup="menu"
          aria-expanded={activeMenu === 'chapters'}
          title={`Chapters — ${currentChapter.title}`}
          aria-label={`Current chapter: ${currentChapter.title}. Open chapters`}
          onClick={(event) => onToggleMenu('chapters', event.currentTarget)}
        >
          <span className="player__chapter-sep">•</span>
          <span className="player__chapter-title">{currentChapter.title}</span>
          <Icon name="up" size={14} className="player__chapter-chevron" />
        </button>
      )}

      <div className="player__spacer" />

      <div className="player__controls-right">
        {textTracks.length > 0 && (
          <button
            type="button"
            className={`icon-btn player__btn--tonal player__btn--secondary${textVisible ? ' icon-btn--active' : ''}`}
            aria-label={textVisible ? 'Subtitles (on)' : 'Subtitles (off)'}
            title="Subtitles (C)"
            aria-haspopup="menu"
            aria-expanded={activeMenu === 'captions'}
            onClick={(event) => onToggleMenu('captions', event.currentTarget)}
          >
            <Icon name="captions" size={22} />
          </button>
        )}

        <button
          type="button"
          className={`icon-btn player__btn--tonal${settingsHints.length > 0 ? ' icon-btn--active' : ''}`}
          aria-label={settingsTitle}
          title={settingsTitle}
          aria-haspopup="menu"
          aria-expanded={activeMenu === 'settings'}
          onClick={(event) => onToggleMenu('settings', event.currentTarget)}
        >
          <Icon name="tune" size={22} />
        </button>

        {audioTracks.length > 0 && (
          <button
            type="button"
            className="icon-btn player__btn--tonal player__btn--secondary"
            aria-label="Audio track"
            title="Audio track"
            aria-haspopup="menu"
            aria-expanded={activeMenu === 'audio'}
            onClick={(event) => onToggleMenu('audio', event.currentTarget)}
          >
            <Icon name="volume" size={22} />
          </button>
        )}

        <button
          type="button"
          className="icon-btn player__btn--tonal player__btn--secondary"
          aria-label="Quality"
          title="Quality"
          aria-haspopup="menu"
          aria-expanded={activeMenu === 'quality'}
          onClick={(event) => onToggleMenu('quality', event.currentTarget)}
        >
          <Icon name="hd" size={22} />
        </button>

        <button
          type="button"
          className="icon-btn player__btn--tonal player__btn--secondary"
          aria-label="Picture in picture"
          title="Picture in picture (I)"
          onClick={onTogglePip}
        >
          <Icon name="pip" size={22} />
        </button>

        <button
          type="button"
          className="icon-btn player__btn--tonal player__btn--more"
          aria-label="More options"
          title="More options"
          aria-haspopup="menu"
          aria-expanded={activeMenu === 'more'}
          onClick={(event) => onToggleMenu('more', event.currentTarget)}
        >
          <Icon name="more" size={22} />
        </button>

        <button
          type="button"
          className="icon-btn player__btn--tonal"
          aria-label={fullscreen ? 'Exit fullscreen' : 'Fullscreen'}
          title={fullscreen ? 'Exit fullscreen (F)' : 'Fullscreen (F)'}
          onClick={onToggleFullscreen}
        >
          <Icon name={fullscreen ? 'fullscreenExit' : 'fullscreen'} size={22} />
        </button>
      </div>
    </div>
  )
})
