import type { PlaylistSummary, SearchFilter, SearchItem, SearchPage, VideoSummary } from '../../shared/types'
import { getClient } from './client'
import {
  PLAYLIST_LOCKUP_TYPES,
  PLAYLIST_NODE_TYPES,
  dedupe,
  isLockup,
  isRadioItem,
  toChannelSummary,
  toLockupVideo,
  toMusicAlbumSummary,
  toMusicSearchItem,
  toPlaylistSummary
} from './mappers'
import type { TokenStore } from './tokens'
import type { Continuable, ContinuationEntry } from './types'

export class SearchService {
  private readonly tokens: TokenStore

  constructor(tokens: TokenStore) {
    this.tokens = tokens
  }

  async search(query: string, filter: SearchFilter = 'all'): Promise<SearchPage> {
    const yt = await getClient()
    const q = query.trim()
    if (!q) return { items: [], continuation: null }

    if (filter === 'music') {
      const feed = (await yt.music.search(q)) as unknown as Continuable
      const items: SearchItem[] = []
      for (const node of this.allMusicItems(feed)) {
        const item = toMusicSearchItem(node)
        if (item) items.push(item)
      }
      return {
        items: dedupe(items),
        continuation: feed.has_continuation
          ? this.tokens.set({ kind: 'search:music', feed })
          : null
      }
    }

    if (filter === 'albums') {
      const feed = (await yt.music.search(q, { type: 'album' })) as unknown as Continuable
      const items = dedupe(
        this.musicItems(feed)
          .map((n) => toMusicAlbumSummary(n))
          .filter((i): i is PlaylistSummary => i !== null)
          .map((p): SearchItem => ({ type: 'playlist', ...p }))
      )
      return {
        items,
        continuation: feed.has_continuation
          ? this.tokens.set({ kind: 'search:albums', feed })
          : null
      }
    }

    const results =
      filter === 'videos'
        ? await yt.search(q, { type: 'video' })
        : filter === 'channels'
          ? await yt.search(q, { type: 'channel' })
          : filter === 'playlists'
            ? await yt.search(q, { type: 'playlist' })
            : await yt.search(q)

    const kind: ContinuationEntry['kind'] =
      filter === 'videos'
        ? 'search:videos'
        : filter === 'channels'
          ? 'search:channels'
          : filter === 'playlists'
            ? 'search:playlists'
            : 'search:all'

    return {
      items: this.searchItems(results.results, kind),
      continuation: results.has_continuation
        ? this.tokens.set({ kind, feed: results as unknown as Continuable })
        : null
    }
  }

  private searchItems(nodes: unknown[], kind: ContinuationEntry['kind']): SearchItem[] {
    const items: SearchItem[] = []
    if (kind === 'search:music') {
      for (const node of nodes) {
        const item = toMusicSearchItem(node)
        if (item) items.push(item)
      }
      return dedupe(items)
    }
    if (kind === 'search:albums') {
      for (const node of nodes) {
        const a = toMusicAlbumSummary(node)
        if (a) items.push({ type: 'playlist', ...a })
      }
      return dedupe(items)
    }
    for (const node of nodes) {
      const type = (node as { type?: string })?.type
      if (kind === 'search:videos') {
        const v = toLockupVideo(node)
        if (v) items.push({ type: 'video', ...v })
      } else if (kind === 'search:channels') {
        const c = toChannelSummary(node)
        if (c) items.push({ type: 'channel', ...c })
      } else if (kind === 'search:playlists') {
        const p = toPlaylistSummary(node)
        if (p && !isRadioItem(p.id, p.title, p.author)) items.push({ type: 'playlist', ...p })
      } else {
        if (type === 'Video' || type === 'GridVideo' || type === 'Movie') {
          const v = toLockupVideo(node)
          if (v) items.push({ type: 'video', ...v })
        } else if (type === 'Channel' || type === 'GridChannel') {
          const c = toChannelSummary(node)
          if (c) items.push({ type: 'channel', ...c })
        } else if (type && PLAYLIST_NODE_TYPES.includes(type)) {
          const p = toPlaylistSummary(node)
          if (p && !isRadioItem(p.id, p.title, p.author)) items.push({ type: 'playlist', ...p })
        } else if (isLockup(node)) {
          const mapped = PLAYLIST_LOCKUP_TYPES.includes(node.content_type)
            ? toPlaylistSummary(node)
            : toLockupVideo(node)
          if (mapped) {
            if ('videoId' in mapped) {
              items.push({ type: 'video', ...(mapped as VideoSummary) })
            } else if (!isRadioItem(mapped.id, mapped.title, mapped.author)) {
              items.push({ type: 'playlist', ...mapped })
            }
          }
        }
      }
    }
    return dedupe(items)
  }

  private allMusicItems(feed: unknown): unknown[] {
    const contents = (feed as { contents?: unknown[] })?.contents
    if (!Array.isArray(contents)) return []
    const out: unknown[] = []
    for (const section of contents) {
      if (!section || typeof section !== 'object') continue
      const s = section as { type?: string; contents?: unknown[] }
      if (s.type === 'MusicCardShelf') {
        out.push(s)
      } else if (Array.isArray(s.contents)) {
        out.push(...s.contents)
      }
    }
    return out
  }

  private musicItems(feed: unknown): unknown[] {
    const contents = (feed as { contents?: unknown })?.contents
    if (Array.isArray(contents)) {
      const out: unknown[] = []
      for (const node of contents) {
        const inner = (node as { contents?: unknown[] })?.contents
        if (Array.isArray(inner)) out.push(...inner)
      }
      return out
    }
    const inner = (contents as { contents?: unknown[] })?.contents
    return Array.isArray(inner) ? inner : []
  }

  searchMore(token: string): Promise<SearchPage> {
    return this.tokens.consumeOnce(
      token,
      async (entry) => {
        const next = (await entry.feed.getContinuation()) as Continuable
        return {
          items: this.searchItems(
            entry.kind === 'search:music'
              ? this.allMusicItems(next)
              : entry.kind === 'search:albums'
                ? this.musicItems(next)
                : (next as { results?: unknown[] }).results ?? [],
            entry.kind
          ),
          continuation: next.has_continuation
            ? this.tokens.set({ kind: entry.kind, feed: next })
            : null
        }
      },
      () => ({ items: [], continuation: null })
    )
  }

  async suggestions(query: string): Promise<string[]> {
    const q = query.trim()
    if (!q) return []
    try {
      const yt = await getClient()
      const res = await yt.getSearchSuggestions(q)
      return Array.isArray(res) ? res.filter((s): s is string => typeof s === 'string') : []
    } catch {
      return []
    }
  }
}
