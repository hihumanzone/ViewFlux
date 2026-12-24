import { Icon } from '../../components/Icons'
import { SettingRow, SettingsCard } from '../../components/settings/SettingsSection'
import {
  useHistory,
  usePlaylists,
  useSearchHistory,
  useUpdater
} from '../../state/AppContext'
import { APP_VERSION_LABEL } from '../../../../shared/appInfo'
import { formatExact } from '../../lib/format'

export function AboutSettingsTab(): React.JSX.Element {
  const { updaterStatus, checkForUpdates, installUpdate } = useUpdater()
  const { history } = useHistory()
  const { playlists } = usePlaylists()
  const { searchHistory } = useSearchHistory()

  const percent = updaterStatus.progress?.percent ?? 0

  return (
    <SettingsCard
      icon="info"
      title="About & Updates"
      subtitle="Application version details and GitHub release updater."
    >
      <SettingRow
        label="ViewFlux Desktop"
        hint="A high-performance desktop client focused on privacy, searching, and watching videos."
      >
        <span className="about-version">{APP_VERSION_LABEL}</span>
      </SettingRow>
      <SettingRow
        label="Software updates"
        hint={
          updaterStatus.state === 'downloading'
            ? `Downloading v${updaterStatus.availableVersion ?? ''}… ${percent}%`
            : updaterStatus.state === 'downloaded'
              ? `Version v${updaterStatus.availableVersion ?? ''} is downloaded and ready to install.`
              : updaterStatus.state === 'available'
                ? `Update v${updaterStatus.availableVersion ?? ''} is available${updaterStatus.error ? ` (auto-download error: ${updaterStatus.error})` : '!'}`
                : updaterStatus.state === 'checking'
                  ? 'Checking GitHub for new releases…'
                  : updaterStatus.state === 'error'
                    ? `Update check failed: ${updaterStatus.error ?? 'Unknown error'}`
                    : updaterStatus.state === 'not-available'
                      ? 'You are running the latest version.'
                      : 'ViewFlux automatically checks for new releases on GitHub.'
        }
      >
        {updaterStatus.state === 'checking' ? (
          <span className="about-version">Checking…</span>
        ) : updaterStatus.state === 'downloading' ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <div className="progress" style={{ width: '120px' }}>
              <span className="progress__bar" style={{ width: `${percent}%` }} />
            </div>
            <span className="about-version">{percent}%</span>
          </div>
        ) : updaterStatus.state === 'downloaded' ? (
          <button
            type="button"
            className="btn btn--filled btn--sm"
            onClick={() => void installUpdate()}
          >
            <Icon name="refresh" size={16} />
            Restart & Install
          </button>
        ) : updaterStatus.state === 'available' ? (
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            <button
              type="button"
              className="btn btn--filled btn--sm"
              onClick={() => {
                void window.api.openExternal(
                  `https://github.com/hihumanzone/ViewFlux/releases/tag/v${encodeURIComponent(updaterStatus.availableVersion ?? '')}`
                )
              }}
            >
              <Icon name="download" size={16} />
              Get v{updaterStatus.availableVersion}
            </button>
            <button
              type="button"
              className="btn btn--tonal btn--sm"
              onClick={() => void checkForUpdates()}
            >
              <Icon name="refresh" size={16} />
              Check again
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="btn btn--tonal btn--sm"
            onClick={() => void checkForUpdates()}
          >
            <Icon name="refresh" size={16} />
            Check for updates
          </button>
        )}
      </SettingRow>
      <SettingRow
        label="Local library footprint"
        hint="Playlists, bookmarks, history and preferences, completely private to your computer."
      >
        <span className="about-version">
          {formatExact(history.length)} watched · {formatExact(playlists.length)} playlists
          {searchHistory.length > 0 ? ` · ${formatExact(searchHistory.length)} searches` : ''}
        </span>
      </SettingRow>
    </SettingsCard>
  )
}
