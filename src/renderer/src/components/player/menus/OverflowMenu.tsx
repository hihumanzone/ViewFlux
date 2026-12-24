import { Menu, MenuItem } from '../../Menu'
import { languageName } from '../../../../../shared/media'
import { useCopyLink, videoUrl } from '../../../lib/copyLink'
import { formatTime } from '../../../lib/format'
import type { AudioTrack, MenuKind, TextTrack } from '../types'

export interface OverflowMenuProps {
  menu: MenuKind | null
  anchor: HTMLElement | null
  onClose: () => void
  isLive: boolean
  rate: number
  loop: boolean
  selectedHeight: number | null
  textTracks: TextTrack[]
  textVisible: boolean
  audioTracks: AudioTrack[]
  selectedAudioLang: string | null
  onOpenMenu?: (kind: MenuKind) => void
  onToggleLoop?: () => void
  onTogglePip?: () => void
  videoId?: string
  currentTime: number
}

export function OverflowMenu({
  menu,
  anchor,
  onClose,
  isLive,
  rate,
  loop,
  selectedHeight,
  textTracks,
  textVisible,
  audioTracks,
  selectedAudioLang,
  onOpenMenu,
  onToggleLoop,
  onTogglePip,
  videoId,
  currentTime
}: OverflowMenuProps): React.JSX.Element {
  const copyLink = useCopyLink()
  const safeRate = Number.isFinite(rate) && rate >= 0.25 ? rate : 1

  return (
    <Menu
      anchor={anchor}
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
            hint={selectedAudioLang ? languageName(selectedAudioLang) : undefined}
            onSelect={() => onOpenMenu?.('audio')}
          />
        )}
        <MenuItem
          icon="tune"
          label="Playback settings"
          hint={safeRate === 1 ? 'Normal' : `${safeRate.toFixed(2)}×`}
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
  )
}
