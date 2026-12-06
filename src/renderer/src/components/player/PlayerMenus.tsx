import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '../Icons'
import { Menu, MenuItem } from '../Menu'
import { SliderField } from '../SliderField'
import { SubtitleStyleControls } from '../SubtitleStyleControls'
import { Switch } from '../Switch'
import { PLAYBACK_SPEEDS as SPEEDS } from '../../../../shared/media'
import { useCopyLink, videoUrl } from '../../lib/copyLink'
import { formatTime } from '../../lib/format'
import {
  sameLanguage,
  type AudioTrack,
  type Chapter,
  type MenuKind,
  type SubtitleStyle,
  type TextTrack,
  type TranslationLanguage
} from './types'

export interface PlayerMenusProps {
  menu: MenuKind | null
  menuAnchor: HTMLElement | null
  onClose: () => void
  isLive?: boolean
  // Settings menu props
  rate: number
  onChangeRate: (rate: number) => void
  preservePitch: boolean
  onTogglePitch: () => void
  skipSilence: boolean
  onToggleSkipSilence: () => void
  loop?: boolean
  onToggleLoop?: () => void
  // Quality menu props
  levelHeights: { height: number; bandwidth: number }[]
  selectedHeight: number | null
  selectedAudioTier: string | null
  onSelectStream: (height: number | null, audioTier: string | null) => void
  onSelectHeight: (height: number) => void
  // Captions menu props
  textTracks: TextTrack[]
  textVisible: boolean
  activeTextId: number | null
  onSelectCaption: (id: number | null) => void
  subtitleStyle: SubtitleStyle
  onSubtitleStyleChange: (style: SubtitleStyle) => void
  translationLanguages?: TranslationLanguage[]
  activeTranslationLang?: string | null
  onTranslateCaption?: (targetCode: string, targetName: string) => void
  captionsLoading?: boolean
  // Audio menu props
  audioTracks: AudioTrack[]
  audioLanguages: { code: string; label: string }[]
  selectedAudioLang: string | null
  audioTiers: readonly string[]
  isOriginalLanguage: (code: string) => boolean
  onSelectAudio: (code: string) => void
  onSelectAudioTier: (tier: string | null) => void
  onOpenMenu?: (kind: MenuKind) => void
  onTogglePip?: () => void
  sleepTimerMinutes?: number | null
  sleepTimerRemainingSec?: number | null
  onSetSleepTimer?: (minutes: number | null) => void
  showDebugConsole?: boolean
  onToggleDebugConsole?: () => void
  videoId?: string
  currentTime?: number
  chapters?: Chapter[]
  onSeekTo?: (time: number) => void
}

export const PlayerMenus = memo(function PlayerMenus({
  menu,
  menuAnchor,
  onClose,
  isLive = false,
  rate,
  onChangeRate,
  preservePitch,
  onTogglePitch,
  skipSilence,
  onToggleSkipSilence,
  loop = false,
  onToggleLoop,
  levelHeights,
  selectedHeight,
  selectedAudioTier,
  onSelectStream,
  onSelectHeight,
  textTracks,
  textVisible,
  activeTextId,
  onSelectCaption,
  subtitleStyle,
  onSubtitleStyleChange,
  translationLanguages,
  activeTranslationLang,
  onTranslateCaption,
  captionsLoading,
  audioTracks,
  audioLanguages,
  selectedAudioLang,
  audioTiers,
  isOriginalLanguage,
  onSelectAudio,
  onSelectAudioTier,
  onOpenMenu,
  onTogglePip,
  sleepTimerMinutes,
  sleepTimerRemainingSec,
  onSetSleepTimer,
  showDebugConsole,
  onToggleDebugConsole,
  videoId,
  currentTime = 0,
  chapters = [],
  onSeekTo
}: PlayerMenusProps): React.JSX.Element {
  const copyLink = useCopyLink()
  const safeRate = Number.isFinite(rate) && rate >= 0.25 ? rate : 1
  const sleepTimerSliderValue =
    sleepTimerRemainingSec != null && sleepTimerMinutes != null && sleepTimerMinutes > 0
      ? Math.max(1, Math.ceil(sleepTimerRemainingSec / 60))
      : sleepTimerMinutes != null && sleepTimerMinutes > 0
        ? sleepTimerMinutes
        : 30

  const [captionsSubmenu, setCaptionsSubmenu] = useState<'main' | 'translate'>('main')
  const [translateSearch, setTranslateSearch] = useState('')

  const nativeTracks = useMemo(
    () => textTracks.filter((t) => !t.label?.toLowerCase().includes('auto-translated')),
    [textTracks]
  )
  const canAutoTranslate = useMemo(
    () =>
      !isLive &&
      nativeTracks.length > 0 &&
      Boolean(translationLanguages && translationLanguages.length > 0),
    [isLive, nativeTracks.length, translationLanguages]
  )

  const prevMenuRef = useRef<MenuKind | null>(menu)
  useEffect(() => {
    const prevMenu = prevMenuRef.current
    prevMenuRef.current = menu
    if (!canAutoTranslate || (menu !== null && menu !== 'captions')) {
      setCaptionsSubmenu('main')
      setTranslateSearch('')
    } else if (menu === 'captions' && prevMenu !== 'captions') {
      setCaptionsSubmenu('main')
      setTranslateSearch('')
    }
  }, [menu, canAutoTranslate])

  const filteredLanguages = useMemo(() => {
    if (!translationLanguages) return []
    const q = translateSearch.trim().toLowerCase()
    if (!q) return translationLanguages
    return translationLanguages.filter(
      (l) => l.name.toLowerCase().includes(q) || l.languageCode.toLowerCase().includes(q)
    )
  }, [translationLanguages, translateSearch])

  return (
    <>
      {/* 1. Playback Settings Sheet */}
      <Menu
        anchor={menuAnchor}
        open={menu === 'settings'}
        onClose={onClose}
        align="end"
        gap={14}
        prefer="above"
        className="sheet menu--playback-settings"
      >
        <div className="sheet__title">Playback settings</div>

        <div className="sheet__row sheet__row--stack">
          <div className="sheet__row-head">
            <span className="sheet__label">Speed</span>
            <span className="sheet__value">
              {safeRate === 1 ? 'Normal' : `${safeRate.toFixed(2)}×`}
            </span>
          </div>
          <div className="speed-chips">
            {SPEEDS.map((s) => (
              <button
                key={s}
                className={`speed-chips__chip${safeRate === s ? ' speed-chips__chip--active' : ''}`}
                onClick={() => onChangeRate(s)}
              >
                {s === 1 ? 'Normal' : `${s}×`}
              </button>
            ))}
          </div>
          <SliderField
            value={safeRate}
            min={0.25}
            max={5}
            step={0.05}
            precision={2}
            suffix="×"
            label="Playback speed"
            onChange={onChangeRate}
          />
        </div>

        {/* Sleep Timer */}
        <div className="sheet__row sheet__row--stack">
          <div className="sheet__row-head" style={{ alignItems: 'center' }}>
            <div>
              <span className="sheet__label">Sleep timer</span>
              <div
                className="sheet__value"
                style={{
                  fontSize: '12px',
                  fontWeight: 600,
                  marginTop: '1px',
                  color: sleepTimerMinutes == null ? 'var(--on-surface-variant)' : 'var(--primary)',
                  opacity: sleepTimerMinutes == null ? 0.75 : 1
                }}
              >
                {sleepTimerMinutes == null
                  ? 'Off'
                  : sleepTimerMinutes === -1
                    ? `End of video${sleepTimerRemainingSec != null ? ` (${formatTime(sleepTimerRemainingSec)} remaining)` : ''}`
                    : sleepTimerRemainingSec != null
                      ? `${formatTime(sleepTimerRemainingSec)} remaining`
                      : `${sleepTimerMinutes}m`}
              </div>
            </div>
            <Switch
              on={sleepTimerMinutes != null}
              label="Sleep timer"
              onClick={() => {
                if (sleepTimerMinutes != null) {
                  onSetSleepTimer?.(null)
                } else {
                  onSetSleepTimer?.(30)
                }
              }}
            />
          </div>
          <div style={{ marginTop: '4px', marginBottom: '4px' }}>
            <SliderField
              value={sleepTimerSliderValue}
              min={1}
              max={120}
              step={1}
              precision={0}
              suffix="m"
              label="Timer duration"
              onChange={(m) => onSetSleepTimer?.(m)}
            />
          </div>
          <div className="speed-chips sleep-chips">
            {[15, 30, 45, 60, -1].map((m) => (
              <button
                key={m}
                className={`speed-chips__chip${sleepTimerMinutes === m ? ' speed-chips__chip--active' : ''}`}
                onClick={() => onSetSleepTimer?.(m)}
              >
                {m === -1 ? 'End' : `${m}m`}
              </button>
            ))}
          </div>
        </div>

        <div className="sheet__row sheet__row--toggle">
          <div>
            <div className="sheet__label">Preserve pitch</div>
            <div className="sheet__hint">Keep audio pitch when changing speed.</div>
          </div>
          <Switch
            on={preservePitch}
            label="Preserve pitch"
            onClick={onTogglePitch}
          />
        </div>

        {!isLive && (
          <div className="sheet__row sheet__row--toggle">
            <div>
              <div className="sheet__label">Skip silence</div>
              <div className="sheet__hint">Fast-forward through silent passages.</div>
            </div>
            <Switch
              on={skipSilence}
              label="Skip silence"
              onClick={onToggleSkipSilence}
            />
          </div>
        )}

        {!isLive && onToggleLoop && (
          <div className="sheet__row sheet__row--toggle">
            <div>
              <div className="sheet__label">Loop video</div>
              <div className="sheet__hint">Replay automatically when finished.</div>
            </div>
            <Switch
              on={loop}
              label="Loop video"
              onClick={onToggleLoop}
            />
          </div>
        )}

        <div className="sheet__row sheet__row--toggle">
          <div>
            <div className="sheet__label">Debug log</div>
            <div className="sheet__hint">Show real-time technical playback log console (D).</div>
          </div>
          <Switch
            on={showDebugConsole ?? false}
            label="Debug log"
            onClick={() => {
              onToggleDebugConsole?.()
              onClose()
            }}
          />
        </div>

        {videoId && (
          <div className="sheet__row sheet__row--toggle">
            <div>
              <div className="sheet__label">
                {!isLive && currentTime >= 1 ? `Copy link at ${formatTime(currentTime)}` : 'Copy video link'}
              </div>
              <div className="sheet__hint">Copy shareable URL to your clipboard.</div>
            </div>
            <button
              type="button"
              className="btn btn--tonal btn--sm"
              onClick={() => {
                const timestamped = !isLive && currentTime >= 1 ? Math.floor(currentTime) : null
                copyLink(
                  videoUrl(videoId, timestamped),
                  timestamped != null
                    ? `Copied link at ${formatTime(timestamped)}`
                    : 'Link copied to clipboard'
                )
                onClose()
              }}
            >
              <Icon name="link" size={16} />
              Copy
            </button>
          </div>
        )}
      </Menu>

      {/* 2. Quality Menu */}
      <Menu
        anchor={menuAnchor}
        open={menu === 'quality'}
        onClose={onClose}
        align="end"
        gap={36}
        prefer="above"
        title="Quality"
        checkable
      >
        <MenuItem
          label="Auto"
          selected={selectedHeight == null && selectedAudioTier == null}
          onSelect={() => {
            onSelectStream(null, null)
            onClose()
          }}
        />
        {levelHeights.map((level) => (
          <MenuItem
            key={level.height}
            label={`${level.height}p`}
            selected={selectedHeight === level.height}
            onSelect={() => onSelectHeight(level.height)}
          />
        ))}
      </Menu>

      {/* 3. Subtitles / Captions Menu */}
      {captionsSubmenu === 'translate' ? (
        <Menu
          anchor={menuAnchor}
          open={menu === 'captions'}
          onClose={onClose}
          align="end"
          gap={36}
          prefer="above"
          title="Auto-translate"
          className="menu--translate"
          checkable
          header={
            <>
              <MenuItem
                icon="chevronLeft"
                label="Back to Subtitles"
                onSelect={() => setCaptionsSubmenu('main')}
              />
              <div className="menu__divider" />
              <div className="menu-search">
                <Icon name="search" size={16} className="menu-search__icon" />
                <input
                  type="text"
                  className="menu-search__input"
                  placeholder="Search languages…"
                  aria-label="Search languages"
                  value={translateSearch}
                  onChange={(e) => setTranslateSearch(e.target.value)}
                  onKeyDown={(e) => e.stopPropagation()}
                  autoFocus
                />
                {translateSearch && (
                  <button
                    type="button"
                    className="menu-search__clear"
                    aria-label="Clear search"
                    onClick={() => setTranslateSearch('')}
                  >
                    <Icon name="close" size={14} />
                  </button>
                )}
              </div>
            </>
          }
        >
          {filteredLanguages.length === 0 ? (
            <div className="menu__item menu__item--empty">No matching languages</div>
          ) : (
            filteredLanguages.map((lang) => (
              <MenuItem
                key={lang.languageCode}
                label={lang.name}
                selected={activeTranslationLang === lang.languageCode}
                loading={captionsLoading && activeTranslationLang === lang.languageCode}
                onSelect={() => {
                  onTranslateCaption?.(lang.languageCode, lang.name)
                  setCaptionsSubmenu('main')
                }}
              />
            ))
          )}
        </Menu>
      ) : (
        <Menu
          anchor={menuAnchor}
          open={menu === 'captions'}
          onClose={onClose}
          align="end"
          gap={36}
          prefer="above"
          title="Subtitles"
          checkable
        >
          <MenuItem
            label="Off"
            selected={!textVisible}
            onSelect={() => onSelectCaption(null)}
          />
          {nativeTracks.length === 0 ? (
            <div className="menu__item menu__item--empty">No subtitles available</div>
          ) : (
            nativeTracks.map((track, index) => (
              <MenuItem
                key={track.id ?? `${track.language}-${track.label}-${index}`}
                label={track.label || track.language}
                selected={textVisible && activeTextId === track.id && !activeTranslationLang}
                loading={
                  captionsLoading &&
                  textVisible &&
                  activeTextId === track.id &&
                  !activeTranslationLang
                }
                onSelect={() => onSelectCaption(track.id)}
              />
            ))
          )}
          {canAutoTranslate && (
            <MenuItem
              icon="translate"
              label="Auto-translate"
              hint={
                activeTranslationLang
                  ? (translationLanguages?.find((l) => l.languageCode === activeTranslationLang)?.name ??
                    activeTranslationLang)
                  : undefined
              }
              selected={textVisible && Boolean(activeTranslationLang)}
              loading={captionsLoading && textVisible && Boolean(activeTranslationLang)}
              onSelect={() => setCaptionsSubmenu('translate')}
            />
          )}
          <div className="menu__divider" />
          <div className="menu__title">Appearance</div>
          {/* No preview here: the real captions are on screen right behind the
              panel, and a second sample would push the popover into a scroll. */}
          <SubtitleStyleControls
            style={subtitleStyle}
            onChange={onSubtitleStyleChange}
            showPreview={false}
          />
        </Menu>
      )}

      {/* 4. Audio Tracks Menu */}
      <Menu
        anchor={menuAnchor}
        open={menu === 'audio'}
        onClose={onClose}
        align="end"
        gap={36}
        prefer="above"
        title="Audio"
        checkable
      >
        {audioLanguages.map((entry) => (
          <MenuItem
            key={entry.code}
            label={entry.label}
            hint={
              isOriginalLanguage(entry.code) && audioLanguages.length > 1
                ? 'original'
                : undefined
            }
            selected={sameLanguage(selectedAudioLang, entry.code)}
            onSelect={() => onSelectAudio(entry.code)}
          />
        ))}
        {audioTiers.length > 1 && (
          <>
            <div className="menu__divider" />
            <div className="menu__title">Audio quality</div>
            <MenuItem
              label="Auto"
              selected={selectedAudioTier == null}
              onSelect={() => onSelectAudioTier(null)}
            />
            {audioTiers.map((tier) => (
              <MenuItem
                key={tier}
                label={tier}
                selected={selectedAudioTier === tier}
                onSelect={() => onSelectAudioTier(tier)}
              />
            ))}
          </>
        )}
      </Menu>

      {/* 5. Overflow 'More' Menu (used on compact adaptive layouts) */}
      <Menu
        anchor={menuAnchor}
        open={menu === 'more'}
        onClose={onClose}
        align="end"
        gap={14}
        prefer="above"
        title="More options"
      >
        {textTracks.length > 0 && (
          <MenuItem
            icon="captions"
            label="Subtitles"
            hint={textVisible ? 'On' : 'Off'}
            onSelect={() => onOpenMenu?.('captions')}
          />
        )}
        <MenuItem
          icon="hd"
          label="Quality"
          hint={selectedHeight ? `${selectedHeight}p` : 'Auto'}
          onSelect={() => onOpenMenu?.('quality')}
        />
        {audioTracks.length > 0 && (
          <MenuItem
            icon="volume"
            label="Audio track"
            hint={selectedAudioLang ?? undefined}
            onSelect={() => onOpenMenu?.('audio')}
          />
        )}
        <MenuItem
          icon="tune"
          label="Playback settings"
          hint={`${safeRate === 1 ? 'Normal' : `${safeRate.toFixed(2)}×`}`}
          onSelect={() => onOpenMenu?.('settings')}
        />
        {!isLive && onToggleLoop && (
          <MenuItem
            icon="repeat"
            label="Loop video"
            hint={loop ? 'On' : 'Off'}
            onSelect={() => {
              onToggleLoop()
              onClose()
            }}
          />
        )}
        {onTogglePip && (
          <MenuItem
            icon="pip"
            label="Picture in picture"
            onSelect={() => {
              onTogglePip()
              onClose()
            }}
          />
        )}
        {videoId && (
          <MenuItem
            icon="link"
            label={!isLive && currentTime >= 1 ? `Copy link at ${formatTime(currentTime)}` : 'Copy link'}
            onSelect={() => {
              const timestamped = !isLive && currentTime >= 1 ? Math.floor(currentTime) : null
              copyLink(
                videoUrl(videoId, timestamped),
                timestamped != null
                  ? `Copied link at ${formatTime(timestamped)}`
                  : 'Link copied to clipboard'
              )
              onClose()
            }}
          />
        )}
      </Menu>

      {/* 6. Chapters Menu (accessible even in fullscreen from the chapter pill) */}
      {!isLive && chapters.length > 0 && (
        <Menu
          anchor={menuAnchor}
          open={menu === 'chapters'}
          onClose={onClose}
          align="start"
          gap={20}
          prefer="above"
          title="Chapters"
          className="menu--chapters"
          checkable
        >
          {chapters.map((ch) => {
            const active = currentTime >= ch.start && currentTime < ch.end
            return (
              <MenuItem
                key={`${ch.start}-${ch.title}`}
                label={ch.title}
                hint={formatTime(ch.start)}
                selected={active}
                onSelect={() => {
                  onSeekTo?.(ch.start)
                  onClose()
                }}
              />
            )
          })}
        </Menu>
      )}
    </>
  )
})
