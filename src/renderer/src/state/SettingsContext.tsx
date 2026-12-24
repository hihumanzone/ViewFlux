import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { DEFAULT_SETTINGS, type Settings } from '../../../shared/types'
import type { ResolvedThemeId } from '../../../shared/theme'
import {
  applyThemeToDocument,
  getSystemPrefersDark,
  saveThemeBootSnapshot
} from '../lib/themeDom'

export interface SettingsContextValue {
  settings: Settings
  resolvedTheme: ResolvedThemeId
  systemPrefersDark: boolean
  isReducedMotion: boolean
  systemPrefersReducedMotion: boolean
  saveSettings: (settings: Settings) => Promise<void>
  updateSettings: (
    patch: Partial<Settings> | ((current: Settings) => Settings)
  ) => Promise<Settings>
}

const SettingsContext = createContext<SettingsContextValue | null>(null)

export function SettingsProvider({
  initialSettings,
  loaded,
  children
}: {
  initialSettings: Settings | null
  loaded: boolean
  children: ReactNode
}): React.JSX.Element {
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS)
  const settingsRef = useRef(settings)
  useLayoutEffect(() => {
    settingsRef.current = settings
  }, [settings])

  // Hydrate once loaded from main process.
  useEffect(() => {
    if (initialSettings) {
      setSettings(initialSettings)
    }
  }, [initialSettings])

  const [systemPrefersReducedMotion, setSystemPrefersReducedMotion] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  })

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    const onChange = (e: MediaQueryListEvent): void => setSystemPrefersReducedMotion(e.matches)
    if (mq.addEventListener) {
      mq.addEventListener('change', onChange)
      return () => mq.removeEventListener('change', onChange)
    }
    mq.addListener(onChange)
    return () => mq.removeListener(onChange)
  }, [])

  const isReducedMotion = useMemo(() => {
    if (settings.reduceMotion === 'on') return true
    if (settings.reduceMotion === 'off') return false
    return systemPrefersReducedMotion
  }, [settings.reduceMotion, systemPrefersReducedMotion])

  useEffect(() => {
    document.documentElement.dataset.reducedMotion = isReducedMotion ? 'true' : 'false'
  }, [isReducedMotion])

  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(getSystemPrefersDark)

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = (e: MediaQueryListEvent): void => setSystemPrefersDark(e.matches)
    if (mq.addEventListener) {
      mq.addEventListener('change', onChange)
      return () => mq.removeEventListener('change', onChange)
    }
    mq.addListener(onChange)
    return () => mq.removeListener(onChange)
  }, [])

  const resolvedTheme = useMemo<ResolvedThemeId>(
    () => (settings.theme === 'system' ? (systemPrefersDark ? 'dark' : 'light') : settings.theme),
    [settings.theme, systemPrefersDark]
  )

  useEffect(() => {
    const snapshot = {
      theme: settings.theme,
      darkTint: settings.darkTint,
      accent: settings.accent,
      customAccent: settings.customAccent,
      highContrast: settings.highContrast
    }
    applyThemeToDocument(snapshot, systemPrefersDark)
    if (loaded) {
      saveThemeBootSnapshot(snapshot)
      void window.api.setWindowTheme?.(snapshot.theme, snapshot.darkTint)
    }
  }, [
    settings.theme,
    settings.darkTint,
    settings.accent,
    settings.customAccent,
    settings.highContrast,
    systemPrefersDark,
    loaded
  ])

  const saveSettings = useCallback(async (next: Settings): Promise<void> => {
    const saved = await window.api.saveSettings(next)
    settingsRef.current = saved
    setSettings(saved)
  }, [])

  // Functional update helper preventing rapid sequential edits from stomping each other.
  const updateSettings = useCallback(
    async (
      patch: Partial<Settings> | ((current: Settings) => Settings)
    ): Promise<Settings> => {
      const next =
        typeof patch === 'function' ? patch(settingsRef.current) : { ...settingsRef.current, ...patch }
      settingsRef.current = next
      setSettings(next)
      const saved = await window.api.saveSettings(next)
      settingsRef.current = saved
      setSettings(saved)
      return saved
    },
    []
  )

  const value = useMemo<SettingsContextValue>(
    () => ({
      settings,
      resolvedTheme,
      systemPrefersDark,
      isReducedMotion,
      systemPrefersReducedMotion,
      saveSettings,
      updateSettings
    }),
    [
      settings,
      resolvedTheme,
      systemPrefersDark,
      isReducedMotion,
      systemPrefersReducedMotion,
      saveSettings,
      updateSettings
    ]
  )

  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>
}

export function useSettings(): SettingsContextValue {
  const value = useContext(SettingsContext)
  if (!value) throw new Error('useSettings must be used within SettingsProvider')
  return value
}
