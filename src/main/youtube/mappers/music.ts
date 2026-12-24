import type { ArtistRef, PlaylistSummary, SearchItem, VideoSummary } from '../../../shared/types'
import { parseCompactCount, parseDurationText, pickThumbnail, text } from '../parsers'
import { detectThumbAspect, isRadioItem } from './shared'

const PLAYLIST_ID_PREFIX_RE = /^(?:PL|OLAK5uy_|UU|LL|FL|RD|MPREb_|VL)/

export function parseMusicSecondaryRuns(runs: any[] | undefined): {
  author: string | null
  authorId: string | null
  countText: string | null
  year: string | null
  artists: ArtistRef[]
} {
  const result: {
    author: string | null
    authorId: string | null
    countText: string | null
    year: string | null
    artists: ArtistRef[]
  } = { author: null, authorId: null, countText: null, year: null, artists: [] }

  if (!Array.isArray(runs) || runs.length === 0) return result

  const segments: any[][] = []
  let currentSegment: any[] = []
  for (const run of runs) {
    const t = text(run?.text ?? run)
    if (t.trim() === '•') {
      if (currentSegment.length > 0) segments.push(currentSegment)
      currentSegment = []
    } else {
      currentSegment.push(run)
    }
  }
  if (currentSegment.length > 0) segments.push(currentSegment)

  for (const seg of segments) {
    const segText = seg.map((r) => text(r?.text ?? r)).join('').trim()
    if (!segText) continue

    if (/\b\d+\s*(?:songs?|tracks?|videos?|episodes?)\b/i.test(segText)) {
      result.countText = segText
    } else if (/^[12]\d{3}$/.test(segText)) {
      result.year = segText
    } else if (
      !/^(playlist|album|single|ep|podcast|episode|song|video|radio)$/i.test(segText) &&
      !result.author
    ) {
      result.author = segText
      for (const r of seg) {
        const name = text(r?.text ?? r).replace(/^[\s,&•]+|[\s,&•]+$/g, '').trim()
        const id =
          r?.endpoint?.payload?.browseId ??
          r?.endpoint?.browseEndpoint?.browseId ??
          r?.navigationEndpoint?.browseEndpoint?.browseId ??
          r?.navigationEndpoint?.payload?.browseId ??
          r?.browseId ??
          null
        if (name && !/^[&,]$/.test(name) && name.toLowerCase() !== 'and more' && name.toLowerCase() !== 'more') {
          result.artists.push({ name, id })
          if (id && !result.authorId) result.authorId = id
        }
      }
    }
  }

  return result
}

export function toMusicSummary(node: unknown): VideoSummary | null {
  const m = node as any
  if (!m?.id) return null

  const artists: ArtistRef[] = []
  const rawArtists = Array.isArray(m.artists) ? m.artists : Array.isArray(m.authors) ? m.authors : []
  for (const a of rawArtists) {
    const name = text(a.name) || text(a)
    const aId = a.channel_id ?? a.id ?? a.endpoint?.payload?.browseId ?? null
    if (name) artists.push({ name, id: aId })
  }

  const artistList = artists.map((a) => a.name).filter(Boolean)
  const authorName =
    artistList.length > 0
      ? artistList.join(', ')
      : text(m.authors?.[0]?.name) || text(m.author?.name) || text(m.author) || ''

  const rawPrimary = m.artists?.[0] ?? m.authors?.[0] ?? m.author
  const authorId =
    artists[0]?.id ??
    rawPrimary?.id ??
    rawPrimary?.channel_id ??
    rawPrimary?.endpoint?.payload?.browseId ??
    null

  const authorThumbs = rawPrimary?.thumbnail?.thumbnails ?? m.author?.thumbnails ?? undefined
  const rawThumbs =
    m.thumbnails ??
    (Array.isArray((m.thumbnail as any)?.contents)
      ? (m.thumbnail as any).contents
      : Array.isArray(m.thumbnail)
        ? m.thumbnail
        : undefined)

  const title = text(m.title) || ''
  if (isRadioItem(m.id, title, authorName, m.item_type)) return null

  const isSquareSong =
    m.item_type === 'song' ||
    !m.duration ||
    Boolean(rawThumbs?.[0]?.width && rawThumbs?.[0]?.height && Math.abs(rawThumbs[0].width - rawThumbs[0].height) <= 4)

  return {
    videoId: m.id,
    title,
    author: authorName,
    authorId,
    authorAvatar: pickThumbnail(authorThumbs, 240) || null,
    duration: m.duration?.seconds ?? parseDurationText(m.duration?.text),
    thumbnail: pickThumbnail(rawThumbs, 480) || '',
    viewCount: parseCompactCount(m.views),
    published: null,
    isLive: false,
    album: m.album?.name ? text(m.album.name) : text(m.album) || null,
    albumId: m.album?.id ?? m.album?.endpoint?.payload?.browseId ?? null,
    isMusicTrack: true,
    artists: artists.length > 0 ? artists : undefined,
    thumbAspect: detectThumbAspect(rawThumbs, isSquareSong)
  }
}

export function toMusicAlbumSummary(node: unknown): PlaylistSummary | null {
  const m = node as any
  const id = (m?.id ?? m?.endpoint?.payload?.browseId ?? '').replace(/^VL/, '')
  if (!id) return null
  const title = text(m.title) || text(m.name) || 'Album'
  const rawThumbs =
    m.thumbnails ??
    (Array.isArray(m.thumbnail?.contents)
      ? m.thumbnail.contents
      : Array.isArray(m.thumbnail)
        ? m.thumbnail
        : undefined)

  const sec = parseMusicSecondaryRuns(m.flex_columns?.[1]?.title?.runs ?? m.subtitle?.runs)
  const primaryAuthor = m.author ?? m.artists?.[0]
  const author =
    (primaryAuthor ? text(primaryAuthor.name) || text(primaryAuthor) : null) || sec.author || null
  const authorId =
    primaryAuthor?.channel_id ??
    primaryAuthor?.id ??
    primaryAuthor?.endpoint?.payload?.browseId ??
    sec.authorId ??
    null

  const artists: ArtistRef[] = []
  if (Array.isArray(m.artists) && m.artists.length > 0) {
    for (const a of m.artists) {
      const name = text(a.name) || text(a)
      const aId = a.channel_id ?? a.id ?? a.endpoint?.payload?.browseId ?? null
      if (name) artists.push({ name, id: aId })
    }
  } else if (sec.artists.length > 0) {
    artists.push(...sec.artists)
  } else if (author) {
    artists.push({ name: author, id: authorId })
  }

  const rawCount = sec.countText || (m.item_count ? text(m.item_count) : null)
  const countText =
    rawCount && !/^(album|ep|single|release|playlist)$/i.test(rawCount.trim()) ? rawCount : null

  if (isRadioItem(id, title, author, m.item_type)) return null

  return {
    id,
    title,
    author,
    authorId,
    authorAvatar: null,
    count: parseCompactCount(countText),
    countText,
    thumbnail: pickThumbnail(rawThumbs, 480) || null,
    isAlbum: true,
    year: m.year ? text(m.year) : sec.year,
    artists: artists.length > 0 ? artists : undefined,
    thumbAspect: 'square'
  }
}

export function toMusicSearchItem(node: unknown): SearchItem | null {
  if (!node || typeof node !== 'object') return null
  const item = node as any

  if (item.type === 'MusicCardShelf') {
    const browseId: string | undefined =
      item.on_tap?.payload?.browseId ??
      item.buttons?.find((b: any) => b.endpoint?.payload?.browseId)?.endpoint?.payload?.browseId
    const videoId: string | undefined =
      item.on_tap?.payload?.videoId ??
      item.buttons?.find((b: any) => b.endpoint?.payload?.videoId)?.endpoint?.payload?.videoId
    const playlistId: string | undefined =
      item.on_tap?.payload?.playlistId ??
      item.buttons?.find((b: any) => b.endpoint?.payload?.playlistId)?.endpoint?.payload?.playlistId
    const cardTitle = text(item.title) || ''
    const subtitle = text(item.subtitle) || ''
    const thumbs = item.thumbnail?.contents ?? item.thumbnail

    if (
      isRadioItem(
        browseId || playlistId,
        cardTitle,
        subtitle,
        item.item_type || (playlistId?.startsWith('RD') ? 'radio' : undefined)
      )
    ) {
      return null
    }

    const sec = parseMusicSecondaryRuns(item.subtitle?.runs)

    if (browseId && (browseId.startsWith('MPREb_') || /album/i.test(subtitle))) {
      const parts = subtitle.split('•').map((s: string) => s.trim())
      const author = sec.author || (parts.length > 1 ? parts[1] : null)
      const year = sec.year || (parts.length > 2 ? parts[2] : null)
      return {
        type: 'playlist',
        id: browseId,
        title: cardTitle || 'Album',
        author,
        authorId: sec.authorId ?? null,
        authorAvatar: null,
        count: parseCompactCount(sec.countText),
        countText: sec.countText,
        thumbnail: pickThumbnail(thumbs, 480) || null,
        isAlbum: true,
        year,
        artists: sec.artists.length > 0 ? sec.artists : author ? [{ name: author, id: sec.authorId ?? null }] : undefined,
        thumbAspect: 'square'
      }
    }

    if (browseId && browseId.startsWith('UC')) {
      return {
        type: 'channel',
        id: browseId,
        name: cardTitle,
        handle: null,
        subscribers: subtitle || null,
        videoCount: null,
        description: null,
        avatar: pickThumbnail(thumbs, 240) || null,
        isMusic: true
      }
    }

    if (videoId) {
      return {
        type: 'video',
        videoId,
        title: cardTitle,
        author: sec.author || subtitle.split('•')[0]?.trim() || '',
        authorId: sec.authorId || browseId || null,
        authorAvatar: null,
        duration: null,
        thumbnail: pickThumbnail(thumbs, 480) || '',
        viewCount: null,
        published: null,
        isLive: false,
        isMusicTrack: true,
        artists: sec.artists.length > 0 ? sec.artists : undefined,
        thumbAspect: detectThumbAspect(thumbs, true)
      }
    }

    if (browseId) {
      const parts = subtitle.split('•').map((s: string) => s.trim())
      const author = sec.author || (parts.length > 0 ? parts[0] : null)
      const countPart = sec.countText || (parts.find((p) => /\b\d+\s*(?:songs?|tracks?|videos?)\b/i.test(p)) ?? null)
      return {
        type: 'playlist',
        id: browseId.replace(/^VL/, ''),
        title: cardTitle,
        author,
        authorId: sec.authorId ?? null,
        authorAvatar: null,
        count: parseCompactCount(countPart),
        countText: countPart,
        thumbnail: pickThumbnail(thumbs, 480) || null,
        isAlbum: false,
        artists: sec.artists.length > 0 ? sec.artists : author ? [{ name: author, id: sec.authorId ?? null }] : undefined,
        thumbAspect: detectThumbAspect(thumbs)
      }
    }
    return null
  }

  const itemType: string = item.item_type ?? ''
  const itemTitle = text(item.title) || text(item.name) || ''
  const rawId = item.id || item.endpoint?.payload?.browseId || ''
  const itemPlaylistId =
    item.overlay?.content?.endpoint?.payload?.playlistId ?? item.endpoint?.payload?.playlistId
  if (
    isRadioItem(
      rawId || itemPlaylistId,
      itemTitle,
      text(item.subtitle),
      itemType || (itemPlaylistId?.startsWith('RD') ? 'radio' : undefined)
    )
  ) {
    return null
  }

  if (itemType === 'album') {
    const summary = toMusicAlbumSummary(item)
    return summary ? { type: 'playlist', ...summary } : null
  }

  if (itemType === 'playlist') {
    const id: string = (item.id || item.endpoint?.payload?.browseId || '').replace(/^VL/, '')
    if (!id || isRadioItem(id, itemTitle, null, itemType)) return null

    const sec = parseMusicSecondaryRuns(item.flex_columns?.[1]?.title?.runs ?? item.subtitle?.runs)
    const authorName =
      text(item.author?.name) ||
      text(item.author) ||
      text(item.artists?.[0]?.name) ||
      text(item.authors?.[0]?.name) ||
      sec.author ||
      null
    const authorId =
      item.author?.id ??
      item.author?.channel_id ??
      item.artists?.[0]?.id ??
      item.authors?.[0]?.id ??
      sec.authorId ??
      null
    const thumbs = item.thumbnail?.contents ?? item.thumbnails ?? item.thumbnail
    const countText =
      sec.countText ||
      text(item.item_count) ||
      (text(item.subtitle) && /\b\d+\s*songs\b/i.test(text(item.subtitle)) ? text(item.subtitle) : null)

    return {
      type: 'playlist',
      id,
      title: itemTitle || 'Playlist',
      author: authorName,
      authorId,
      authorAvatar: null,
      count: parseCompactCount(countText),
      countText,
      thumbnail: pickThumbnail(thumbs, 480) || null,
      isAlbum: false,
      artists: sec.artists.length > 0 ? sec.artists : authorName ? [{ name: authorName, id: authorId }] : undefined,
      thumbAspect: detectThumbAspect(thumbs)
    }
  }

  if (itemType === 'artist') {
    const id: string = item.id || item.endpoint?.payload?.browseId || ''
    if (!id) return null
    const thumbs = item.thumbnail?.contents ?? item.thumbnails ?? item.thumbnail
    return {
      type: 'channel',
      id,
      name: text(item.name) || itemTitle || '',
      handle: null,
      subscribers: text(item.subscribers) || text(item.subtitle) || null,
      videoCount: null,
      description: null,
      avatar: pickThumbnail(thumbs, 240) || null,
      isMusic: true
    }
  }

  if (
    itemType === 'song' ||
    itemType === 'video' ||
    itemType === 'non_music_track' ||
    (typeof item.id === 'string' &&
      item.id &&
      !item.id.startsWith('UC') &&
      !PLAYLIST_ID_PREFIX_RE.test(item.id))
  ) {
    const summary = toMusicSummary(item)
    return summary ? { type: 'video', ...summary } : null
  }

  return null
}
