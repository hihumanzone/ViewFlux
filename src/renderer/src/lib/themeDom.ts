import {
  CUSTOM_ACCENT_VAR_KEYS,
  DEFAULT_ACCENT,
  DEFAULT_CUSTOM_ACCENT,
  DEFAULT_DARK_TINT,
  DEFAULT_THEME,
  THEME_BOOT_STORAGE_KEY,
  deriveCustomAccentVars,
  normalizeAccentId,
  normalizeDarkTintId,
  normalizeHexColor,
  normalizeThemeId,
  resolveTheme,
  type DarkTintId,
  type ResolvedThemeId,
  type ThemeId
} from '../../../shared/theme'

export interface ThemeBootSnapshot {
  theme: ThemeId
  darkTint: DarkTintId
  accent: string
  customAccent: string
  highContrast: boolean
}

export function getSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return true
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

export function readThemeBootSnapshot(): ThemeBootSnapshot | null {
  try {
    const raw = window.localStorage.getItem(THEME_BOOT_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<ThemeBootSnapshot>
    return {
      theme: normalizeThemeId(parsed.theme),
      darkTint: normalizeDarkTintId(parsed.darkTint),
      accent: normalizeAccentId(parsed.accent),
      customAccent: normalizeHexColor(parsed.customAccent, DEFAULT_CUSTOM_ACCENT),
      highContrast: Boolean(parsed.highContrast)
    }
  } catch {
    return null
  }
}

export function saveThemeBootSnapshot(snapshot: ThemeBootSnapshot): void {
  try {
    window.localStorage.setItem(THEME_BOOT_STORAGE_KEY, JSON.stringify(snapshot))
  } catch {
    /* ignore storage quota / privacy errors */
  }
}

export function applyThemeToDocument(
  snapshot: ThemeBootSnapshot,
  systemIsDark: boolean
): ResolvedThemeId {
  const root = document.documentElement
  const resolved = resolveTheme(snapshot.theme, systemIsDark)
  root.dataset.theme = resolved
  root.dataset.tint = resolved === 'dark' || resolved === 'amoled' ? snapshot.darkTint : 'blue'
  root.dataset.accent = snapshot.accent
  root.dataset.contrast = snapshot.highContrast ? 'high' : 'normal'

  if (snapshot.accent === 'custom') {
    const vars = deriveCustomAccentVars(snapshot.customAccent, resolved === 'light')
    for (const [key, value] of Object.entries(vars)) {
      root.style.setProperty(key, value)
    }
  } else {
    for (const key of CUSTOM_ACCENT_VAR_KEYS) {
      root.style.removeProperty(key)
    }
  }
  return resolved
}

/** Applied synchronously before React mounts so first paint matches the user's saved theme. */
export function applyBootTheme(): void {
  const saved = readThemeBootSnapshot() ?? {
    theme: DEFAULT_THEME,
    darkTint: DEFAULT_DARK_TINT,
    accent: DEFAULT_ACCENT,
    customAccent: DEFAULT_CUSTOM_ACCENT,
    highContrast: false
  }
  applyThemeToDocument(saved, getSystemPrefersDark())
}
