import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode
} from 'react'
import { APP_VERSION } from '../../../shared/appInfo'
import {
  DEFAULT_SETTINGS,
  type ChannelFolder,
  type HistoryEntry,
  type Playlist,
  type PlaylistSource,
  type PlaylistSummary,
  type SavedChannel,
  type SearchHistoryEntry,
  type Settings,
  type UpdaterStatus
} from '../../../shared/types'
import type { ResolvedThemeId } from '../../../shared/theme'
import {
  applyThemeToDocument,
  getSystemPrefersDark,
  saveThemeBootSnapshot
} from '../lib/themeDom'
import { Dialog } from '../components/Dialog'
import { isReducedMotionActive, usePresenceValue } from '../lib/usePresence'

interface ToastItem {
  id: number
  message: string
  actionLabel?: string
  onAction?: () => void
  exiting?: boolean
}

interface ConfirmRequest {
  message: string
  confirmLabel: string
  danger: boolean
  resolve: (value: boolean) => void
}

export interface FeedbackContextValue {
  toast: (
    message: string,
    options?: { actionLabel?: string; onAction?: () => void; timeout?: number }
  ) => void
  confirm: (message: string, options?: { confirmLabel?: string; danger?: boolean }) => Promise<boolean>
}

export interface SettingsContextValue {
  settings: Settings
  resolvedTheme: ResolvedThemeId
  systemPrefersDark: boolean
  isReducedMotion: boolean
  systemPrefersReducedMotion: boolean
  saveSettings: (settings: Settings) => Promise<void>
}

export interface PlaylistsContextValue {
  playlists: Playlist[]
  refreshPlaylists: () => Promise<void>
  saveYoutubePlaylist: (playlist: PlaylistSource) => Promise<void>
  saveYoutubePlaylistSummary: (playlist: PlaylistSummary) => Promise<void>
  isYoutubePlaylistSaved: (youtubeId: string) => boolean
  removeYoutubePlaylist: (youtubeId: string) => Promise<void>
  touchYoutubePlaylist: (playlist: Playlist) => void
}

export interface SavedChannelsContextValue {
  savedChannels: SavedChannel[]
  channelFolders: ChannelFolder[]
  refreshSavedChannels: () => Promise<void>
  refreshChannelFolders: () => Promise<void>
  saveChannel: (channel: SavedChannel) => Promise<void>
  updateSavedChannel: (channelId: string, patch: Partial<SavedChannel>) => Promise<void>
  removeSavedChannel: (channelId: string) => Promise<void>
  toggleFavoriteChannel: (channelId: string) => Promise<SavedChannel | undefined>
  createChannelFolder: (name: string) => Promise<ChannelFolder>
  renameChannelFolder: (id: string, name: string) => Promise<void>
  deleteChannelFolder: (id: string) => Promise<void>
  isChannelSaved: (channelId: string) => boolean
}

export interface SearchHistoryContextValue {
  searchHistory: SearchHistoryEntry[]
  refreshSearchHistory: () => Promise<void>
  recordSearch: (query: string) => Promise<void>
  removeSearch: (query: string) => Promise<void>
  clearSearchHistory: () => Promise<void>
}

export interface HistoryContextValue {
  history: HistoryEntry[]
  historyMap: ReadonlyMap<string, HistoryEntry>
  refreshHistory: () => Promise<void>
  updateHistoryPosition: (videoId: string, position: number, duration?: number) => void
  getHistoryProgress: (videoId: string, fallbackDuration?: number | null) => number
  getHistoryEntry: (videoId: string) => HistoryEntry | undefined
}

export interface HistoryActionsContextValue {
  refreshHistory: () => Promise<void>
  updateHistoryPosition: (videoId: string, position: number, duration?: number) => void
}

export interface UpdaterContextValue {
  updaterStatus: UpdaterStatus
  checkForUpdates: () => Promise<UpdaterStatus>
  installUpdate: () => Promise<void>
}

export interface DataStatusContextValue {
  loaded: boolean
  exportData: () => Promise<string>
  importData: (json: string) => Promise<{
    success: boolean
    error?: string
    stats?: { playlists: number; savedChannels: number; history: number }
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

interface HistorySubscriptionStore {
  subscribe: (listener: () => void) => () => void
  getEntry: (videoId: string) => HistoryEntry | undefined
}

const FeedbackContext = createContext<FeedbackContextValue | null>(null)
const SettingsContext = createContext<SettingsContextValue | null>(null)
const PlaylistsContext = createContext<PlaylistsContextValue | null>(null)
const SavedChannelsContext = createContext<SavedChannelsContextValue | null>(null)
const SearchHistoryContext = createContext<SearchHistoryContextValue | null>(null)
const HistoryContext = createContext<HistoryContextValue | null>(null)
const HistoryActionsContext = createContext<HistoryActionsContextValue | null>(null)
const HistoryStoreContext = createContext<HistorySubscriptionStore | null>(null)
const UpdaterContext = createContext<UpdaterContextValue | null>(null)
const DataStatusContext = createContext<DataStatusContextValue | null>(null)

/** Upper bound on simultaneously visible toasts; older ones are dropped. */
const MAX_TOASTS = 5

export function AppProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS)
  const [playlists, setPlaylists] = useState<Playlist[]>([])
  const [history, setHistory] = useState<HistoryEntry[]>([])
  const [searchHistory, setSearchHistory] = useState<SearchHistoryEntry[]>([])
  const [savedChannels, setSavedChannels] = useState<SavedChannel[]>([])
  const [channelFolders, setChannelFolders] = useState<ChannelFolder[]>([])
  const [loaded, setLoaded] = useState(false)
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null)

  const toastId = useRef(0)
  const toastTimers = useRef(new Map<number, number>())
  const toastExitTimers = useRef(new Map<number, number>())
  const lastToast = useRef<{ id: number; message: string } | null>(null)
  const confirmPresence = usePresenceValue(confirmRequest, 200)
  const playlistsRef = useRef<Playlist[]>([])
  playlistsRef.current = playlists
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const pendingHistorySyncRef = useRef(false)

  // External-store subscription backing per-video history selectors so cards only
  // re-render when their *own* videoId's HistoryEntry changes.
  const historyMapRef = useRef<Map<string, HistoryEntry>>(new Map())
  const historyListenersRef = useRef<Set<() => void>>(new Set())

  const historyMap = useMemo(() => {
    const map = new Map<string, HistoryEntry>()
    for (const h of history) {
      map.set(h.videoId, h)
    }
    historyMapRef.current = map
    return map
  }, [history])

  useEffect(() => {
    historyMapRef.current = historyMap
    for (const listener of historyListenersRef.current) {
      listener()
    }
  }, [historyMap])

  const historySubscriptionStore = useMemo<HistorySubscriptionStore>(
    () => ({
      subscribe: (listener: () => void) => {
        historyListenersRef.current.add(listener)
        return () => {
          historyListenersRef.current.delete(listener)
        }
      },
      getEntry: (videoId: string) => historyMapRef.current.get(videoId)
    }),
    []
  )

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
        setSettings(s)
        setPlaylists(p)
        setHistory(h)
        setSearchHistory(sh)
        setSavedChannels(sc)
        setChannelFolders(cf)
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

  const [systemPrefersReducedMotion, setSystemPrefersReducedMotion] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  })

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    const onChange = (e: MediaQueryListEvent): void => {
      setSystemPrefersReducedMotion(e.matches)
    }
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
    const onChange = (e: MediaQueryListEvent): void => {
      setSystemPrefersDark(e.matches)
    }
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

  const saveSettings = useCallback(async (next: Settings) => {
    const saved = await window.api.saveSettings(next)
    setSettings(saved)
  }, [])

  const refreshSavedChannels = useCallback(async () => {
    setSavedChannels(await window.api.getSavedChannels())
  }, [])

  const refreshChannelFolders = useCallback(async () => {
    setChannelFolders(await window.api.getChannelFolders())
  }, [])

  const saveChannel = useCallback(async (channel: SavedChannel) => {
    await window.api.saveChannel(channel)
    setSavedChannels(await window.api.getSavedChannels())
  }, [])

  const updateSavedChannel = useCallback(async (channelId: string, patch: Partial<SavedChannel>) => {
    await window.api.updateSavedChannel(channelId, patch)
    setSavedChannels(await window.api.getSavedChannels())
  }, [])

  const removeSavedChannel = useCallback(async (channelId: string) => {
    await window.api.removeSavedChannel(channelId)
    setSavedChannels(await window.api.getSavedChannels())
  }, [])

  const toggleFavoriteChannel = useCallback(async (channelId: string) => {
    const updated = await window.api.toggleFavoriteChannel(channelId)
    setSavedChannels(await window.api.getSavedChannels())
    return updated
  }, [])

  const createChannelFolder = useCallback(async (name: string): Promise<ChannelFolder> => {
    const folder = await window.api.createChannelFolder(name)
    setChannelFolders(await window.api.getChannelFolders())
    return folder
  }, [])

  const renameChannelFolder = useCallback(async (id: string, name: string) => {
    await window.api.renameChannelFolder(id, name)
    setChannelFolders(await window.api.getChannelFolders())
  }, [])

  const deleteChannelFolder = useCallback(async (id: string) => {
    await window.api.deleteChannelFolder(id)
    const [sc, cf] = await Promise.all([
      window.api.getSavedChannels(),
      window.api.getChannelFolders()
    ])
    setSavedChannels(sc)
    setChannelFolders(cf)
  }, [])

  const refreshPlaylists = useCallback(async () => {
    setPlaylists(await window.api.getPlaylists())
  }, [])

  const refreshHistory = useCallback(async () => {
    setHistory(await window.api.getHistory())
  }, [])

  const refreshSearchHistory = useCallback(async () => {
    setSearchHistory(await window.api.getSearchHistory())
  }, [])

  const recordSearch = useCallback(async (query: string) => {
    const trimmed = query.trim()
    if (!trimmed) return
    await window.api.addSearchHistory(trimmed)
    setSearchHistory(await window.api.getSearchHistory())
  }, [])

  const removeSearch = useCallback(async (query: string) => {
    await window.api.removeSearchHistory(query)
    setSearchHistory(await window.api.getSearchHistory())
  }, [])

  const clearSearchHistory = useCallback(async () => {
    await window.api.clearSearchHistory()
    setSearchHistory([])
  }, [])

  const dismissToast = useCallback((id: number) => {
    const timer = toastTimers.current.get(id)
    if (timer !== undefined) {
      window.clearTimeout(timer)
      toastTimers.current.delete(id)
    }
    if (lastToast.current?.id === id) lastToast.current = null
    if (isReducedMotionActive()) {
      setToasts((prev) => prev.filter((t) => t.id !== id))
      return
    }
    if (toastExitTimers.current.has(id)) return
    setToasts((prev) => prev.map((t) => (t.id === id ? { ...t, exiting: true } : t)))
    toastExitTimers.current.set(
      id,
      window.setTimeout(() => {
        toastExitTimers.current.delete(id)
        setToasts((prev) => prev.filter((t) => t.id !== id))
      }, 190)
    )
  }, [])

  useEffect(() => {
    const timers = toastTimers.current
    const exitTimers = toastExitTimers.current
    return () => {
      for (const timer of timers.values()) window.clearTimeout(timer)
      for (const timer of exitTimers.values()) window.clearTimeout(timer)
      timers.clear()
      exitTimers.clear()
    }
  }, [])

  const toast = useCallback<FeedbackContextValue['toast']>(
    (message, options) => {
      const timeout = options?.timeout ?? (options?.actionLabel ? 7000 : 4000)
      const schedule = (id: number): void => {
        const pending = toastTimers.current.get(id)
        if (pending !== undefined) window.clearTimeout(pending)
        toastTimers.current.set(id, window.setTimeout(() => dismissToast(id), timeout))
      }

      const previous = lastToast.current
      if (previous && previous.message === message) {
        schedule(previous.id)
        return
      }

      const id = ++toastId.current
      lastToast.current = { id, message }
      setToasts((prev) =>
        [
          ...prev,
          { id, message, actionLabel: options?.actionLabel, onAction: options?.onAction }
        ].slice(-MAX_TOASTS)
      )
      schedule(id)
    },
    [dismissToast]
  )

  const confirm = useCallback<FeedbackContextValue['confirm']>((message, options) => {
    return new Promise<boolean>((resolve) => {
      setConfirmRequest({
        message,
        confirmLabel: options?.confirmLabel ?? 'Confirm',
        danger: options?.danger ?? false,
        resolve
      })
    })
  }, [])

  const saveYoutubePlaylist = useCallback<PlaylistsContextValue['saveYoutubePlaylist']>(
    async (source) => {
      if (playlistsRef.current.some((p) => p.youtubeId === source.youtubeId)) return
      await window.api.createPlaylist(source.name, {
        youtubeId: source.youtubeId,
        name: source.name,
        author: source.author ?? null,
        countText: source.countText ?? null,
        thumbnail: source.thumbnail ?? null
      })
      await refreshPlaylists()
      toast(`Saved "${source.name}" to playlists`)
    },
    [refreshPlaylists, toast]
  )

  const getHistoryProgress = useCallback(
    (videoId: string, fallbackDuration?: number | null): number => {
      const match = historyMap.get(videoId)
      if (!match || match.position <= 0) return 0
      const duration = match.duration || fallbackDuration
      if (!duration || duration <= 0) return 0
      return Math.min(1, Math.max(0, match.position / duration))
    },
    [historyMap]
  )

  const getHistoryEntry = useCallback(
    (videoId: string): HistoryEntry | undefined => historyMap.get(videoId),
    [historyMap]
  )

  const updateHistoryPosition = useCallback((videoId: string, position: number, duration?: number) => {
    if (!settingsRef.current.saveWatchHistory) return
    void window.api.updateHistoryPosition(videoId, position)
    setHistory((prev) => {
      const idx = prev.findIndex((h) => h.videoId === videoId)
      if (idx === -1) {
        if (!pendingHistorySyncRef.current) {
          pendingHistorySyncRef.current = true
          void window.api
            .getHistory()
            .then((latest) => setHistory(latest))
            .catch(() => undefined)
            .finally(() => {
              pendingHistorySyncRef.current = false
            })
        }
        return prev
      }
      const existing = prev[idx]
      if (
        Math.abs(existing.position - position) < 0.5 &&
        (!duration || existing.duration === duration)
      ) {
        return prev
      }
      const updated: HistoryEntry = {
        ...existing,
        position,
        duration: duration ?? existing.duration,
        watchedAt: Date.now()
      }
      const next = [...prev]
      next[idx] = updated
      return next
    })
  }, [])

  const savedChannelsSet = useMemo(
    () => new Set(savedChannels.map((c) => c.channelId)),
    [savedChannels]
  )

  const isChannelSaved = useCallback(
    (channelId: string): boolean => savedChannelsSet.has(channelId),
    [savedChannelsSet]
  )

  const savedPlaylistsSet = useMemo(
    () => new Set(playlists.map((p) => p.youtubeId).filter((id): id is string => Boolean(id))),
    [playlists]
  )

  const isYoutubePlaylistSaved = useCallback(
    (youtubeId: string): boolean => savedPlaylistsSet.has(youtubeId),
    [savedPlaylistsSet]
  )

  const removeYoutubePlaylist = useCallback<PlaylistsContextValue['removeYoutubePlaylist']>(
    async (youtubeId: string) => {
      const target = playlistsRef.current.find((p) => p.youtubeId === youtubeId)
      if (!target) return
      await window.api.deletePlaylist(target.id)
      await refreshPlaylists()
      toast(`Removed "${target.name}" from playlists`)
    },
    [refreshPlaylists, toast]
  )

  const saveYoutubePlaylistSummary = useCallback<PlaylistsContextValue['saveYoutubePlaylistSummary']>(
    async (summary) => {
      await saveYoutubePlaylist({
        youtubeId: summary.id,
        name: summary.title,
        author: summary.author,
        countText: summary.countText,
        thumbnail: summary.thumbnail
      })
    },
    [saveYoutubePlaylist]
  )

  const touchYoutubePlaylist = useCallback<PlaylistsContextValue['touchYoutubePlaylist']>((playlist) => {
    setPlaylists((prev) =>
      prev.map((p) =>
        p.id === playlist.id
          ? {
              ...p,
              name: playlist.name,
              countText: playlist.countText ?? p.countText,
              thumbnail: playlist.thumbnail ?? p.thumbnail,
              syncedAt: Date.now()
            }
          : p
      )
    )
  }, [])

  const [updaterStatus, setUpdaterStatus] = useState<UpdaterStatus>({
    state: 'idle',
    currentVersion: APP_VERSION
  })

  useEffect(() => {
    void window.api.getUpdaterStatus().then((s) => {
      if (s) setUpdaterStatus(s)
    })
    const unsub = window.api.onUpdaterStatus((s) => {
      setUpdaterStatus(s)
      if (s.state === 'downloaded') {
        toast(`ViewFlux v${s.availableVersion ?? ''} is downloaded and ready to install.`, {
          actionLabel: 'Restart now',
          onAction: () => {
            void window.api.installUpdate()
          },
          timeout: 15000
        })
      }
    })
    return unsub
  }, [toast])

  const checkForUpdates = useCallback(async () => {
    setUpdaterStatus((prev) => ({ ...prev, state: 'checking', error: undefined }))
    const res = await window.api.checkForUpdates()
    setUpdaterStatus(res)
    return res
  }, [])

  const installUpdate = useCallback(async () => {
    await window.api.installUpdate()
  }, [])

  const exportData = useCallback(async (): Promise<string> => {
    return window.api.exportData()
  }, [])

  const importData = useCallback(async (json: string) => {
    const res = await window.api.importData(json)
    if (res.success) {
      const [s, p, h, sh, sc, cf] = await Promise.all([
        window.api.getSettings(),
        window.api.getPlaylists(),
        window.api.getHistory(),
        window.api.getSearchHistory(),
        window.api.getSavedChannels(),
        window.api.getChannelFolders()
      ])
      setSettings(s)
      setPlaylists(p)
      setHistory(h)
      setSearchHistory(sh)
      setSavedChannels(sc)
      setChannelFolders(cf)
    }
    return res
  }, [])

  const feedbackValue = useMemo<FeedbackContextValue>(
    () => ({ toast, confirm }),
    [toast, confirm]
  )

  const settingsValue = useMemo<SettingsContextValue>(
    () => ({
      settings,
      resolvedTheme,
      systemPrefersDark,
      isReducedMotion,
      systemPrefersReducedMotion,
      saveSettings
    }),
    [settings, resolvedTheme, systemPrefersDark, isReducedMotion, systemPrefersReducedMotion, saveSettings]
  )

  const playlistsValue = useMemo<PlaylistsContextValue>(
    () => ({
      playlists,
      refreshPlaylists,
      saveYoutubePlaylist,
      saveYoutubePlaylistSummary,
      isYoutubePlaylistSaved,
      removeYoutubePlaylist,
      touchYoutubePlaylist
    }),
    [
      playlists,
      refreshPlaylists,
      saveYoutubePlaylist,
      saveYoutubePlaylistSummary,
      isYoutubePlaylistSaved,
      removeYoutubePlaylist,
      touchYoutubePlaylist
    ]
  )

  const savedChannelsValue = useMemo<SavedChannelsContextValue>(
    () => ({
      savedChannels,
      channelFolders,
      refreshSavedChannels,
      refreshChannelFolders,
      saveChannel,
      updateSavedChannel,
      removeSavedChannel,
      toggleFavoriteChannel,
      createChannelFolder,
      renameChannelFolder,
      deleteChannelFolder,
      isChannelSaved
    }),
    [
      savedChannels,
      channelFolders,
      refreshSavedChannels,
      refreshChannelFolders,
      saveChannel,
      updateSavedChannel,
      removeSavedChannel,
      toggleFavoriteChannel,
      createChannelFolder,
      renameChannelFolder,
      deleteChannelFolder,
      isChannelSaved
    ]
  )

  const searchHistoryValue = useMemo<SearchHistoryContextValue>(
    () => ({
      searchHistory,
      refreshSearchHistory,
      recordSearch,
      removeSearch,
      clearSearchHistory
    }),
    [searchHistory, refreshSearchHistory, recordSearch, removeSearch, clearSearchHistory]
  )

  const historyValue = useMemo<HistoryContextValue>(
    () => ({
      history,
      historyMap,
      refreshHistory,
      updateHistoryPosition,
      getHistoryProgress,
      getHistoryEntry
    }),
    [history, historyMap, refreshHistory, updateHistoryPosition, getHistoryProgress, getHistoryEntry]
  )

  const historyActionsValue = useMemo<HistoryActionsContextValue>(
    () => ({ refreshHistory, updateHistoryPosition }),
    [refreshHistory, updateHistoryPosition]
  )

  const updaterValue = useMemo<UpdaterContextValue>(
    () => ({ updaterStatus, checkForUpdates, installUpdate }),
    [updaterStatus, checkForUpdates, installUpdate]
  )

  const dataStatusValue = useMemo<DataStatusContextValue>(
    () => ({ loaded, exportData, importData }),
    [loaded, exportData, importData]
  )

  const respond = (result: boolean): void => {
    confirmRequest?.resolve(result)
    setConfirmRequest(null)
  }

  return (
    <FeedbackContext.Provider value={feedbackValue}>
      <SettingsContext.Provider value={settingsValue}>
        <PlaylistsContext.Provider value={playlistsValue}>
          <SavedChannelsContext.Provider value={savedChannelsValue}>
            <SearchHistoryContext.Provider value={searchHistoryValue}>
              <HistoryActionsContext.Provider value={historyActionsValue}>
                <HistoryStoreContext.Provider value={historySubscriptionStore}>
                  <HistoryContext.Provider value={historyValue}>
                    <UpdaterContext.Provider value={updaterValue}>
                      <DataStatusContext.Provider value={dataStatusValue}>
                        {children}
                        <div className="toast-stack" role="status" aria-live="polite" aria-relevant="additions text">
                          {toasts.map((t) => (
                            <div
                              key={t.id}
                              className="toast"
                              data-state={t.exiting ? 'closing' : 'open'}
                            >
                              <span className="toast__message">{t.message}</span>
                              {t.actionLabel && (
                                <button
                                  className="toast__action"
                                  onClick={() => {
                                    t.onAction?.()
                                    dismissToast(t.id)
                                  }}
                                >
                                  {t.actionLabel}
                                </button>
                              )}
                              <button className="toast__close" aria-label="Dismiss" onClick={() => dismissToast(t.id)}>
                                <svg width={14} height={14} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                  <path d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z" />
                                </svg>
                              </button>
                            </div>
                          ))}
                        </div>
                        {confirmPresence.mounted && confirmPresence.value && (
                          <Dialog
                            title={confirmPresence.value.message}
                            open={confirmRequest != null}
                            initialFocus="auto"
                            onClose={() => respond(false)}
                          >
                            <div className="modal__actions">
                              <button className="btn btn--text" autoFocus onClick={() => respond(false)}>
                                Cancel
                              </button>
                              <button
                                className={`btn ${confirmPresence.value.danger ? 'btn--danger' : 'btn--filled'}`}
                                onClick={() => respond(true)}
                              >
                                {confirmPresence.value.confirmLabel}
                              </button>
                            </div>
                          </Dialog>
                        )}
                      </DataStatusContext.Provider>
                    </UpdaterContext.Provider>
                  </HistoryContext.Provider>
                </HistoryStoreContext.Provider>
              </HistoryActionsContext.Provider>
            </SearchHistoryContext.Provider>
          </SavedChannelsContext.Provider>
        </PlaylistsContext.Provider>
      </SettingsContext.Provider>
    </FeedbackContext.Provider>
  )
}

function useRequiredContext<T>(ctx: React.Context<T | null>, name: string): T {
  const value = useContext(ctx)
  if (!value) throw new Error(`${name} must be used within AppProvider`)
  return value
}

export function useFeedback(): FeedbackContextValue {
  return useRequiredContext(FeedbackContext, 'useFeedback')
}

export function useSettings(): SettingsContextValue {
  return useRequiredContext(SettingsContext, 'useSettings')
}

export function usePlaylists(): PlaylistsContextValue {
  return useRequiredContext(PlaylistsContext, 'usePlaylists')
}

export function useSavedChannels(): SavedChannelsContextValue {
  return useRequiredContext(SavedChannelsContext, 'useSavedChannels')
}

export function useSearchHistory(): SearchHistoryContextValue {
  return useRequiredContext(SearchHistoryContext, 'useSearchHistory')
}

export function useHistory(): HistoryContextValue {
  return useRequiredContext(HistoryContext, 'useHistory')
}

export function useHistoryActions(): HistoryActionsContextValue {
  return useRequiredContext(HistoryActionsContext, 'useHistoryActions')
}

/** Subscribes to a single video's HistoryEntry via useSyncExternalStore without cascading across sibling cards. */
export function useVideoHistoryEntry(videoId: string | null | undefined): HistoryEntry | undefined {
  const store = useRequiredContext(HistoryStoreContext, 'useVideoHistoryEntry')
  return useSyncExternalStore(
    store.subscribe,
    () => (videoId ? store.getEntry(videoId) : undefined),
    () => undefined
  )
}

export function useUpdater(): UpdaterContextValue {
  return useRequiredContext(UpdaterContext, 'useUpdater')
}

export function useDataStatus(): DataStatusContextValue {
  return useRequiredContext(DataStatusContext, 'useDataStatus')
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
