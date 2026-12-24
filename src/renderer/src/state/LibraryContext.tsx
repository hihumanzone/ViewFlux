import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode
} from 'react'
import type {
  ChannelFolder,
  HistoryEntry,
  Playlist,
  PlaylistSource,
  PlaylistSummary,
  SavedChannel,
  SearchHistoryEntry
} from '../../../shared/types'
import { useFeedback } from './FeedbackContext'
import { useSettings } from './SettingsContext'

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

interface HistorySubscriptionStore {
  subscribe: (listener: () => void) => () => void
  getEntry: (videoId: string) => HistoryEntry | undefined
}

export interface LibrarySnapshot {
  playlists: Playlist[]
  history: HistoryEntry[]
  searchHistory: SearchHistoryEntry[]
  savedChannels: SavedChannel[]
  channelFolders: ChannelFolder[]
}

const PlaylistsContext = createContext<PlaylistsContextValue | null>(null)
const SavedChannelsContext = createContext<SavedChannelsContextValue | null>(null)
const SearchHistoryContext = createContext<SearchHistoryContextValue | null>(null)
const HistoryContext = createContext<HistoryContextValue | null>(null)
const HistoryActionsContext = createContext<HistoryActionsContextValue | null>(null)
const HistoryStoreContext = createContext<HistorySubscriptionStore | null>(null)

export function LibraryProvider({
  initialData,
  children
}: {
  initialData: LibrarySnapshot | null
  children: ReactNode
}): React.JSX.Element {
  const { toast } = useFeedback()
  const { settings } = useSettings()

  const [playlists, setPlaylists] = useState<Playlist[]>([])
  const [history, setHistory] = useState<HistoryEntry[]>([])
  const [searchHistory, setSearchHistory] = useState<SearchHistoryEntry[]>([])
  const [savedChannels, setSavedChannels] = useState<SavedChannel[]>([])
  const [channelFolders, setChannelFolders] = useState<ChannelFolder[]>([])

  const playlistsRef = useRef(playlists)
  const settingsRef = useRef(settings)
  const pendingHistorySyncRef = useRef(false)
  const historyMapRef = useRef<Map<string, HistoryEntry>>(new Map())
  const historyListenersRef = useRef<Set<() => void>>(new Set())

  useLayoutEffect(() => {
    playlistsRef.current = playlists
  }, [playlists])

  useLayoutEffect(() => {
    settingsRef.current = settings
  }, [settings])

  useEffect(() => {
    if (!initialData) return
    setPlaylists(initialData.playlists)
    setHistory(initialData.history)
    setSearchHistory(initialData.searchHistory)
    setSavedChannels(initialData.savedChannels)
    setChannelFolders(initialData.channelFolders)
  }, [initialData])

  const historyMap = useMemo(() => {
    const map = new Map<string, HistoryEntry>()
    for (const h of history) {
      map.set(h.videoId, h)
    }
    return map
  }, [history])

  useLayoutEffect(() => {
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
    if (!trimmed || !settingsRef.current.saveSearchHistory) return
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

  return (
    <PlaylistsContext.Provider value={playlistsValue}>
      <SavedChannelsContext.Provider value={savedChannelsValue}>
        <SearchHistoryContext.Provider value={searchHistoryValue}>
          <HistoryActionsContext.Provider value={historyActionsValue}>
            <HistoryStoreContext.Provider value={historySubscriptionStore}>
              <HistoryContext.Provider value={historyValue}>{children}</HistoryContext.Provider>
            </HistoryStoreContext.Provider>
          </HistoryActionsContext.Provider>
        </SearchHistoryContext.Provider>
      </SavedChannelsContext.Provider>
    </PlaylistsContext.Provider>
  )
}

function useRequiredContext<T>(ctx: React.Context<T | null>, name: string): T {
  const value = useContext(ctx)
  if (!value) throw new Error(`${name} must be used within LibraryProvider`)
  return value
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
