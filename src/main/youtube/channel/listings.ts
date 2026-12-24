import type { ChannelSort, ChannelVideosPage, PlaylistSummary } from '../../../shared/types'
import { getClient } from '../client'
import { PLAYLIST_LOCKUP_TYPES, PLAYLIST_NODE_TYPES, feedPlaylists, feedVideos } from '../mappers'
import { text } from '../parsers'
import type { TokenStore } from '../tokens'
import type { Continuable, NodeMemo, PlaylistFeed } from '../types'
import { extractChannelContext } from './profile'

const CONTINUATION_NODE_TYPES = ['ContinuationItem', 'ContinuationItemView', 'ContinuationCommand']
const ALBUMS_SHELF_TITLE = /album/i

function browseMemos(response: unknown): NodeMemo[] {
  if (!response || typeof response !== 'object') return []
  return Object.values(response).filter((v): v is NodeMemo => v instanceof Map)
}

function memoPlaylists(memos: NodeMemo[]): unknown[] {
  const out: unknown[] = []
  for (const memo of memos) {
    for (const type of PLAYLIST_NODE_TYPES) out.push(...(memo.get(type) ?? []))
    out.push(
      ...(memo.get('LockupView') ?? []).filter((lockup) =>
        PLAYLIST_LOCKUP_TYPES.includes((lockup as { content_type?: string })?.content_type ?? '')
      )
    )
  }
  return out
}

function memoContinuation(memos: NodeMemo[]): string | null {
  for (const memo of memos) {
    for (const type of CONTINUATION_NODE_TYPES) {
      for (const item of memo.get(type) ?? []) {
        const token =
          (item as { endpoint?: { payload?: { token?: string } } }).endpoint?.payload?.token ??
          (item as { token?: string }).token
        if (typeof token === 'string' && token) return token
      }
    }
  }
  return null
}

async function continuationFeed(continuation: string): Promise<PlaylistFeed> {
  const yt = await getClient()
  const response = await yt.actions.execute('/browse', { continuation, parse: true })
  const memos = browseMemos(response)
  const nextToken = memoContinuation(memos)
  return {
    get playlists() {
      return memoPlaylists(memos)
    },
    has_continuation: Boolean(nextToken),
    getContinuation: () =>
      nextToken ? continuationFeed(nextToken) : Promise.resolve({ playlists: [] })
  }
}

async function albumsShelfToken(channel: unknown): Promise<string | null> {
  type Run = { endpoint?: { name?: string; payload?: unknown } }
  type Shelf = {
    type?: string
    title?: { toString?: () => string; text?: string; runs?: Run[] }
    endpoint?: { payload?: any }
  }
  type Panel = {
    engagementPanel?: {
      engagementPanelSectionListRenderer?: {
        content?: {
          sectionListRenderer?: {
            contents?: { itemSectionRenderer?: { contents?: { continuationItemRenderer?: unknown }[] } }[]
          }
        }
      }
    }
  }

  const extractToken = (payload: Panel | undefined): string | null => {
    const sectionList =
      payload?.engagementPanel?.engagementPanelSectionListRenderer?.content?.sectionListRenderer
    return (
      sectionList?.contents?.[0]?.itemSectionRenderer?.contents?.[0]?.continuationItemRenderer as
        | { continuationEndpoint?: { continuationCommand?: { token?: string } } }
        | undefined
    )?.continuationEndpoint?.continuationCommand?.token ?? null
  }

  const shelves: Shelf[] = (channel as { shelves?: Shelf[] })?.shelves ?? []
  for (const shelf of shelves) {
    const title = shelf.title?.text ?? shelf.title?.toString?.() ?? ''
    if (!ALBUMS_SHELF_TITLE.test(title)) continue
    for (const run of shelf.title?.runs ?? []) {
      if (run.endpoint?.name !== 'showEngagementPanelEndpoint') continue
      const token = extractToken(run.endpoint.payload as Panel | undefined)
      if (token) return token
    }
    if (shelf.endpoint?.payload) {
      const token = extractToken(shelf.endpoint.payload as Panel | undefined)
      if (token) return token
    }
  }

  try {
    const ch = channel as { getHome?: () => Promise<any> }
    if (typeof ch?.getHome === 'function') {
      const home = await ch.getHome()
      const sections = home?.current_tab?.content?.contents ?? []
      for (const section of sections) {
        const innerShelves = (section?.contents ?? []) as Shelf[]
        for (const s of innerShelves) {
          const title = s.title?.text ?? s.title?.toString?.() ?? ''
          if (s.type === 'Shelf' && ALBUMS_SHELF_TITLE.test(title) && s.endpoint?.payload) {
            const token = extractToken(s.endpoint.payload as Panel | undefined)
            if (token) return token
          }
        }
      }
    }
  } catch {
    /* topic channel has no home tab or no albums shelf */
  }
  return null
}

export async function fetchChannelVideos(
  channel: any,
  id: string,
  sort: ChannelSort,
  tokens: TokenStore
): Promise<ChannelVideosPage> {
  const ctx = extractChannelContext(channel, id)
  let feed: Continuable
  try {
    feed = (await channel.getVideos()) as Continuable
  } catch (err) {
    console.warn(`[youtube] channel ${id} does not have a videos tab:`, err)
    return { items: [], continuation: null }
  }

  if (sort === 'popular' || sort === 'oldest') {
    const label = sort === 'popular' ? 'Popular' : 'Oldest'
    try {
      feed = (await (feed as any).applyFilter(label)) as Continuable
    } catch (err) {
      console.warn(`[youtube] failed to apply server-side ${label} filter`, err)
    }
  }

  return {
    items: feedVideos(feed, ctx),
    continuation: feed.has_continuation ? tokens.set({ kind: 'channel:videos', feed, ctx }) : null
  }
}

export async function fetchChannelLiveStreams(
  channel: any,
  id: string,
  tokens: TokenStore
): Promise<ChannelVideosPage> {
  const ctx = extractChannelContext(channel, id)
  let feed: Continuable
  try {
    feed = (await channel.getLiveStreams()) as Continuable
  } catch (err) {
    console.warn(`[youtube] channel ${id} does not have a live streams tab:`, err)
    return { items: [], continuation: null }
  }
  const items = feedVideos(feed, ctx).map((v) => ({
    ...v,
    isStreamed: !v.isLive ? true : v.isStreamed
  }))
  return {
    items,
    continuation: feed.has_continuation ? tokens.set({ kind: 'channel:live', feed, ctx }) : null
  }
}

export async function fetchChannelPlaylists(
  channel: any,
  id: string,
  tokens: TokenStore
): Promise<{ items: PlaylistSummary[]; continuation: string | null }> {
  const ctx = extractChannelContext(channel, id)
  let feed: PlaylistFeed
  try {
    feed = (await channel.getPlaylists()) as PlaylistFeed
  } catch (err) {
    console.warn(`[youtube] channel ${id} does not have a playlists tab:`, err)
    return { items: [], continuation: null }
  }
  return {
    items: feedPlaylists(feed, false, ctx),
    continuation: feed.has_continuation ? tokens.set({ kind: 'channel:playlists', feed, ctx }) : null
  }
}

export async function fetchChannelReleases(
  channel: any,
  id: string,
  tokens: TokenStore
): Promise<{ items: PlaylistSummary[]; continuation: string | null }> {
  const rawTitle = text(channel.metadata?.music_artist_name || channel.metadata?.title)
  const cleanAuthor = rawTitle ? rawTitle.replace(/\s*-\s*Topic$/i, '').trim() : null
  const ctx = extractChannelContext(channel, id, cleanAuthor)
  let feed: PlaylistFeed | null = null
  try {
    feed = (await channel.getReleases()) as PlaylistFeed
  } catch {
    try {
      const token = await albumsShelfToken(channel)
      if (token) feed = await continuationFeed(token)
    } catch {
      /* no discography */
    }
  }
  if (!feed) return { items: [], continuation: null }
  return {
    items: feedPlaylists(feed, true, ctx),
    continuation: feed.has_continuation ? tokens.set({ kind: 'channel:releases', feed, ctx }) : null
  }
}
