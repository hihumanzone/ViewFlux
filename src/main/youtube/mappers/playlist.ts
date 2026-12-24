import type { ChannelSummary, PlaylistSummary } from '../../../shared/types'
import {
  absUrl,
  classifyChannelTexts,
  hasMusicBadge,
  lockupAuthor,
  lockupBadges,
  lockupRows,
  parseCompactCount,
  pickThumbnail,
  splitReleaseByline,
  text
} from '../parsers'
import type { PlaylistFeed, TextLike, ThumbLike } from '../types'
import {
  PLAYLIST_LOCKUP_TYPES,
  PLAYLIST_TYPE_WORDS,
  RELEASE_PLAYLIST_PREFIX,
  TRACK_COUNT_REGEX,
  isLockup,
  trackCountText
} from './shared'

export function toChannelSummary(node: unknown): ChannelSummary | null {
  const c = node as any
  const id = c?.id ?? c?.author?.id ?? c?.endpoint?.payload?.browseId
  if (!id) return null
  const { handle, subscribers, videoCount } = classifyChannelTexts([
    c.subscriber_count,
    c.subscribers,
    c.video_count,
    c.subtitle,
    c.short_byline,
    c.long_byline
  ])
  const avatar =
    pickThumbnail(c.author?.thumbnails, 240) ||
    pickThumbnail(c.thumbnails, 240) ||
    absUrl(c.author?.best_thumbnail?.url) ||
    absUrl(c.author?.avatar_thumbnail_url) ||
    null
  const name =
    text(c.author?.name) ||
    text(c.title) ||
    text(c.name) ||
    (typeof c.author === 'string' ? c.author : '') ||
    'Channel'
  return {
    id,
    name,
    avatar,
    handle: handle ? String(handle) : null,
    subscribers: subscribers ? String(subscribers) : null,
    videoCount: videoCount ? String(videoCount) : null,
    description: text(c.description) || text(c.description_snippet) || null,
    isMusic: hasMusicBadge(c.author?.badges ?? c.badges)
  }
}

export function toPlaylistSummary(
  node: unknown,
  isRelease = false,
  ctx?: { author?: string | null; authorId?: string | null; authorAvatar?: string | null }
): PlaylistSummary | null {
  if (isLockup(node)) {
    if (!node.content_id) return null
    const isAlbum = isRelease || node.content_type === 'ALBUM'
    if (!PLAYLIST_LOCKUP_TYPES.includes(node.content_type) && !isAlbum) return null
    const thumbs = node.content_image?.primary_thumbnail?.image
    const countText =
      lockupBadges(node).find((b) => TRACK_COUNT_REGEX.test(b)) ??
      lockupRows(node).flat().find((p) => TRACK_COUNT_REGEX.test(p)) ??
      null
    const firstRow = lockupRows(node)[0] ?? []
    const byline =
      firstRow.find((p) => p && !PLAYLIST_TYPE_WORDS.test(p.trim()) && !/^view /i.test(p)) ?? null
    const { artist: author, year } = isAlbum
      ? splitReleaseByline(byline)
      : { artist: byline, year: null }
    const { authorId: lockupId, authorAvatar: lockupAvatar } = lockupAuthor(node)
    return {
      id: node.content_id,
      title: text(node.metadata?.title),
      author: author || ctx?.author || null,
      authorId: lockupId ?? ctx?.authorId ?? null,
      authorAvatar: lockupAvatar ?? ctx?.authorAvatar ?? null,
      count: parseCompactCount(countText),
      countText: trackCountText(countText, isAlbum),
      thumbnail: thumbs ? pickThumbnail(thumbs, 480) : null,
      isAlbum,
      thumbAspect: isAlbum ? 'square' : 'wide',
      year
    }
  }

  const p = node as {
    id?: string
    playlist_id?: string
    title?: TextLike
    author?: {
      name?: string
      id?: string
      channel_id?: string
      thumbnails?: ThumbLike[]
      avatar_thumbnail_url?: string
      endpoint?: { payload?: { browseId?: string } }
    }
    video_count?: TextLike
    thumbnails?: ThumbLike[]
    thumbnail_renderer?: { thumbnail?: ThumbLike[] }
  }
  const pid = p?.id ?? p?.playlist_id
  if (!pid) return null
  const isAlbum = isRelease || pid.startsWith(RELEASE_PLAYLIST_PREFIX)
  const byline = p.author?.name ?? null
  const { artist: author, year } = isAlbum
    ? splitReleaseByline(byline)
    : { artist: byline, year: null }
  const countText = text(p.video_count) || null
  return {
    id: pid,
    title: text(p.title),
    author: author || ctx?.author || null,
    authorId:
      p.author?.channel_id ?? p.author?.id ?? p.author?.endpoint?.payload?.browseId ?? ctx?.authorId ?? null,
    authorAvatar:
      pickThumbnail(p.author?.thumbnails, 240) ||
      absUrl(p.author?.avatar_thumbnail_url) ||
      ctx?.authorAvatar ||
      null,
    count: parseCompactCount(countText),
    countText: trackCountText(countText, isAlbum),
    thumbnail:
      pickThumbnail(p.thumbnail_renderer?.thumbnail, 480) || pickThumbnail(p.thumbnails, 480) || null,
    isAlbum,
    thumbAspect: isAlbum ? 'square' : 'wide',
    year
  }
}

export function feedPlaylists(
  feed: PlaylistFeed | null | undefined,
  isRelease = false,
  ctx?: { author?: string | null; authorId?: string | null; authorAvatar?: string | null }
): PlaylistSummary[] {
  const nodes = feed?.playlists ?? feed?.results ?? []
  return nodes
    .map((n) => toPlaylistSummary(n, isRelease, ctx))
    .filter((p): p is PlaylistSummary => p !== null)
}
