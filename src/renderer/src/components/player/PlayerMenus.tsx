import { memo } from 'react'
import { Menu, MenuItem } from '../Menu'
import { CaptionsSheet } from './menus/CaptionsSheet'
import { ChaptersMenu } from './menus/ChaptersMenu'
import { OverflowMenu } from './menus/OverflowMenu'
import { SettingsSheet } from './menus/SettingsSheet'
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
  rate: number
  onChangeRate: (rate: number) => void
  preservePitch: boolean
  onTogglePitch: () => void
  skipSilence: boolean
  onToggleSkipSilence: () => void
  loop?: boolean
  onToggleLoop?: () => void
  levelHeights: { height: number; bandwidth: number }[]
  selectedHeight: number | null
  selectedAudioTier: string | null
  onSelectStream: (height: number | null, audioTier: string | null) => void
  onSelectHeight: (height: number) => void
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

export const PlayerMenus = memo(function PlayerMenus(props: PlayerMenusProps): React.JSX.Element {
  const {
    menu,
    menuAnchor,
    onClose,
    isLive = false,
    currentTime = 0,
    chapters = [],
    loop = false
  } = props

  return (
    <>
      <SettingsSheet
        anchor={menuAnchor}
        open={menu === 'settings'}
        onClose={onClose}
        isLive={isLive}
        rate={props.rate}
        onChangeRate={props.onChangeRate}
        preservePitch={props.preservePitch}
        onTogglePitch={props.onTogglePitch}
        skipSilence={props.skipSilence}
        onToggleSkipSilence={props.onToggleSkipSilence}
        loop={loop}
        onToggleLoop={props.onToggleLoop}
        sleepTimerMinutes={props.sleepTimerMinutes}
        sleepTimerRemainingSec={props.sleepTimerRemainingSec}
        onSetSleepTimer={props.onSetSleepTimer}
        showDebugConsole={props.showDebugConsole}
        onToggleDebugConsole={props.onToggleDebugConsole}
        videoId={props.videoId}
        currentTime={currentTime}
      />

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
          selected={props.selectedHeight == null && props.selectedAudioTier == null}
          onSelect={() => {
            props.onSelectStream(null, null)
            onClose()
          }}
        />
        {props.levelHeights.map((level) => (
          <MenuItem
            key={level.height}
            label={`${level.height}p`}
            selected={props.selectedHeight === level.height}
            onSelect={() => props.onSelectHeight(level.height)}
          />
        ))}
      </Menu>

      <CaptionsSheet
        menu={menu}
        anchor={menuAnchor}
        onClose={onClose}
        isLive={isLive}
        textTracks={props.textTracks}
        textVisible={props.textVisible}
        activeTextId={props.activeTextId}
        onSelectCaption={props.onSelectCaption}
        subtitleStyle={props.subtitleStyle}
        onSubtitleStyleChange={props.onSubtitleStyleChange}
        translationLanguages={props.translationLanguages}
        activeTranslationLang={props.activeTranslationLang}
        onTranslateCaption={props.onTranslateCaption}
        captionsLoading={props.captionsLoading}
      />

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
        {props.audioLanguages.map((entry) => (
          <MenuItem
            key={entry.code}
            label={entry.label}
            hint={
              props.isOriginalLanguage(entry.code) && props.audioLanguages.length > 1
                ? 'original'
                : undefined
            }
            selected={sameLanguage(props.selectedAudioLang, entry.code)}
            onSelect={() => props.onSelectAudio(entry.code)}
          />
        ))}
        {props.audioTiers.length > 1 && (
          <>
            <div className="menu__divider" />
            <div className="menu__title">Audio quality</div>
            <MenuItem
              label="Auto"
              selected={props.selectedAudioTier == null}
              onSelect={() => props.onSelectAudioTier(null)}
            />
            {props.audioTiers.map((tier) => (
              <MenuItem
                key={tier}
                label={tier}
                selected={props.selectedAudioTier === tier}
                onSelect={() => props.onSelectAudioTier(tier)}
              />
            ))}
          </>
        )}
      </Menu>

      <OverflowMenu
        menu={menu}
        anchor={menuAnchor}
        onClose={onClose}
        isLive={isLive}
        rate={props.rate}
        loop={loop}
        selectedHeight={props.selectedHeight}
        textTracks={props.textTracks}
        textVisible={props.textVisible}
        audioTracks={props.audioTracks}
        selectedAudioLang={props.selectedAudioLang}
        onOpenMenu={props.onOpenMenu}
        onToggleLoop={props.onToggleLoop}
        onTogglePip={props.onTogglePip}
        videoId={props.videoId}
        currentTime={currentTime}
      />

      {!isLive && (
        <ChaptersMenu
          anchor={menuAnchor}
          open={menu === 'chapters'}
          onClose={onClose}
          chapters={chapters}
          currentTime={currentTime}
          onSeekTo={props.onSeekTo}
        />
      )}
    </>
  )
})
