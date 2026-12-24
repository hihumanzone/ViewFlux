import { useCallback, useRef, useState } from 'react'
import { Icon, type IconName } from '../components/Icons'
import { Collapsible } from '../components/Collapsible'
import { SelectField, type SelectOption } from '../components/SelectField'
import { SliderField } from '../components/SliderField'
import { SubtitleStyleControls } from '../components/SubtitleStyleControls'
import { Switch } from '../components/Switch'
import { PoTokenCard } from '../components/settings/PoTokenCard'
import { SettingRow, SettingsCard } from '../components/settings/SettingsSection'
import {
  useDataStatus,
  useFeedback,
  useHistory,
  usePlaylists,
  useSearchHistory,
  useSettings,
  useUpdater
} from '../state/AppContext'
import {
  ACCENTS,
  SPONSOR_CATEGORIES,
  type Settings,
  type ReduceMotionSetting
} from '../../../shared/types'
import {
  DARK_TINTS,
  DEFAULT_ACCENT,
  DEFAULT_CUSTOM_ACCENT,
  DEFAULT_DARK_TINT,
  DEFAULT_THEME,
  THEME_PRESETS,
  normalizeHexColor
} from '../../../shared/theme'
import { DEFAULT_SUBTITLE_STYLE } from '../../../shared/subtitles'
import { PLAYBACK_SPEEDS as SPEEDS } from '../../../shared/media'
import { APP_VERSION_LABEL } from '../../../shared/appInfo'
import { formatExact } from '../lib/format'
import { scrollPageToTop } from '../lib/scroll'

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
const WATCH_LIMITS = [100, 250, 500, 1000, 2500, 5000]
const SEARCH_LIMITS = [25, 50, 100, 200, 500]

const REDUCE_MOTION_OPTIONS: SelectOption<ReduceMotionSetting>[] = [
  { value: 'system', label: 'Follow system', hint: 'Sync with OS' },
  { value: 'on', label: 'On', hint: 'Reduce motion' },
  { value: 'off', label: 'Off', hint: 'Full motion' }
]

type SettingsCategory =
  | 'all'
  | 'playback'
  | 'appearance'
  | 'subtitles'
  | 'integrations'
  | 'history'
  | 'backup'
  | 'about'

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

export function SettingsPage(): React.JSX.Element {
  const { settings, resolvedTheme, systemPrefersDark, systemPrefersReducedMotion, saveSettings } = useSettings()
  const { searchHistory, clearSearchHistory } = useSearchHistory()
  const { history, refreshHistory } = useHistory()
  const { playlists } = usePlaylists()
  const { confirm, toast } = useFeedback()
  const { updaterStatus, checkForUpdates, installUpdate } = useUpdater()
  const { exportData, importData } = useDataStatus()

  const [activeCategory, setActiveCategory] = useState<SettingsCategory>('all')
  const [customHexDraft, setCustomHexDraft] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const savePatch = useCallback(
    async (patch: Partial<Settings>, announce = true) => {
      await saveSettings({ ...settings, ...patch })
      if (announce) toast('Settings saved')
    },
    [settings, saveSettings, toast]
  )

  const update = (patch: Partial<Settings>): void => {
    void savePatch(patch, true)
  }

  const updateQuietly = (patch: Partial<Settings>): void => {
    void savePatch(patch, false)
  }

  const toggleCategory = (id: string): void => {
    update({
      sponsorCategories: {
        ...settings.sponsorCategories,
        [id]: !settings.sponsorCategories[id]
      }
    })
  }

  const handleExport = async (): Promise<void> => {
    try {
      const json = await exportData()
      const blob = new Blob([json], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      const d = new Date()
      const dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      a.href = url
      a.download = `viewflux-backup-${dateStr}.json`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
      toast('Backup exported successfully')
    } catch {
      toast('Failed to export backup')
    }
  }

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return

    const ok = await confirm('Restore library data from this backup? Your existing data will be updated.', {
      confirmLabel: 'Restore backup',
      danger: false
    })
    if (!ok) return

    try {
      const text = await file.text()
      const res = await importData(text)
      if (res.success) {
        const stats = res.stats
        const summary = stats
          ? `${stats.playlists} playlists, ${stats.savedChannels} channels, ${stats.history} watched`
          : 'Backup'
        toast(`Restored successfully (${summary})`)
      } else {
        toast(`Import failed: ${res.error || 'Invalid file format'}`)
      }
    } catch {
      toast('Could not read backup file')
    }
  }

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
            onClick={() => {
              setActiveCategory(cat.id)
              scrollPageToTop('auto')
            }}
          >
            <Icon name={cat.icon} size={16} />
            <span>{cat.label}</span>
          </button>
        ))}
      </div>

      <div key={activeCategory} className="settings animate-page">
        {matchesCategory('playback') && (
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
        )}

        {matchesCategory('playback') && (
          <PoTokenCard
            settings={settings}
            onSavePatch={(patch) => savePatch(patch, true)}
            toast={toast}
          />
        )}

        {matchesCategory('appearance') && (
          <SettingsCard
            icon="palette"
            title="Appearance & Motion"
            subtitle="Themes, dark tints, accent colors, contrast, motion, and default layouts."
          >
            {/* Theme Selector */}
            <div className="setting setting--column">
              <div className="setting__text">
                <div className="setting__label">Theme</div>
                <div className="setting__hint">
                  Choose a surface theme.
                  {settings.theme === 'system'
                    ? ` Currently following OS (${systemPrefersDark ? 'Dark' : 'Light'}).`
                    : ''}
                </div>
              </div>
              <div className="theme-grid" role="radiogroup" aria-label="Theme">
                {THEME_PRESETS.map((preset) => {
                  const active = settings.theme === preset.id
                  const isSystem = preset.id === 'system'
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      className={`theme-card${active ? ' theme-card--active' : ''}`}
                      role="radio"
                      aria-checked={active}
                      title={preset.description}
                      onClick={() => update({ theme: preset.id })}
                    >
                      <div
                        className={`theme-card__preview${isSystem ? ' theme-card__preview--system' : ''}`}
                        style={
                          isSystem
                            ? undefined
                            : { background: preset.previewBg, borderColor: preset.previewBorder }
                        }
                        aria-hidden="true"
                      >
                        {!isSystem && (
                          <>
                            <div
                              className="theme-card__rail"
                              style={{ background: preset.previewSurface }}
                            />
                            <div className="theme-card__main">
                              <div
                                className="theme-card__bar"
                                style={{ background: preset.previewText, opacity: 0.72 }}
                              />
                              <div className="theme-card__tiles">
                                <div
                                  className="theme-card__tile"
                                  style={{ background: preset.previewCard }}
                                />
                                <div
                                  className="theme-card__tile"
                                  style={{ background: preset.previewCard }}
                                />
                              </div>
                            </div>
                          </>
                        )}
                      </div>
                      <div className="theme-card__footer">
                        <span className="theme-card__label">{preset.label}</span>
                        {active && (
                          <span className="theme-card__check" aria-hidden="true">
                            <Icon name="check" size={13} />
                          </span>
                        )}
                      </div>
                    </button>
                  )
                })}
              </div>
            </div>

            {/* Dark Background Tint */}
            <div className="setting setting--column">
              <div className="setting__text">
                <div className="setting__label">Dark background tint</div>
                <div className="setting__hint">
                  {resolvedTheme === 'light'
                    ? 'Applies when using Dark Blue, AMOLED, or System dark mode.'
                    : resolvedTheme === 'amoled'
                      ? 'Background stays pure black; elevated cards and borders adopt this subtle tint.'
                      : 'Tints background surfaces on dark themes.'}
                </div>
              </div>
              <div className="tint-grid" role="radiogroup" aria-label="Dark background tint">
                {DARK_TINTS.map((tint) => {
                  const isDisabled = resolvedTheme === 'light'
                  const active =
                    (settings.theme === 'neutral' && tint.id === 'neutral') ||
                    (settings.theme !== 'neutral' && settings.darkTint === tint.id)
                  return (
                    <button
                      key={tint.id}
                      type="button"
                      className={`tint-chip${active && !isDisabled ? ' tint-chip--active' : ''}`}
                      role="radio"
                      aria-checked={active && !isDisabled}
                      disabled={isDisabled}
                      onClick={() => {
                        if (tint.id === 'neutral' && settings.theme === 'dark') {
                          update({ theme: 'neutral', darkTint: 'neutral' })
                        } else if (settings.theme === 'neutral' && tint.id !== 'neutral') {
                          update({ theme: 'dark', darkTint: tint.id })
                        } else {
                          update({ darkTint: tint.id })
                        }
                      }}
                    >
                      <span
                        className="tint-chip__dot"
                        style={{ background: tint.swatch }}
                        aria-hidden="true"
                      />
                      {tint.label}
                    </button>
                  )
                })}
              </div>
            </div>

            {/* Accent Color + Custom Picker */}
            <div className="setting setting--column setting--accent-palette">
              <div className="setting__text">
                <div className="setting__label">Accent color</div>
                <div className="setting__hint">
                  Automatically tuned for readable contrast in both dark and light themes.
                </div>
              </div>
              <div className="accent-grid" role="radiogroup" aria-label="Accent color">
                {ACCENTS.map((accent) => {
                  const dotColor = resolvedTheme === 'light' ? accent.lightColor : accent.color
                  const active = settings.accent === accent.id
                  return (
                    <button
                      key={accent.id}
                      type="button"
                      className={`accent-chip${active ? ' accent-chip--active' : ''}`}
                      title={accent.label}
                      role="radio"
                      aria-checked={active}
                      onClick={() => {
                        setCustomHexDraft(null)
                        update({ accent: accent.id })
                      }}
                    >
                      <span className="accent-chip__dot" style={{ background: dotColor }} />
                      {accent.label}
                      {active && <Icon name="check" size={16} />}
                    </button>
                  )
                })}
                <button
                  type="button"
                  className={`accent-chip${settings.accent === 'custom' ? ' accent-chip--active' : ''}`}
                  role="radio"
                  aria-checked={settings.accent === 'custom'}
                  onClick={() => update({ accent: 'custom' })}
                >
                  <span
                    className="accent-chip__dot"
                    style={{ background: settings.customAccent }}
                  />
                  Custom
                  {settings.accent === 'custom' && <Icon name="check" size={16} />}
                </button>
              </div>
              <Collapsible open={settings.accent === 'custom'} durationMs={200}>
                <div className="custom-accent-row">
                  <input
                    type="color"
                    className="custom-accent-row__picker"
                    aria-label="Pick custom accent color"
                    value={normalizeHexColor(settings.customAccent, DEFAULT_CUSTOM_ACCENT)}
                    onChange={(e) => {
                      const hex = normalizeHexColor(e.target.value, settings.customAccent)
                      setCustomHexDraft(null)
                      updateQuietly({ accent: 'custom', customAccent: hex })
                    }}
                  />
                  <input
                    type="text"
                    className="input custom-accent-row__hex"
                    aria-label="Custom accent hex value"
                    placeholder="#d0bcff"
                    maxLength={7}
                    value={customHexDraft ?? settings.customAccent}
                    onChange={(e) => setCustomHexDraft(e.target.value)}
                    onBlur={() => {
                      if (customHexDraft === null) return
                      const normalized = normalizeHexColor(customHexDraft, settings.customAccent)
                      setCustomHexDraft(null)
                      if (normalized !== settings.customAccent) {
                        update({ accent: 'custom', customAccent: normalized })
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.currentTarget.blur()
                      if (e.key === 'Escape') setCustomHexDraft(null)
                    }}
                  />
                  <span className="setting__hint">
                    Any hex color — contrast is automatically adjusted for readability.
                  </span>
                </div>
              </Collapsible>
            </div>

            {/* Live Appearance Preview */}
            <div className="appearance-preview" aria-label="Theme preview">
              <div className="appearance-preview__header">
                <div>
                  <div className="setting__label">Live preview</div>
                  <div className="setting__hint">
                    Muted metadata, links, buttons, and status badges update immediately.
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn--text btn--sm"
                  onClick={() => {
                    setCustomHexDraft(null)
                    update({
                      theme: DEFAULT_THEME,
                      darkTint: DEFAULT_DARK_TINT,
                      accent: DEFAULT_ACCENT,
                      customAccent: DEFAULT_CUSTOM_ACCENT,
                      highContrast: false
                    })
                  }}
                >
                  <Icon name="refresh" size={15} />
                  Reset appearance
                </button>
              </div>
              <div className="appearance-preview__controls">
                <button type="button" className="btn btn--filled btn--sm" tabIndex={-1}>
                  Primary
                </button>
                <button type="button" className="btn btn--tonal btn--sm" tabIndex={-1}>
                  Tonal
                </button>
                <button type="button" className="btn btn--outlined btn--sm" tabIndex={-1}>
                  Outlined
                </button>
                <span className="status-pill status-pill--success">Healthy</span>
                <span className="status-pill status-pill--warning">Slow</span>
                <span className="status-pill status-pill--error">Error</span>
              </div>
              <div className="appearance-preview__progress" aria-hidden="true">
                <div className="appearance-preview__progress-fill" />
              </div>
            </div>

            {/* High Contrast */}
            <SettingRow
              label="High contrast"
              hint="Strengthens borders and secondary text contrast across every theme."
            >
              <Switch
                on={settings.highContrast}
                label="High contrast"
                onClick={() => update({ highContrast: !settings.highContrast })}
              />
            </SettingRow>
            <SettingRow
              label="Reduce motion"
              hint={
                settings.reduceMotion === 'system'
                  ? `Follows system setting (system preference is currently ${
                      systemPrefersReducedMotion ? 'reduced motion' : 'standard motion'
                    }).`
                  : settings.reduceMotion === 'on'
                    ? 'Reduced motion is forced on. Animations and transitions are minimized.'
                    : 'Full motion is forced on. Animations and transitions play normally.'
              }
            >
              <SelectField
                value={settings.reduceMotion}
                options={REDUCE_MOTION_OPTIONS}
                onSelect={(reduceMotion) =>
                  update({
                    reduceMotion,
                    respectSystemMotion: reduceMotion === 'system'
                  })
                }
              />
            </SettingRow>
            <SettingRow
              label="Default content layout"
              hint="Global display preference for videos and playlists across the app. Each section can also be toggled individually."
            >
              <SelectField
                value={settings.defaultViewMode ?? 'grid'}
                options={[
                  { value: 'grid', label: 'Grid view', icon: 'grid' as const },
                  { value: 'list', label: 'List view', icon: 'list' as const }
                ]}
                onSelect={(defaultViewMode) => update({ defaultViewMode })}
              />
            </SettingRow>
          </SettingsCard>
        )}

        {matchesCategory('subtitles') && (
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
        )}

        {matchesCategory('integrations') && (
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
        )}

        {matchesCategory('history') && (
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
                <button className="btn btn--tonal btn--sm" onClick={() => void clearWatches()}>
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
                <button className="btn btn--tonal btn--sm" onClick={() => void clearSearches()}>
                  <Icon name="delete" size={16} />
                  Clear searches
                </button>
              </SettingRow>
            </Collapsible>
          </SettingsCard>
        )}

        {matchesCategory('backup') && (
          <SettingsCard
            icon="folder"
            title="Backup & Restore"
            subtitle="Export your entire library or restore it on another device."
          >
            <SettingRow
              label="Export library data"
              hint="Export all your playlists, saved channels, watch history and settings to a JSON file."
            >
              <button
                type="button"
                className="btn btn--tonal btn--sm"
                onClick={() => void handleExport()}
              >
                <Icon name="download" size={16} />
                Export backup
              </button>
            </SettingRow>
            <SettingRow
              label="Import library data"
              hint="Restore your playlists, bookmarks and history from a previously exported ViewFlux backup."
            >
              <button
                type="button"
                className="btn btn--tonal btn--sm"
                onClick={() => fileInputRef.current?.click()}
              >
                <Icon name="copy" size={16} />
                Import backup
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json"
                tabIndex={-1}
                style={{ display: 'none' }}
                onChange={(e) => void handleImport(e)}
              />
            </SettingRow>
          </SettingsCard>
        )}

        {matchesCategory('about') && (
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
                  ? `Downloading v${updaterStatus.availableVersion ?? ''}... ${updaterStatus.progress?.percent ?? 0}%`
                  : updaterStatus.state === 'downloaded'
                    ? `Version v${updaterStatus.availableVersion ?? ''} is downloaded and ready to install.`
                    : updaterStatus.state === 'available'
                      ? `Update v${updaterStatus.availableVersion ?? ''} is available!`
                      : updaterStatus.state === 'checking'
                        ? 'Checking GitHub for new releases...'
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
                    <span
                      className="progress__bar"
                      style={{ width: `${updaterStatus.progress?.percent ?? 0}%` }}
                    />
                  </div>
                  <span className="about-version">{updaterStatus.progress?.percent ?? 0}%</span>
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
                        `https://github.com/hihumanzone/ViewFlux/releases/tag/v${updaterStatus.availableVersion ?? ''}`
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
        )}
      </div>
    </div>
  )
}
