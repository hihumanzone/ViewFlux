import { Icon } from '../../components/Icons'
import { Switch } from '../../components/Switch'
import { SettingRow, SettingsCard } from '../../components/settings/SettingsSection'
import { useSettings } from '../../state/AppContext'
import { SPONSOR_CATEGORIES, type Settings } from '../../../../shared/types'

export function IntegrationsSettingsTab({
  update
}: {
  update: (patch: Partial<Settings>) => void
}): React.JSX.Element {
  const { settings } = useSettings()

  const toggleCategory = (id: string): void => {
    update({
      sponsorCategories: {
        ...settings.sponsorCategories,
        [id]: !settings.sponsorCategories[id]
      }
    })
  }

  return (
    <SettingsCard
      icon="speed"
      title="Integrations & Community APIs"
      subtitle="Community-powered SponsorBlock skipping and Return YouTube Dislike metrics."
    >
      <SettingRow
        label="Show dislike count"
        hint="Displays YouTube dislikes and rating percentages powered by the Return YouTube Dislike API."
      >
        <Switch
          on={settings.showDislikes}
          label="Show dislike count"
          onClick={() => update({ showDislikes: !settings.showDislikes })}
        />
      </SettingRow>
      <SettingRow
        label="Enable SponsorBlock"
        hint="Highlights and lets you skip sponsored, promotional, and filler segments."
      >
        <Switch
          on={settings.sponsorBlockEnabled}
          label="Enable SponsorBlock"
          onClick={() => update({ sponsorBlockEnabled: !settings.sponsorBlockEnabled })}
        />
      </SettingRow>
      <SettingRow
        label="Skip automatically"
        hint="Jump past enabled segments during playback. You can undo each skip at any time."
        disabled={!settings.sponsorBlockEnabled}
      >
        <Switch
          on={settings.autoSkip}
          disabled={!settings.sponsorBlockEnabled}
          label="Skip automatically"
          onClick={() => update({ autoSkip: !settings.autoSkip })}
        />
      </SettingRow>
      <div className="settings-section__subheading">Categories to skip</div>
      <div
        className={`category-grid${!settings.sponsorBlockEnabled ? ' category-grid--disabled' : ''}`}
      >
        {SPONSOR_CATEGORIES.map((category) => {
          const on = Boolean(settings.sponsorCategories[category.id])
          return (
            <button
              key={category.id}
              type="button"
              className="category-row"
              role="checkbox"
              aria-checked={on}
              disabled={!settings.sponsorBlockEnabled}
              onClick={() => toggleCategory(category.id)}
            >
              <span className={`checkbox${on ? ' checkbox--on' : ''}`}>
                {on && <Icon name="check" size={14} />}
              </span>
              <span>{category.label}</span>
            </button>
          )
        })}
      </div>
    </SettingsCard>
  )
}
