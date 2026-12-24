import type {
  AppData,
  ChannelFolder,
  HistoryEntry,
  Playlist,
  PlaylistVideo,
  SavedChannel,
  SearchHistoryEntry,
  WindowBounds
} from '../../shared/types'
import {
  DEFAULT_MAX_SEARCH_HISTORY,
  DEFAULT_MAX_WATCH_HISTORY,
  withSettingDefaults
} from './defaults'

function sanitizeWindowBounds(raw: unknown): WindowBounds | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const b = raw as Partial<WindowBounds>
  if (
    typeof b.width !== 'number' ||
    !Number.isFinite(b.width) ||
    b.width < 320 ||
    typeof b.height !== 'number' ||
    !Number.isFinite(b.height) ||
    b.height < 240
  ) {
    return undefined
  }
  return {
    width: Math.round(b.width),
    height: Math.round(b.height),
    ...(typeof b.x === 'number' && Number.isFinite(b.x) ? { x: Math.round(b.x) } : {}),
    ...(typeof b.y === 'number' && Number.isFinite(b.y) ? { y: Math.round(b.y) } : {})
  }
}

export function normalizeHistory(raw: unknown): HistoryEntry[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: HistoryEntry[] = []
  for (const h of raw) {
    if (!h || typeof h !== 'object' || typeof (h as HistoryEntry).videoId !== 'string') continue
    const entry = h as HistoryEntry
    if (!entry.videoId || seen.has(entry.videoId)) continue
    seen.add(entry.videoId)
    out.push({
      ...entry,
      position:
        typeof entry.position === 'number' && Number.isFinite(entry.position) && entry.position >= 0
          ? entry.position
          : 0,
      duration:
        typeof entry.duration === 'number' && Number.isFinite(entry.duration) && entry.duration >= 0
          ? entry.duration
          : 0
    })
  }
  return out
}

export function normalizePlaylists(raw: unknown): Playlist[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: Playlist[] = []
  for (const p of raw) {
    if (!p || typeof p !== 'object') continue
    const pl = p as Playlist
    if (typeof pl.id !== 'string' || !pl.id || !Array.isArray(pl.videos) || seen.has(pl.id)) {
      continue
    }
    seen.add(pl.id)
    const videoSeen = new Set<string>()
    const videos: PlaylistVideo[] = []
    for (const v of pl.videos) {
      if (!v || typeof v !== 'object' || typeof v.videoId !== 'string' || !v.videoId) continue
      if (videoSeen.has(v.videoId)) continue
      videoSeen.add(v.videoId)
      videos.push(v)
    }
    out.push({
      ...pl,
      name: typeof pl.name === 'string' && pl.name.trim() ? pl.name : 'Untitled playlist',
      videos
    })
  }
  return out
}

export function normalizeSearchHistory(raw: unknown): SearchHistoryEntry[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: SearchHistoryEntry[] = []
  for (const s of raw) {
    if (!s || typeof s !== 'object' || typeof (s as SearchHistoryEntry).query !== 'string') continue
    const q = (s as SearchHistoryEntry).query.trim()
    if (!q || seen.has(q)) continue
    seen.add(q)
    out.push({ ...(s as SearchHistoryEntry), query: q })
  }
  return out
}

export function normalizeChannelFolders(raw: unknown): ChannelFolder[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: ChannelFolder[] = []
  for (const f of raw) {
    if (!f || typeof f !== 'object') continue
    const folder = f as ChannelFolder
    if (typeof folder.id !== 'string' || !folder.id || typeof folder.name !== 'string') continue
    if (seen.has(folder.id)) continue
    seen.add(folder.id)
    out.push(folder)
  }
  return out
}

export function normalizeSavedChannels(raw: unknown): SavedChannel[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: SavedChannel[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const rawId = typeof rec.channelId === 'string' ? rec.channelId : typeof rec.id === 'string' ? rec.id : ''
    if (!rawId || seen.has(rawId)) continue
    seen.add(rawId)
    const rawTitle = typeof rec.title === 'string' ? rec.title : typeof rec.name === 'string' ? rec.name : ''
    out.push({
      channelId: rawId,
      title: rawTitle.trim() ? rawTitle : 'Untitled Channel',
      handle: typeof rec.handle === 'string' ? rec.handle : null,
      avatar: typeof rec.avatar === 'string' ? rec.avatar : null,
      savedAt: typeof rec.savedAt === 'number' && Number.isFinite(rec.savedAt) ? rec.savedAt : Date.now(),
      folderId: typeof rec.folderId === 'string' ? rec.folderId : null,
      labels: Array.isArray(rec.labels)
        ? rec.labels.filter((l): l is string => typeof l === 'string')
        : [],
      isFavorite: Boolean(rec.isFavorite)
    })
  }
  return out
}

export function adoptData(parsed: Partial<AppData>): AppData {
  const data: AppData = {
    history: normalizeHistory(parsed.history),
    playlists: normalizePlaylists(parsed.playlists),
    searchHistory: normalizeSearchHistory(parsed.searchHistory),
    settings: withSettingDefaults(parsed.settings),
    savedChannels: normalizeSavedChannels(parsed.savedChannels),
    channelFolders: normalizeChannelFolders(parsed.channelFolders),
    windowMaximized: Boolean(parsed.windowMaximized),
    windowBounds: sanitizeWindowBounds(parsed.windowBounds)
  }
  trimDataToLimits(data)
  return data
}

export function mergeAppData(existing: AppData, incoming: AppData): AppData {
  const historyMap = new Map<string, HistoryEntry>()
  for (const h of existing.history) historyMap.set(h.videoId, h)
  for (const h of incoming.history) {
    const prev = historyMap.get(h.videoId)
    if (!prev || h.watchedAt >= prev.watchedAt) {
      historyMap.set(h.videoId, prev ? { ...prev, ...h } : h)
    }
  }
  const mergedHistory = [...historyMap.values()].sort((a, b) => b.watchedAt - a.watchedAt)

  const playlistMap = new Map<string, Playlist>()
  for (const p of existing.playlists) playlistMap.set(p.id, p)
  for (const p of incoming.playlists) {
    const prev = playlistMap.get(p.id)
    if (!prev) {
      // Avoid duplicating identical bookmarked YouTube playlists with different local UUIDs.
      if (
        p.kind === 'youtube' &&
        p.youtubeId &&
        [...playlistMap.values()].some((x) => x.kind === 'youtube' && x.youtubeId === p.youtubeId)
      ) {
        continue
      }
      playlistMap.set(p.id, p)
    } else {
      const seenV = new Set(prev.videos.map((v) => v.videoId))
      const extraVideos = p.videos.filter((v) => !seenV.has(v.videoId))
      playlistMap.set(p.id, { ...prev, videos: [...prev.videos, ...extraVideos] })
    }
  }

  const folderMap = new Map<string, ChannelFolder>()
  for (const f of existing.channelFolders) folderMap.set(f.id, f)
  for (const f of incoming.channelFolders) {
    if (!folderMap.has(f.id)) folderMap.set(f.id, f)
  }

  const channelMap = new Map<string, SavedChannel>()
  for (const c of existing.savedChannels) channelMap.set(c.channelId, c)
  for (const c of incoming.savedChannels) {
    if (!channelMap.has(c.channelId)) channelMap.set(c.channelId, c)
  }

  const searchMap = new Map<string, SearchHistoryEntry>()
  for (const s of existing.searchHistory) searchMap.set(s.query, s)
  for (const s of incoming.searchHistory) {
    const prev = searchMap.get(s.query)
    if (!prev || s.searchedAt >= prev.searchedAt) searchMap.set(s.query, s)
  }

  const merged: AppData = {
    history: mergedHistory,
    playlists: [...playlistMap.values()],
    searchHistory: [...searchMap.values()].sort((a, b) => b.searchedAt - a.searchedAt),
    settings: existing.settings,
    savedChannels: [...channelMap.values()],
    channelFolders: [...folderMap.values()],
    windowMaximized: existing.windowMaximized,
    windowBounds: existing.windowBounds
  }
  trimDataToLimits(merged)
  return merged
}

export function trimDataToLimits(data: AppData): void {
  const rawMaxWatch = data.settings?.maxWatchHistory
  const maxWatch =
    typeof rawMaxWatch === 'number' && Number.isFinite(rawMaxWatch) && rawMaxWatch >= 0
      ? Math.trunc(rawMaxWatch)
      : DEFAULT_MAX_WATCH_HISTORY
  if (data.history.length > maxWatch) {
    data.history.length = maxWatch
  }

  const rawMaxSearch = data.settings?.maxSearchHistory
  const maxSearch =
    typeof rawMaxSearch === 'number' && Number.isFinite(rawMaxSearch) && rawMaxSearch >= 0
      ? Math.trunc(rawMaxSearch)
      : DEFAULT_MAX_SEARCH_HISTORY
  if (data.searchHistory.length > maxSearch) {
    data.searchHistory.length = maxSearch
  }
}

export function enrichVideoFromHistory(
  video: PlaylistVideo,
  historyMap: Map<string, HistoryEntry>
): PlaylistVideo {
  const full = { ...video }
  if (full.viewCount == null || !full.published || full.isStreamed === undefined) {
    const h = historyMap.get(video.videoId)
    if (h) {
      full.viewCount = full.viewCount ?? h.viewCount ?? null
      full.published = full.published ?? h.published ?? null
      full.publishTimestamp = full.publishTimestamp ?? h.publishTimestamp ?? null
      full.isPremiere = full.isPremiere ?? h.isPremiere ?? false
      full.isStreamed = full.isStreamed ?? h.isStreamed ?? false
      full.isLive = full.isLive ?? h.isLive ?? false
      full.authorAvatar = full.authorAvatar ?? h.authorAvatar ?? null
      full.authorId = full.authorId ?? h.authorId ?? null
    }
  }
  return full
}
