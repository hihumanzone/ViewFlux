import { fetchDislikes, fetchSponsorSegments } from '../services'
import type { ChannelSort, SearchFilter } from '../../shared/types'
import type { IpcDeps, VerifiedIpcRegistrar } from './index'

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

export function registerYoutubeIpc(handle: VerifiedIpcRegistrar, deps: IpcDeps): void {
  const { youtube } = deps

  handle('search', (_e, query: string, filter: SearchFilter) =>
    youtube.search(asString(query), filter)
  )
  handle('search:more', (_e, token: string) => youtube.searchMore(asString(token)))
  handle('suggestions', (_e, query: string) => youtube.suggestions(asString(query)))
  handle('video:get', (_e, videoId: string) => youtube.getVideo(asString(videoId)))
  handle('manifest:refresh', async (_e, videoId: string) => {
    const xml = await youtube.getManifest(asString(videoId), true)
    return xml != null
  })
  handle('video:progressive', (_e, videoId: string) => youtube.getProgressiveUrl(asString(videoId)))
  handle('sponsor:segments', (_e, videoId: string, categories: string[]) =>
    fetchSponsorSegments(asString(videoId), Array.isArray(categories) ? categories : [])
  )
  handle('ryd:dislikes', (_e, videoId: string) => fetchDislikes(asString(videoId)))

  handle('channel:get', (_e, id: string) => youtube.getChannelInfo(asString(id)))
  handle('channel:videos', (_e, id: string, sort: ChannelSort) =>
    youtube.getChannelVideos(asString(id), sort)
  )
  handle('channel:videos-more', (_e, token: string) => youtube.channelVideosMore(asString(token)))
  handle('channel:live', (_e, id: string) => youtube.getChannelLiveStreams(asString(id)))
  handle('channel:live-more', (_e, token: string) =>
    youtube.channelLiveStreamsMore(asString(token))
  )
  handle('channel:playlists', (_e, id: string) => youtube.getChannelPlaylists(asString(id)))
  handle('channel:playlists-more', (_e, token: string) =>
    youtube.channelPlaylistsMore(asString(token))
  )
  handle('channel:releases', (_e, id: string) => youtube.getChannelReleases(asString(id)))
  handle('channel:releases-more', (_e, token: string) =>
    youtube.channelReleasesMore(asString(token))
  )
  handle('channel:about', (_e, id: string) => youtube.getChannelAbout(asString(id)))
  handle('channel:avatar', (_e, ids: string[]) =>
    youtube.getChannelAvatars(Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : [])
  )
  handle('playlist:get', (_e, id: string) => youtube.getRemotePlaylist(asString(id)))
  handle('playlist:more', (_e, token: string) => youtube.remotePlaylistMore(asString(token)))

  handle(
    'channels:feed',
    (e, channelIds: string[], maxAgeDays?: number, requestId?: string) => {
      const safeIds = Array.isArray(channelIds)
        ? channelIds.filter((x): x is string => typeof x === 'string' && x.length > 0)
        : []
      const safeReqId = typeof requestId === 'string' ? requestId : ''
      const send = (done: number, total: number): void => {
        if (!safeReqId || e.sender.isDestroyed()) return
        e.sender.send('channels:feed-progress', { requestId: safeReqId, done, total })
      }
      return youtube.getSavedChannelsFeed(safeIds, maxAgeDays, send)
    }
  )
}
