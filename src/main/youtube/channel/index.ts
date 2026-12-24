import type {
  AboutInfo,
  ChannelInfo,
  ChannelSort,
  ChannelVideosPage,
  PlaylistSummary,
  VideoSummary
} from '../../../shared/types'
import { getClient, onClientReset } from '../client'
import { feedPlaylists, feedVideos } from '../mappers'
import { pickThumbnail } from '../parsers'
import { pruneMap, type TokenStore } from '../tokens'
import type { CachedChannel, Continuable, PlaylistFeed, ThumbLike } from '../types'
import { fetchSavedChannelsFeed } from './feed'
import {
  fetchChannelLiveStreams,
  fetchChannelPlaylists,
  fetchChannelReleases,
  fetchChannelVideos
} from './listings'
import { buildChannelResolveUrl, extractChannelInfo, fetchChannelAbout } from './profile'

const CHANNEL_TTL_MS = 10 * 60 * 1000
const CANONICAL_TTL_MS = 60 * 60 * 1000
const AVATAR_LOOKUP_CONCURRENCY = 5

export class ChannelService {
  private readonly tokens: TokenStore
  private readonly channelCache = new Map<string, CachedChannel>()
  private readonly inFlightChannels = new Map<string, Promise<any>>()
  private readonly canonicalIdCache = new Map<string, { id: string; fetchedAt: number }>()
  private readonly inFlightResolutions = new Map<string, Promise<string>>()

  constructor(tokens: TokenStore) {
    this.tokens = tokens
    onClientReset(() => {
      this.channelCache.clear()
      this.canonicalIdCache.clear()
    })
  }

  async resolveCanonicalId(id: string): Promise<string> {
    const trimmed = id.trim()
    if (/^(UC|HC)[a-zA-Z0-9_-]{22}$/.test(trimmed)) return trimmed
    const cached = this.canonicalIdCache.get(trimmed)
    if (cached && Date.now() - cached.fetchedAt < CANONICAL_TTL_MS) return cached.id

    const pending = this.inFlightResolutions.get(trimmed)
    if (pending) return pending

    const promise = (async () => {
      const yt = await getClient()
      const url = buildChannelResolveUrl(trimmed)

      try {
        const endpoint = await yt.resolveURL(url)
        const browseId = (endpoint?.payload as { browseId?: string } | undefined)?.browseId
        if (browseId && typeof browseId === 'string' && /^(UC|HC)[a-zA-Z0-9_-]{22}$/.test(browseId)) {
          this.canonicalIdCache.set(trimmed, { id: browseId, fetchedAt: Date.now() })
          pruneMap(this.canonicalIdCache, 200)
          return browseId
        }
      } catch (err: any) {
        if (
          !trimmed.startsWith('@') &&
          !trimmed.startsWith('c/') &&
          !trimmed.startsWith('user/') &&
          !/^https?:\/\//i.test(trimmed)
        ) {
          try {
            const endpoint = await yt.resolveURL(`https://www.youtube.com/${trimmed}`)
            const browseId = (endpoint?.payload as { browseId?: string } | undefined)?.browseId
            if (browseId && typeof browseId === 'string' && /^(UC|HC)[a-zA-Z0-9_-]{22}$/.test(browseId)) {
              this.canonicalIdCache.set(trimmed, { id: browseId, fetchedAt: Date.now() })
              pruneMap(this.canonicalIdCache, 200)
              return browseId
            }
          } catch {
            /* continue to throw */
          }
        }
        const msg = err?.info?.error?.message || err?.message || 'Not found'
        throw new Error(`Channel not found: ${trimmed} (${msg})`)
      }
      throw new Error(`Channel not found: ${trimmed}`)
    })().finally(() => {
      this.inFlightResolutions.delete(trimmed)
    })

    this.inFlightResolutions.set(trimmed, promise)
    return promise
  }

  async getChannel(id: string): Promise<any> {
    const canonicalId = await this.resolveCanonicalId(id)
    const cached = this.channelCache.get(canonicalId)
    if (cached && Date.now() - cached.fetchedAt < CHANNEL_TTL_MS) {
      this.channelCache.delete(canonicalId)
      this.channelCache.set(canonicalId, cached)
      return cached.channel
    }
    const pending = this.inFlightChannels.get(canonicalId)
    if (pending) return pending

    const promise = (async () => {
      const yt = await getClient()
      const channel = await yt.getChannel(canonicalId)
      this.channelCache.set(canonicalId, { channel, fetchedAt: Date.now() })
      pruneMap(this.channelCache, 40)
      return channel
    })().finally(() => {
      this.inFlightChannels.delete(canonicalId)
    })

    this.inFlightChannels.set(canonicalId, promise)
    return promise
  }

  async getChannelInfo(id: string): Promise<ChannelInfo> {
    const channel = await this.getChannel(id)
    return extractChannelInfo(channel, id)
  }

  async getChannelAvatars(ids: string[]): Promise<Record<string, string | null>> {
    const wanted = [...new Set(ids.filter(Boolean))]
    const out: Record<string, string | null> = {}
    if (wanted.length === 0) return out
    let cursor = 0
    const worker = async (): Promise<void> => {
      while (cursor < wanted.length) {
        const id = wanted[cursor++]
        out[id] = await this.getChannelAvatar(id)
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(AVATAR_LOOKUP_CONCURRENCY, wanted.length) }, worker)
    )
    return out
  }

  private async getChannelAvatar(id: string): Promise<string | null> {
    try {
      const channel = await this.getChannel(id)
      const meta = (channel.metadata ?? {}) as { avatar?: ThumbLike[] }
      if (Array.isArray(meta.avatar)) {
        const picked = pickThumbnail(meta.avatar, 240)
        if (picked) return picked
      }
      const hc = channel.header?.content ?? {}
      const headerAvatar =
        hc.image?.avatar?.image ??
        hc.image?.avatar?.sources ??
        hc.avatar?.image ??
        channel.header?.avatar
      if (Array.isArray(headerAvatar)) {
        const picked = pickThumbnail(headerAvatar, 240)
        if (picked) return picked
      }
    } catch {
      /* channel is gone or private */
    }
    return null
  }

  async getChannelVideos(id: string, sort: ChannelSort): Promise<ChannelVideosPage> {
    return fetchChannelVideos(await this.getChannel(id), id, sort, this.tokens)
  }

  channelVideosMore(token: string): Promise<ChannelVideosPage> {
    return this.tokens.consumeOnce(
      token,
      async (entry) => {
        const next = (await entry.feed.getContinuation()) as Continuable
        const ctx = entry.ctx as
          | { author?: string; authorId?: string | null; authorAvatar?: string | null }
          | undefined
        return {
          items: feedVideos(next, ctx),
          continuation: next.has_continuation
            ? this.tokens.set({ kind: 'channel:videos', feed: next, ctx })
            : null
        }
      },
      () => ({ items: [], continuation: null }),
      'channel:videos'
    )
  }

  async getChannelLiveStreams(id: string): Promise<ChannelVideosPage> {
    return fetchChannelLiveStreams(await this.getChannel(id), id, this.tokens)
  }

  channelLiveStreamsMore(token: string): Promise<ChannelVideosPage> {
    return this.tokens.consumeOnce(
      token,
      async (entry) => {
        const next = (await entry.feed.getContinuation()) as Continuable
        const ctx = entry.ctx as
          | { author?: string; authorId?: string | null; authorAvatar?: string | null }
          | undefined
        const items = feedVideos(next, ctx).map((v) => ({
          ...v,
          isStreamed: !v.isLive ? true : v.isStreamed
        }))
        return {
          items,
          continuation: next.has_continuation
            ? this.tokens.set({ kind: 'channel:live', feed: next, ctx })
            : null
        }
      },
      () => ({ items: [], continuation: null }),
      'channel:live'
    )
  }

  getSavedChannelsFeed(
    channelIds: string[],
    maxAgeDays?: number,
    onProgress?: (done: number, total: number) => void
  ): Promise<VideoSummary[]> {
    return fetchSavedChannelsFeed(channelIds, maxAgeDays, onProgress, {
      resolveCanonicalId: (id) => this.resolveCanonicalId(id),
      getChannelVideos: (id, sort) => this.getChannelVideos(id, sort)
    })
  }

  async getChannelPlaylists(
    id: string
  ): Promise<{ items: PlaylistSummary[]; continuation: string | null }> {
    return fetchChannelPlaylists(await this.getChannel(id), id, this.tokens)
  }

  channelPlaylistsMore(
    token: string
  ): Promise<{ items: PlaylistSummary[]; continuation: string | null }> {
    return this.tokens.consumeOnce(
      token,
      async (entry) => {
        const next = (await entry.feed.getContinuation()) as PlaylistFeed
        const ctx = entry.ctx as
          | { author?: string | null; authorId?: string | null; authorAvatar?: string | null }
          | undefined
        return {
          items: feedPlaylists(next, false, ctx),
          continuation: next.has_continuation
            ? this.tokens.set({ kind: 'channel:playlists', feed: next, ctx })
            : null
        }
      },
      () => ({ items: [], continuation: null }),
      'channel:playlists'
    )
  }

  async getChannelReleases(
    id: string
  ): Promise<{ items: PlaylistSummary[]; continuation: string | null }> {
    return fetchChannelReleases(await this.getChannel(id), id, this.tokens)
  }

  channelReleasesMore(
    token: string
  ): Promise<{ items: PlaylistSummary[]; continuation: string | null }> {
    return this.tokens.consumeOnce(
      token,
      async (entry) => {
        const next = (await entry.feed.getContinuation()) as PlaylistFeed
        const ctx = entry.ctx as
          | { author?: string | null; authorId?: string | null; authorAvatar?: string | null }
          | undefined
        return {
          items: feedPlaylists(next, true, ctx),
          continuation: next.has_continuation
            ? this.tokens.set({ kind: 'channel:releases', feed: next, ctx })
            : null
        }
      },
      () => ({ items: [], continuation: null }),
      'channel:releases'
    )
  }

  async getChannelAbout(id: string): Promise<AboutInfo> {
    return fetchChannelAbout(await this.getChannel(id))
  }
}
