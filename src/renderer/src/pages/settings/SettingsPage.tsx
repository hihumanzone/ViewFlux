import { useEffect, useState } from 'react'
import { Icon, type IconName } from '../../components/Icons'
import {
  useFeedback,
  useSettings
} from '../../state/AppContext'
import type { Settings } from '../../../../shared/types'
import { scrollPageToTop } from '../../lib/scroll'
import { readStoredWithLegacy, writeStored } from '../../lib/storage'
import { PlaybackSettingsTab } from './PlaybackSettingsTab'
import { AppearanceSettingsTab } from './AppearanceSettingsTab'
import { SubtitlesSettingsTab } from './SubtitlesSettingsTab'
import { IntegrationsSettingsTab } from './IntegrationsSettingsTab'
import { HistorySettingsTab } from './HistorySettingsTab'
import { BackupSettingsTab } from './BackupSettingsTab'
import { AboutSettingsTab } from './AboutSettingsTab'

type SettingsCategory =
  | 'all'
  | 'playback'
  | 'appearance'
  | 'subtitles'
  | 'integrations'
  | 'history'
  | 'backup'
  | 'about'

const CATEGORY_KEY = 'viewflux.settings-category'

const SETTINGS_CATEGORIES: { id: SettingsCategory; label: string; icon: IconName }[] = [
  { id: 'all', label: 'All', icon: 'grid' },
  { id: 'playback', label: 'Playback', icon: 'play_arrow' },
  { id: 'appearance', label: 'Appearance', icon: 'palette' },
  { id: 'subtitles', label: 'Subtitles', icon: 'captions' },
  { id: 'integrations', label: 'Integrations', icon: 'speed' },
  { id: 'history', label: 'History', icon: 'history' },
  { id: 'backup', label: 'Backup', icon: 'folder' },
  { id: 'about', label: 'About', icon: 'info' }
]

const VALID_IDS = new Set<string>(SETTINGS_CATEGORIES.map((c) => c.id))

function readInitialCategory(): SettingsCategory {
  if (typeof window !== 'undefined') {
    const hash = window.location.hash
    const idx = hash.indexOf('?')
    if (idx !== -1) {
      const cat = new URLSearchParams(hash.slice(idx + 1)).get('tab')
      if (cat && VALID_IDS.has(cat)) return cat as SettingsCategory
    }
  }
  const stored = readStoredWithLegacy(CATEGORY_KEY, '')
  return stored && VALID_IDS.has(stored) ? (stored as SettingsCategory) : 'all'
}

export function SettingsPage(): React.JSX.Element {
  const { updateSettings } = useSettings()
  const { toast } = useFeedback()
  const [activeCategory, setActiveCategory] = useState<SettingsCategory>(readInitialCategory)

  useEffect(() => {
    writeStored(CATEGORY_KEY, activeCategory)
  }, [activeCategory])

  const selectCategory = (cat: SettingsCategory): void => {
    setActiveCategory(cat)
    const nextHash = cat === 'all' ? '#/settings' : `#/settings?tab=${cat}`
    if (typeof window !== 'undefined' && window.location.hash !== nextHash) {
      window.history.replaceState(null, '', nextHash)
    }
    scrollPageToTop('auto')
  }

  const update = (patch: Partial<Settings>): void => {
    void updateSettings(patch).then(() => toast('Settings saved'))
  }

  const updateQuietly = (patch: Partial<Settings>): void => {
    void updateSettings(patch)
  }

  const matchesCategory = (cat: SettingsCategory): boolean =>
    activeCategory === 'all' || activeCategory === cat

  return (
    <div className="page">
      <div className="page__header">
        <div>
          <h1 className="page__title">Settings</h1>
          <p className="page__subtitle">Everything is stored privately on this device.</p>
        </div>
      </div>

      <div className="settings-nav" role="tablist" aria-label="Settings categories">
        {SETTINGS_CATEGORIES.map((cat) => (
          <button
            key={cat.id}
            type="button"
            role="tab"
            aria-selected={activeCategory === cat.id}
            className={`settings-nav__pill${activeCategory === cat.id ? ' settings-nav__pill--active' : ''}`}
            onClick={() => selectCategory(cat.id)}
          >
            <Icon name={cat.icon} size={16} />
            <span>{cat.label}</span>
          </button>
        ))}
      </div>

      <div key={activeCategory} className="settings animate-page">
        {matchesCategory('playback') && (
          <PlaybackSettingsTab update={update} updateQuietly={updateQuietly} />
        )}
        {matchesCategory('appearance') && (
          <AppearanceSettingsTab update={update} updateQuietly={updateQuietly} />
        )}
        {matchesCategory('subtitles') && (
          <SubtitlesSettingsTab update={update} updateQuietly={updateQuietly} />
        )}
        {matchesCategory('integrations') && <IntegrationsSettingsTab update={update} />}
        {matchesCategory('history') && <HistorySettingsTab update={update} />}
        {matchesCategory('backup') && <BackupSettingsTab />}
        {matchesCategory('about') && <AboutSettingsTab />}
      </div>
    </div>
  )
}
