import { useState } from 'react'
import { Icon } from '../../components/Icons'
import { Collapsible } from '../../components/Collapsible'
import { SelectField, type SelectOption } from '../../components/SelectField'
import { Switch } from '../../components/Switch'
import { SettingRow, SettingsCard } from '../../components/settings/SettingsSection'
import { useSettings } from '../../state/AppContext'
import { ACCENTS, type ReduceMotionSetting, type Settings } from '../../../../shared/types'
import {
  DARK_TINTS,
  DEFAULT_ACCENT,
  DEFAULT_CUSTOM_ACCENT,
  DEFAULT_DARK_TINT,
  DEFAULT_THEME,
  THEME_PRESETS,
  normalizeHexColor
} from '../../../../shared/theme'

const REDUCE_MOTION_OPTIONS: SelectOption<ReduceMotionSetting>[] = [
  { value: 'system', label: 'Follow system', hint: 'Sync with OS' },
  { value: 'on', label: 'On', hint: 'Reduce motion' },
  { value: 'off', label: 'Off', hint: 'Full motion' }
]

export function AppearanceSettingsTab({
  update,
  updateQuietly
}: {
  update: (patch: Partial<Settings>) => void
  updateQuietly: (patch: Partial<Settings>) => void
}): React.JSX.Element {
  const { settings, resolvedTheme, systemPrefersDark, systemPrefersReducedMotion } = useSettings()
  const [customHexDraft, setCustomHexDraft] = useState<string | null>(null)

  return (
    <SettingsCard
      icon="palette"
      title="Appearance & Motion"
      subtitle="Themes, dark tints, accent colors, contrast, motion, and default layouts."
    >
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
  )
}
