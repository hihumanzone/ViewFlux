import {
  DEFAULT_SETTINGS,
  type AppData,
  type ReduceMotionSetting,
  type Settings
} from '../../shared/types'
import { normalizeSubtitleStyle } from '../../shared/subtitles'
import {
  DEFAULT_CUSTOM_ACCENT,
  normalizeAccentId,
  normalizeDarkTintId,
  normalizeHexColor,
  normalizeThemeId
} from '../../shared/theme'

export const SCHEMA_VERSION = 1
export const DEFAULT_MAX_WATCH_HISTORY = 500
export const DEFAULT_MAX_SEARCH_HISTORY = 50
export const MAX_HISTORY_LIMIT = 10_000
export const MAX_SEARCH_HISTORY_LIMIT = 1_000

export function defaultData(): AppData {
  return {
    history: [],
    playlists: [],
    searchHistory: [],
    settings: structuredClone(DEFAULT_SETTINGS),
    savedChannels: [],
    channelFolders: []
  }
}

export function normalizeReduceMotion(raw: Partial<Settings> | undefined): ReduceMotionSetting {
  if (raw?.reduceMotion === 'on' || raw?.reduceMotion === 'off' || raw?.reduceMotion === 'system') {
    return raw.reduceMotion
  }
  if (typeof (raw as { reduceMotion?: unknown })?.reduceMotion === 'boolean') {
    return (raw as { reduceMotion?: unknown }).reduceMotion ? 'on' : 'off'
  }
  return DEFAULT_SETTINGS.reduceMotion
}

export function normalizePoTokenMode(raw: unknown): Settings['poTokenMode'] {
  if (raw === 'auto' || raw === 'external' || raw === 'manual' || raw === 'disabled') {
    return raw
  }
  return DEFAULT_SETTINGS.poTokenMode
}

export function normalizeExternalPoTokenUrl(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_SETTINGS.externalPoTokenUrl
  const trimmed = raw.trim()
  if (!trimmed) return ''
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return DEFAULT_SETTINGS.externalPoTokenUrl
    }
    return trimmed
  } catch {
    return DEFAULT_SETTINGS.externalPoTokenUrl
  }
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(value)))
}

/**
 * Fills in missing settings keys and validates bounds/nested structures.
 */
export function withSettingDefaults(raw: Partial<Settings> | undefined): Settings {
  const reduceMotion = normalizeReduceMotion(raw)
  const poTokenMode = normalizePoTokenMode(raw?.poTokenMode)
  const defaultVolume =
    typeof raw?.defaultVolume === 'number' && Number.isFinite(raw.defaultVolume)
      ? Math.min(3, Math.max(0, raw.defaultVolume))
      : DEFAULT_SETTINGS.defaultVolume
  const preferredSpeed =
    typeof raw?.preferredSpeed === 'number' && Number.isFinite(raw.preferredSpeed)
      ? Math.min(5, Math.max(0.25, raw.preferredSpeed))
      : DEFAULT_SETTINGS.preferredSpeed

  return {
    ...DEFAULT_SETTINGS,
    ...(raw ?? {}),
    defaultVolume,
    preferredSpeed,
    theme: normalizeThemeId(raw?.theme),
    darkTint: normalizeDarkTintId(raw?.darkTint),
    accent: normalizeAccentId(raw?.accent),
    customAccent: normalizeHexColor(raw?.customAccent, DEFAULT_CUSTOM_ACCENT),
    highContrast:
      typeof raw?.highContrast === 'boolean' ? raw.highContrast : DEFAULT_SETTINGS.highContrast,
    reduceMotion,
    respectSystemMotion: reduceMotion === 'system',
    poTokenMode,
    externalPoTokenUrl: normalizeExternalPoTokenUrl(raw?.externalPoTokenUrl),
    manualPoToken:
      typeof raw?.manualPoToken === 'string' ? raw.manualPoToken : DEFAULT_SETTINGS.manualPoToken,
    manualVisitorData:
      typeof raw?.manualVisitorData === 'string'
        ? raw.manualVisitorData
        : DEFAULT_SETTINGS.manualVisitorData,
    loopByDefault:
      typeof raw?.loopByDefault === 'boolean' ? raw.loopByDefault : DEFAULT_SETTINGS.loopByDefault,
    saveSearchHistory:
      typeof raw?.saveSearchHistory === 'boolean'
        ? raw.saveSearchHistory
        : DEFAULT_SETTINGS.saveSearchHistory,
    saveWatchHistory:
      typeof raw?.saveWatchHistory === 'boolean'
        ? raw.saveWatchHistory
        : DEFAULT_SETTINGS.saveWatchHistory,
    maxWatchHistory: clampInt(
      raw?.maxWatchHistory,
      DEFAULT_MAX_WATCH_HISTORY,
      0,
      MAX_HISTORY_LIMIT
    ),
    maxSearchHistory: clampInt(
      raw?.maxSearchHistory,
      DEFAULT_MAX_SEARCH_HISTORY,
      0,
      MAX_SEARCH_HISTORY_LIMIT
    ),
    subtitleStyle: normalizeSubtitleStyle(raw?.subtitleStyle)
  }
}
