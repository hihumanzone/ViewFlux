import { SubtitleStyleControls } from '../../components/SubtitleStyleControls'
import { Switch } from '../../components/Switch'
import { SettingRow, SettingsCard } from '../../components/settings/SettingsSection'
import { useFeedback, useSettings } from '../../state/AppContext'
import type { Settings } from '../../../../shared/types'
import { DEFAULT_SUBTITLE_STYLE } from '../../../../shared/subtitles'

export function SubtitlesSettingsTab({
  update,
  updateQuietly
}: {
  update: (patch: Partial<Settings>) => void
  updateQuietly: (patch: Partial<Settings>) => void
}): React.JSX.Element {
  const { settings } = useSettings()
  const { toast } = useFeedback()

  return (
    <SettingsCard
      icon="captions"
      title="Subtitles & Captions"
      subtitle="Auto-caption preferences and typography styling."
    >
      <SettingRow
        label="Always show subtitles"
        hint="Turn on the first available caption track by default."
      >
        <Switch
          on={settings.alwaysShowCaptions}
          label="Always show subtitles"
          onClick={() => update({ alwaysShowCaptions: !settings.alwaysShowCaptions })}
        />
      </SettingRow>
      <div className="setting setting--column setting--caption-card">
        <div className="setting__text">
          <div className="setting__label">Caption appearance</div>
          <div className="setting__hint">
            Size is a percentage of the automatic size, which itself scales with the video.
            Also editable directly from the player's subtitle menu.
          </div>
        </div>
        <SubtitleStyleControls
          style={settings.subtitleStyle ?? DEFAULT_SUBTITLE_STYLE}
          previewHeight={620}
          onChange={(subtitleStyle) => updateQuietly({ subtitleStyle })}
          onCommit={() => toast('Settings saved')}
        />
      </div>
    </SettingsCard>
  )
}
