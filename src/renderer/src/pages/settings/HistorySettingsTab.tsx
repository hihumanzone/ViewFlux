import { Icon } from '../../components/Icons'
import { Collapsible } from '../../components/Collapsible'
import { SelectField } from '../../components/SelectField'
import { Switch } from '../../components/Switch'
import { SettingRow, SettingsCard } from '../../components/settings/SettingsSection'
import {
  useFeedback,
  useHistory,
  useSearchHistory,
  useSettings
} from '../../state/AppContext'
import type { Settings } from '../../../../shared/types'
import { formatExact } from '../../lib/format'

const WATCH_LIMITS = [100, 250, 500, 1000, 2500, 5000]
const SEARCH_LIMITS = [25, 50, 100, 200, 500]

export function HistorySettingsTab({
  update
}: {
  update: (patch: Partial<Settings>) => void
}): React.JSX.Element {
  const { settings } = useSettings()
  const { history, refreshHistory } = useHistory()
  const { searchHistory, clearSearchHistory } = useSearchHistory()
  const { confirm, toast } = useFeedback()

  const clearSearches = async (): Promise<void> => {
    const ok = await confirm('Clear your search history?', {
      confirmLabel: 'Clear all',
      danger: true
    })
    if (!ok) return
    await clearSearchHistory()
    toast('Search history cleared')
  }

  const clearWatches = async (): Promise<void> => {
    const ok = await confirm('Clear your entire watch history?', {
      confirmLabel: 'Clear all',
      danger: true
    })
    if (!ok) return
    await window.api.clearHistory()
    await refreshHistory()
    toast('Watch history cleared')
  }

  return (
    <SettingsCard
      icon="history"
      title="History & Privacy"
      subtitle="Local watch progress, playback resume points, and search history limits."
    >
      <SettingRow
        label="Save watch history"
        hint="Remember what you watched so you can resume where you left off."
      >
        <Switch
          on={settings.saveWatchHistory}
          label="Save watch history"
          onClick={() => update({ saveWatchHistory: !settings.saveWatchHistory })}
        />
      </SettingRow>
      <SettingRow
        label="Watch history limit"
        hint="Maximum number of videos to keep in history."
        disabled={!settings.saveWatchHistory}
      >
        <SelectField
          value={settings.maxWatchHistory || 500}
          disabled={!settings.saveWatchHistory}
          options={WATCH_LIMITS.map((limit) => ({
            value: limit,
            label: `${limit} videos`
          }))}
          onSelect={(maxWatchHistory) => update({ maxWatchHistory })}
        />
      </SettingRow>
      <Collapsible open={settings.saveWatchHistory && history.length > 0} durationMs={220}>
        <SettingRow
          label="Watch history storage"
          hint={`${formatExact(history.length)} ${history.length === 1 ? 'video' : 'videos'} recorded.`}
        >
          <button type="button" className="btn btn--tonal btn--sm" onClick={() => void clearWatches()}>
            <Icon name="delete" size={16} />
            Clear history
          </button>
        </SettingRow>
      </Collapsible>
      <SettingRow
        label="Save search history"
        hint="Recent searches appear on the search page for quick reuse."
      >
        <Switch
          on={settings.saveSearchHistory}
          label="Save search history"
          onClick={() => update({ saveSearchHistory: !settings.saveSearchHistory })}
        />
      </SettingRow>
      <SettingRow
        label="Search history limit"
        hint="Maximum number of recent queries to remember."
        disabled={!settings.saveSearchHistory}
      >
        <SelectField
          value={settings.maxSearchHistory || 50}
          disabled={!settings.saveSearchHistory}
          options={SEARCH_LIMITS.map((limit) => ({
            value: limit,
            label: `${limit} searches`
          }))}
          onSelect={(maxSearchHistory) => update({ maxSearchHistory })}
        />
      </SettingRow>
      <Collapsible open={settings.saveSearchHistory && searchHistory.length > 0} durationMs={220}>
        <SettingRow
          label="Search history storage"
          hint={`${formatExact(searchHistory.length)} saved ${searchHistory.length === 1 ? 'search' : 'searches'}.`}
        >
          <button type="button" className="btn btn--tonal btn--sm" onClick={() => void clearSearches()}>
            <Icon name="delete" size={16} />
            Clear searches
          </button>
        </SettingRow>
      </Collapsible>
    </SettingsCard>
  )
}
