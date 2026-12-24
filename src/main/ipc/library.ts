import type {
  HistoryEntry,
  ImportMode,
  PlaylistSource,
  PlaylistVideo,
  SavedChannel
} from '../../shared/types'
import type { IpcDeps, VerifiedIpcRegistrar } from './index'

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

export function registerLibraryIpc(handle: VerifiedIpcRegistrar, deps: IpcDeps): void {
  const { store } = deps

  handle('history:get', () => store.getHistory())
  handle('history:add', (_e, entry: HistoryEntry) => {
    if (!entry || typeof entry.videoId !== 'string' || !entry.videoId) return
    store.addHistory(entry)
  })
  handle('history:position', (_e, videoId: string, position: number) => {
    if (typeof videoId !== 'string' || !videoId || typeof position !== 'number') return
    store.updateHistoryPosition(videoId, position)
  })
  handle('history:remove', (_e, videoId: string) => store.removeHistory(asString(videoId)))
  handle('history:clear', () => store.clearHistory())

  handle('searchhistory:get', () => store.getSearchHistory())
  handle('searchhistory:add', (_e, query: string) => store.addSearchHistory(asString(query)))
  handle('searchhistory:remove', (_e, query: string) => store.removeSearchHistory(asString(query)))
  handle('searchhistory:clear', () => store.clearSearchHistory())

  handle('playlists:get', () => store.getPlaylists())
  handle('playlists:create', (_e, name: string, source?: PlaylistSource) =>
    store.createPlaylist(asString(name), source)
  )
  handle('playlists:create-with-videos', (_e, name: string, videos: PlaylistVideo[]) =>
    store.createPlaylistWithVideos(asString(name), Array.isArray(videos) ? videos : [])
  )
  handle('playlists:rename', (_e, id: string, name: string) =>
    store.renamePlaylist(asString(id), asString(name))
  )
  handle('playlists:delete', (_e, id: string) => store.deletePlaylist(asString(id)))
  handle('playlists:add', (_e, id: string, video: PlaylistVideo) =>
    store.addToPlaylist(asString(id), video)
  )
  handle('playlists:remove', (_e, id: string, videoId: string) =>
    store.removeFromPlaylist(asString(id), asString(videoId))
  )
  handle('playlists:move', (_e, id: string, from: number, to: number) =>
    store.movePlaylistItem(asString(id), Number(from), Number(to))
  )

  handle('channels:saved:get', () => store.getSavedChannels())
  handle('channels:saved:save', (_e, channel: SavedChannel) => store.saveChannel(channel))
  handle('channels:saved:update', (_e, channelId: string, patch: Partial<SavedChannel>) =>
    store.updateSavedChannel(asString(channelId), patch)
  )
  handle('channels:saved:toggle-favorite', (_e, channelId: string) =>
    store.toggleFavoriteChannel(asString(channelId))
  )
  handle('channels:saved:remove', (_e, channelId: string) =>
    store.removeSavedChannel(asString(channelId))
  )

  handle('channels:folders:get', () => store.getChannelFolders())
  handle('channels:folders:create', (_e, name: string) => store.createChannelFolder(asString(name)))
  handle('channels:folders:rename', (_e, id: string, name: string) =>
    store.renameChannelFolder(asString(id), asString(name))
  )
  handle('channels:folders:delete', (_e, id: string) => store.deleteChannelFolder(asString(id)))

  handle('data:export', () => store.exportData())
  handle('data:preview-import', (_e, json: string) => store.previewImportData(asString(json)))
  handle('data:import', (_e, json: string, mode?: ImportMode) => {
    const safeMode: ImportMode = mode === 'replace' ? 'replace' : 'merge'
    return store.importData(asString(json), safeMode)
  })
}
