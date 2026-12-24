import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode
} from 'react'
import type { DataImportPreview, ImportMode, Settings } from '../../../shared/types'
import { FeedbackProvider, useFeedback, type FeedbackContextValue } from './FeedbackContext'
import { SettingsProvider, useSettings, type SettingsContextValue } from './SettingsContext'
import {
  LibraryProvider,
  useHistory,
  useHistoryActions,
  usePlaylists,
  useSavedChannels,
  useSearchHistory,
  useVideoHistoryEntry,
  type HistoryActionsContextValue,
  type HistoryContextValue,
  type LibrarySnapshot,
  type PlaylistsContextValue,
  type SavedChannelsContextValue,
  type SearchHistoryContextValue
} from './LibraryContext'
import { UpdaterProvider, useUpdater, type UpdaterContextValue } from './UpdaterContext'

export interface DataStatusContextValue {
  loaded: boolean
  exportData: () => Promise<string>
  previewImportData: (json: string) => Promise<DataImportPreview>
  importData: (
    json: string,
    mode?: ImportMode
  ) => Promise<{
    success: boolean
    error?: string
    stats?: { playlists: number; savedChannels: number; history: number; searchHistory?: number }
  }>
}

export type AppContextValue = SettingsContextValue &
  PlaylistsContextValue &
  SavedChannelsContextValue &
  SearchHistoryContextValue &
  HistoryContextValue &
  FeedbackContextValue &
  UpdaterContextValue &
  DataStatusContextValue

const DataStatusContext = createContext<DataStatusContextValue | null>(null)

export function AppProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const [loaded, setLoaded] = useState(false)
  const [initialSettings, setInitialSettings] = useState<Settings | null>(null)
  const [initialLibrary, setInitialLibrary] = useState<LibrarySnapshot | null>(null)

  const hydrateAll = useCallback(async () => {
    const [s, p, h, sh, sc, cf] = await Promise.all([
      window.api.getSettings(),
      window.api.getPlaylists(),
      window.api.getHistory(),
      window.api.getSearchHistory(),
      window.api.getSavedChannels(),
      window.api.getChannelFolders()
    ])
    setInitialSettings(s)
    setInitialLibrary({
      playlists: p,
      history: h,
      searchHistory: sh,
      savedChannels: sc,
      channelFolders: cf
    })
  }, [])

  useEffect(() => {
    let active = true
    void (async () => {
      try {
        const [s, p, h, sh, sc, cf] = await Promise.all([
          window.api.getSettings(),
          window.api.getPlaylists(),
          window.api.getHistory(),
          window.api.getSearchHistory(),
          window.api.getSavedChannels(),
          window.api.getChannelFolders()
        ])
        if (!active) return
        setInitialSettings(s)
        setInitialLibrary({
          playlists: p,
          history: h,
          searchHistory: sh,
          savedChannels: sc,
          channelFolders: cf
        })
      } catch (err) {
        console.error('[app] failed to load initial state', err)
      } finally {
        if (active) setLoaded(true)
      }
    })()
    return () => {
      active = false
    }
  }, [])

  const exportData = useCallback(async (): Promise<string> => {
    return window.api.exportData()
  }, [])

  const previewImportData = useCallback(async (json: string): Promise<DataImportPreview> => {
    return window.api.previewImportData(json)
  }, [])

  const importData = useCallback<DataStatusContextValue['importData']>(
    async (json, mode = 'merge') => {
      const res = await window.api.importData(json, mode)
      if (res.success) {
        await hydrateAll()
      }
      return res
    },
    [hydrateAll]
  )

  const dataStatusValue = useMemo<DataStatusContextValue>(
    () => ({ loaded, exportData, previewImportData, importData }),
    [loaded, exportData, previewImportData, importData]
  )

  return (
    <FeedbackProvider>
      <SettingsProvider initialSettings={initialSettings} loaded={loaded}>
        <LibraryProvider initialData={initialLibrary}>
          <UpdaterProvider>
            <DataStatusContext.Provider value={dataStatusValue}>
              {children}
            </DataStatusContext.Provider>
          </UpdaterProvider>
        </LibraryProvider>
      </SettingsProvider>
    </FeedbackProvider>
  )
}

export function useDataStatus(): DataStatusContextValue {
  const value = useContext(DataStatusContext)
  if (!value) throw new Error('useDataStatus must be used within AppProvider')
  return value
}

export {
  useFeedback,
  useSettings,
  usePlaylists,
  useSavedChannels,
  useSearchHistory,
  useHistory,
  useHistoryActions,
  useVideoHistoryEntry,
  useUpdater
}

export type {
  FeedbackContextValue,
  SettingsContextValue,
  PlaylistsContextValue,
  SavedChannelsContextValue,
  SearchHistoryContextValue,
  HistoryContextValue,
  HistoryActionsContextValue,
  UpdaterContextValue
}

/** Backward-compatible combined hook; prefer slice hooks above in hot render paths. */
export function useApp(): AppContextValue {
  const settings = useSettings()
  const playlists = usePlaylists()
  const savedChannels = useSavedChannels()
  const searchHistory = useSearchHistory()
  const history = useHistory()
  const feedback = useFeedback()
  const updater = useUpdater()
  const dataStatus = useDataStatus()

  return useMemo(
    () => ({
      ...settings,
      ...playlists,
      ...savedChannels,
      ...searchHistory,
      ...history,
      ...feedback,
      ...updater,
      ...dataStatus
    }),
    [settings, playlists, savedChannels, searchHistory, history, feedback, updater, dataStatus]
  )
}
