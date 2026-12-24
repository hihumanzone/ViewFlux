import { SelectField } from '../../components/SelectField'
import { SliderField } from '../../components/SliderField'
import { Switch } from '../../components/Switch'
import { PoTokenCard } from '../../components/settings/PoTokenCard'
import { SettingRow, SettingsCard } from '../../components/settings/SettingsSection'
import { useFeedback, useSettings } from '../../state/AppContext'
import type { Settings } from '../../../../shared/types'
import { PLAYBACK_SPEEDS as SPEEDS } from '../../../../shared/media'

const QUALITIES: Settings['preferredQuality'][] = [
  'auto',
  'max',
  '2160',
  '1440',
  '1080',
  '720',
  '480',
  '360'
]

export function PlaybackSettingsTab({
  update,
  updateQuietly
}: {
  update: (patch: Partial<Settings>) => void
  updateQuietly: (patch: Partial<Settings>) => void
}): React.JSX.Element {
  const { settings, updateSettings } = useSettings()
  const { toast } = useFeedback()

  return (
    <>
      <SettingsCard
        icon="play_arrow"
        title="Playback & Audio"
        subtitle="Default quality, speed, volume, and playback behaviors."
      >
        <SettingRow label="Preferred quality" hint="Applies to newly opened videos.">
          <SelectField
            value={settings.preferredQuality}
            options={QUALITIES.map((q) => ({
              value: q,
              label: q === 'auto' ? 'Auto' : q === 'max' ? 'Max quality' : `${q}p`
            }))}
            onSelect={(preferredQuality) => update({ preferredQuality })}
          />
        </SettingRow>
        <SettingRow label="Default playback speed" hint="Videos open at this speed.">
          <SelectField
            value={settings.preferredSpeed}
            options={SPEEDS.map((s) => ({ value: s, label: s === 1 ? 'Normal' : `${s}×` }))}
            onSelect={(preferredSpeed) => update({ preferredSpeed })}
          />
        </SettingRow>
        <SettingRow
          label="Default volume"
          hint="Type a value or drag the slider. Anything above 100% uses the volume booster."
        >
          <SliderField
            value={Math.round(settings.defaultVolume * 100)}
            min={0}
            max={300}
            step={5}
            suffix="%"
            label="Default volume"
            accent={settings.defaultVolume > 1 ? 'tertiary' : 'primary'}
            onChange={(percent) => updateQuietly({ defaultVolume: percent / 100 })}
            onCommit={() => toast('Settings saved')}
          />
        </SettingRow>
        <SettingRow label="Autoplay in playlists" hint="Automatically play the next video in a playlist.">
          <Switch
            on={settings.autoplayPlaylists}
            label="Autoplay in playlists"
            onClick={() => update({ autoplayPlaylists: !settings.autoplayPlaylists })}
          />
        </SettingRow>
        <SettingRow
          label="Loop videos by default"
          hint="Automatically replay each video from the beginning when it finishes."
        >
          <Switch
            on={settings.loopByDefault}
            label="Loop videos by default"
            onClick={() => update({ loopByDefault: !settings.loopByDefault })}
          />
        </SettingRow>
        <SettingRow label="Preserve pitch" hint="Keep audio pitch when changing playback speed.">
          <Switch
            on={settings.preservePitch}
            label="Preserve pitch"
            onClick={() => update({ preservePitch: !settings.preservePitch })}
          />
        </SettingRow>
        <SettingRow label="Skip silence" hint="Automatically fast-forward through silent passages.">
          <Switch
            on={settings.skipSilence}
            label="Skip silence"
            onClick={() => update({ skipSilence: !settings.skipSilence })}
          />
        </SettingRow>
      </SettingsCard>

      <PoTokenCard
        settings={settings}
        onSavePatch={async (patch) => {
          await updateSettings(patch)
          toast('Settings saved')
        }}
        toast={toast}
      />
    </>
  )
}
