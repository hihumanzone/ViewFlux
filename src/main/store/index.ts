import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type {
  AppData,
  ChannelFolder,
  DataImportPreview,
  DataImportResult,
  HistoryEntry,
  ImportMode,
  Playlist,
  PlaylistSource,
  PlaylistVideo,
  SavedChannel,
  SearchHistoryEntry,
  Settings,
  WindowBounds
} from '../../shared/types'
import { applyBackupImport, previewBackup, serializeBackup } from './backup'
import { enrichVideoFromHistory, trimDataToLimits } from './collections'
import {
  DEFAULT_MAX_SEARCH_HISTORY,
  DEFAULT_MAX_WATCH_HISTORY,
  defaultData,
  withSettingDefaults
} from './defaults'
import { loadStoreData, writeStoreAtomic, type StorePaths } from './persistence'

export type { StorePaths }

/**
 * Dependency-free persistence layer held in memory with atomic unique-tmp +
 * fsync writes, periodic backup copies, and serialized flush loops.
 */
export class Store {
  private readonly userDataDir: string
  private readonly file: string
  private readonly backupFile: string
  private readonly paths: StorePaths
  private data: AppData = defaultData()
  private historyMap = new Map<string, HistoryEntry>()
  private loaded = false
  private loadPromise: Promise<void>
  private saveTimer: NodeJS.Timeout | null = null
  private activeFlush: Promise<void> | null = null
  private dirty = false
  private isStructuralDirty = false
  private lastBackupAt = 0

  constructor(paths: StorePaths) {
    this.paths = paths
    this.userDataDir = paths.userDataDir
    this.file = join(paths.userDataDir, 'viewflux-data.json')
    this.backupFile = `${this.file}.bak`
    this.loadPromise = this.load()
  }

  private async load(): Promise<void> {
    try {
      const result = await loadStoreData(this.paths)
      this.data = result.data
      this.rebuildHistoryIndex()
      if (result.recovered) {
        this.dirty = true
        this.isStructuralDirty = true
      }
    } finally {
      this.loaded = true
      if (this.dirty) this.scheduleSave(this.isStructuralDirty)
    }
  }

  private rebuildHistoryIndex(): void {
    this.historyMap.clear()
    for (const h of this.data.history) {
      this.historyMap.set(h.videoId, h)
    }
  }

  async ready(): Promise<void> {
    await this.loadPromise
    await fs.mkdir(this.userDataDir, { recursive: true }).catch(() => undefined)
  }

  private scheduleSave(structural = true): void {
    if (!this.loaded) return
    this.dirty = true
    if (structural) this.isStructuralDirty = true
    if (this.saveTimer) {
      if (structural) {
        clearTimeout(this.saveTimer)
        this.saveTimer = setTimeout(() => {
          this.saveTimer = null
          void this.flush()
        }, 400)
      }
      return
    }
    const delay = structural ? 400 : 15_000
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      void this.flush()
    }, delay)
  }

  async flush(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
    }
    if (this.activeFlush) {
      await this.activeFlush
      if (!this.dirty) return
    }
    if (!this.dirty) return

    this.activeFlush = (async () => {
      while (this.dirty) {
        const structural = this.isStructuralDirty
        this.dirty = false
        this.isStructuralDirty = false
        const shouldBackup = structural || Date.now() - this.lastBackupAt > 10 * 60 * 1000
        try {
          const backedUp = await writeStoreAtomic(this.file, this.backupFile, this.data, shouldBackup)
          if (backedUp) this.lastBackupAt = Date.now()
        } catch (err) {
          // Restore dirty flags so the failed save is retried instead of silently lost.
          this.dirty = true
          if (structural) this.isStructuralDirty = true
          console.error('[store] failed to persist data', err)
          break
        }
      }
    })().finally(() => {
      this.activeFlush = null
    })

    await this.activeFlush
  }

  // ---- Window state -------------------------------------------------------
  getWindowMaximized(): boolean {
    return Boolean(this.data.windowMaximized)
  }

  setWindowMaximized(maximized: boolean): void {
    if (!this.loaded || this.data.windowMaximized === maximized) return
    this.data.windowMaximized = maximized
    this.scheduleSave(false)
  }

  getWindowBounds(): WindowBounds | undefined {
    return this.data.windowBounds ? { ...this.data.windowBounds } : undefined
  }

  setWindowBounds(bounds: WindowBounds): void {
    if (!this.loaded) return
    const prev = this.data.windowBounds
    if (
      prev &&
      prev.width === bounds.width &&
      prev.height === bounds.height &&
      prev.x === bounds.x &&
      prev.y === bounds.y
    ) {
      return
    }
    this.data.windowBounds = { ...bounds }
    this.scheduleSave(false)
  }

  // ---- Settings -----------------------------------------------------------
  getSettings(): Settings {
    return { ...this.data.settings }
  }

  saveSettings(settings: Settings): Settings {
    this.data.settings = withSettingDefaults(settings)
    trimDataToLimits(this.data)
    this.rebuildHistoryIndex()
    this.scheduleSave()
    return { ...this.data.settings }
  }

  // ---- History ------------------------------------------------------------
  getHistory(): HistoryEntry[] {
    return this.data.history
  }

  addHistory(entry: HistoryEntry): void {
    if (!this.loaded || !this.data.settings.saveWatchHistory) return
    const maxWatch =
      typeof this.data.settings.maxWatchHistory === 'number' &&
      Number.isFinite(this.data.settings.maxWatchHistory) &&
      this.data.settings.maxWatchHistory >= 0
        ? Math.trunc(this.data.settings.maxWatchHistory)
        : DEFAULT_MAX_WATCH_HISTORY
    if (maxWatch === 0) return

    const idx = this.data.history.findIndex((h) => h.videoId === entry.videoId)
    let finalEntry: HistoryEntry
    if (idx !== -1) {
      const existing = this.data.history[idx]
      this.data.history.splice(idx, 1)
      finalEntry = {
        ...existing,
        ...entry,
        authorId: entry.authorId ?? existing.authorId ?? null,
        authorAvatar: entry.authorAvatar ?? existing.authorAvatar ?? null,
        viewCount: entry.viewCount ?? existing.viewCount ?? null,
        published: entry.published ?? existing.published ?? null,
        publishTimestamp: entry.publishTimestamp ?? existing.publishTimestamp ?? null,
        isPremiere: entry.isPremiere ?? existing.isPremiere ?? false,
        isStreamed: entry.isStreamed ?? existing.isStreamed ?? false,
        isLive: entry.isLive ?? existing.isLive ?? false
      }
      this.data.history.unshift(finalEntry)
    } else {
      finalEntry = { ...entry }
      this.data.history.unshift(finalEntry)
    }
    this.historyMap.set(entry.videoId, finalEntry)
    while (this.data.history.length > maxWatch) {
      const removed = this.data.history.pop()
      if (removed) this.historyMap.delete(removed.videoId)
    }
    this.scheduleSave()
  }

  updateHistoryPosition(videoId: string, position: number): void {
    if (!this.loaded || !this.data.settings.saveWatchHistory) return
    if (!videoId || !Number.isFinite(position) || position < 0) return
    const entry = this.historyMap.get(videoId)
    if (!entry) return
    if (position > 0 && Math.abs(entry.position - position) < 0.5) return
    entry.position = position
    entry.watchedAt = Date.now()
    this.scheduleSave(false)
  }

  removeHistory(videoId: string): void {
    if (!this.loaded) return
    const idx = this.data.history.findIndex((h) => h.videoId === videoId)
    if (idx !== -1) {
      this.data.history.splice(idx, 1)
      this.historyMap.delete(videoId)
      this.scheduleSave()
    }
  }

  clearHistory(): void {
    if (!this.loaded) return
    this.data.history = []
    this.historyMap.clear()
    this.scheduleSave()
  }

  // ---- Search history -----------------------------------------------------
  getSearchHistory(): SearchHistoryEntry[] {
    return this.data.searchHistory
  }

  addSearchHistory(query: string): void {
    if (!this.loaded || !this.data.settings.saveSearchHistory) return
    const q = query.trim()
    if (!q) return
    const maxSearch =
      typeof this.data.settings.maxSearchHistory === 'number' &&
      Number.isFinite(this.data.settings.maxSearchHistory) &&
      this.data.settings.maxSearchHistory >= 0
        ? Math.trunc(this.data.settings.maxSearchHistory)
        : DEFAULT_MAX_SEARCH_HISTORY
    if (maxSearch === 0) return

    const idx = this.data.searchHistory.findIndex((s) => s.query === q)
    if (idx !== -1) this.data.searchHistory.splice(idx, 1)
    this.data.searchHistory.unshift({ query: q, searchedAt: Date.now() })
    if (this.data.searchHistory.length > maxSearch) {
      this.data.searchHistory.length = maxSearch
    }
    this.scheduleSave()
  }

  removeSearchHistory(query: string): void {
    if (!this.loaded) return
    const idx = this.data.searchHistory.findIndex((s) => s.query === query)
    if (idx !== -1) {
      this.data.searchHistory.splice(idx, 1)
      this.scheduleSave()
    }
  }

  clearSearchHistory(): void {
    if (!this.loaded) return
    this.data.searchHistory = []
    this.scheduleSave()
  }

  // ---- Playlists ----------------------------------------------------------
  getPlaylists(): Playlist[] {
    return this.data.playlists
  }

  private findPlaylist(id: string): Playlist | undefined {
    return this.data.playlists.find((p) => p.id === id)
  }

  createPlaylist(name: string, source?: PlaylistSource): Playlist {
    if (source) {
      const existing = this.data.playlists.find(
        (p) => p.kind === 'youtube' && p.youtubeId === source.youtubeId
      )
      if (existing) {
        existing.name = source.name.trim() || existing.name
        existing.author = source.author ?? existing.author
        existing.countText = source.countText ?? existing.countText
        existing.thumbnail = source.thumbnail ?? existing.thumbnail
        existing.syncedAt = Date.now()
        this.scheduleSave()
        return existing
      }
    }

    const playlist: Playlist = source
      ? {
          id: randomUUID(),
          name: source.name.trim() || 'Untitled playlist',
          createdAt: Date.now(),
          videos: [],
          kind: 'youtube',
          youtubeId: source.youtubeId,
          author: source.author ?? null,
          countText: source.countText ?? null,
          thumbnail: source.thumbnail ?? null,
          syncedAt: Date.now()
        }
      : {
          id: randomUUID(),
          name: name.trim() || 'Untitled playlist',
          createdAt: Date.now(),
          videos: [],
          kind: 'local'
        }
    this.data.playlists.unshift(playlist)
    this.scheduleSave()
    return playlist
  }

  createPlaylistWithVideos(name: string, videos: PlaylistVideo[]): Playlist {
    const seen = new Set<string>()
    const normalizedVideos: PlaylistVideo[] = []
    for (const video of videos) {
      if (!video?.videoId || seen.has(video.videoId)) continue
      seen.add(video.videoId)
      normalizedVideos.push(enrichVideoFromHistory(video, this.historyMap))
    }
    const playlist: Playlist = {
      id: randomUUID(),
      name: name.trim() || 'Untitled playlist',
      createdAt: Date.now(),
      videos: normalizedVideos,
      kind: 'local'
    }
    this.data.playlists.unshift(playlist)
    this.scheduleSave()
    return playlist
  }

  renamePlaylist(id: string, name: string): void {
    const playlist = this.findPlaylist(id)
    if (!playlist) return
    const nextName = name.trim()
    if (!nextName || nextName === playlist.name) return
    playlist.name = nextName
    this.scheduleSave()
  }

  deletePlaylist(id: string): void {
    const idx = this.data.playlists.findIndex((p) => p.id === id)
    if (idx !== -1) {
      this.data.playlists.splice(idx, 1)
      this.scheduleSave()
    }
  }

  addToPlaylist(id: string, video: PlaylistVideo): Playlist | undefined {
    const playlist = this.findPlaylist(id)
    if (!playlist) return undefined
    const fullVideo = enrichVideoFromHistory(video, this.historyMap)
    const existing = playlist.videos.findIndex((v) => v.videoId === video.videoId)
    if (existing !== -1) playlist.videos.splice(existing, 1)
    playlist.videos.unshift(fullVideo)
    this.scheduleSave()
    return playlist
  }

  removeFromPlaylist(id: string, videoId: string): Playlist | undefined {
    const playlist = this.findPlaylist(id)
    if (!playlist) return undefined
    const idx = playlist.videos.findIndex((v) => v.videoId === videoId)
    if (idx !== -1) {
      playlist.videos.splice(idx, 1)
      this.scheduleSave()
    }
    return playlist
  }

  movePlaylistItem(id: string, from: number, to: number): Playlist | undefined {
    const playlist = this.findPlaylist(id)
    if (!playlist) return undefined
    if (
      from === to ||
      from < 0 ||
      from >= playlist.videos.length ||
      to < 0 ||
      to >= playlist.videos.length
    ) {
      return playlist
    }
    const [item] = playlist.videos.splice(from, 1)
    playlist.videos.splice(to, 0, item)
    this.scheduleSave()
    return playlist
  }

  // ---- Saved Channels -----------------------------------------------------
  getSavedChannels(): SavedChannel[] {
    return this.data.savedChannels
  }

  saveChannel(channel: SavedChannel): SavedChannel {
    const idx = this.data.savedChannels.findIndex((c) => c.channelId === channel.channelId)
    if (idx !== -1) {
      this.data.savedChannels[idx] = { ...this.data.savedChannels[idx], ...channel }
    } else {
      this.data.savedChannels.unshift({ ...channel })
    }
    this.scheduleSave()
    return { ...this.data.savedChannels[idx !== -1 ? idx : 0] }
  }

  updateSavedChannel(channelId: string, patch: Partial<SavedChannel>): SavedChannel | undefined {
    const channel = this.data.savedChannels.find((c) => c.channelId === channelId)
    if (!channel || !patch || typeof patch !== 'object') return undefined
    // Explicit allowlist prevents prototype pollution and channelId mutation.
    if (typeof patch.title === 'string' && patch.title.trim()) channel.title = patch.title.trim()
    if (patch.handle === null || typeof patch.handle === 'string') channel.handle = patch.handle
    if (patch.avatar === null || typeof patch.avatar === 'string') channel.avatar = patch.avatar
    if (patch.folderId === null || typeof patch.folderId === 'string') channel.folderId = patch.folderId
    if (Array.isArray(patch.labels)) {
      channel.labels = patch.labels.filter((l): l is string => typeof l === 'string')
    }
    if (typeof patch.isFavorite === 'boolean') channel.isFavorite = patch.isFavorite
    this.scheduleSave()
    return { ...channel }
  }

  toggleFavoriteChannel(channelId: string): SavedChannel | undefined {
    const channel = this.data.savedChannels.find((c) => c.channelId === channelId)
    if (!channel) return undefined
    channel.isFavorite = !channel.isFavorite
    this.scheduleSave()
    return { ...channel }
  }

  removeSavedChannel(channelId: string): void {
    const idx = this.data.savedChannels.findIndex((c) => c.channelId === channelId)
    if (idx !== -1) {
      this.data.savedChannels.splice(idx, 1)
      this.scheduleSave()
    }
  }

  // ---- Channel Folders ----------------------------------------------------
  getChannelFolders(): ChannelFolder[] {
    return this.data.channelFolders
  }

  createChannelFolder(name: string): ChannelFolder {
    const folder: ChannelFolder = {
      id: randomUUID(),
      name: name.trim() || 'Untitled folder',
      createdAt: Date.now()
    }
    this.data.channelFolders.push(folder)
    this.scheduleSave()
    return { ...folder }
  }

  renameChannelFolder(id: string, name: string): void {
    const folder = this.data.channelFolders.find((f) => f.id === id)
    if (!folder) return
    folder.name = name.trim() || folder.name
    this.scheduleSave()
  }

  deleteChannelFolder(id: string): void {
    const idx = this.data.channelFolders.findIndex((f) => f.id === id)
    if (idx !== -1) {
      this.data.channelFolders.splice(idx, 1)
      for (const ch of this.data.savedChannels) {
        if (ch.folderId === id) ch.folderId = null
      }
      this.scheduleSave()
    }
  }

  // ---- Backup & Restore ---------------------------------------------------
  exportData(): string {
    return serializeBackup(this.data)
  }

  previewImportData(jsonContent: string): DataImportPreview {
    return previewBackup(jsonContent)
  }

  async importData(jsonContent: string, mode: ImportMode = 'merge'): Promise<DataImportResult> {
    const { result, nextData } = applyBackupImport(this.data, jsonContent, mode)
    if (!result.success || !nextData) return result
    this.data = nextData
    this.rebuildHistoryIndex()
    this.dirty = true
    this.isStructuralDirty = true
    await this.flush()
    return result
  }
}
