import type { SearchItem } from '../../../shared/types'
import type { LockupViewNode, ThumbLike } from '../types'

/** YouTube Music serves every music release as an auto-generated playlist. */
export const RELEASE_PLAYLIST_PREFIX = 'OLAK5uy_'

/** LockupView `content_type`s that carry a playlist or album collection. */
export const PLAYLIST_LOCKUP_TYPES = ['PLAYLIST', 'ALBUM', 'PODCAST', 'SHOW']

/** Node types a feed contributes playlists from. */
export const PLAYLIST_NODE_TYPES = ['Playlist', 'GridPlaylist', 'GridShow']

/** "13 videos" / "13 songs" / "9 tracks" — the count on a playlist or album card. */
export const TRACK_COUNT_REGEX = /\d+\s*(?:videos?|songs?|tracks?)\b/i

/** Type words LockupViews put in their first metadata row instead of a byline. */
export const PLAYLIST_TYPE_WORDS = /^(?:playlist|album|ep|single|music video|video)$/i

/** "13 videos" — YouTube's wording for a track count. */
export const VIDEO_COUNT_REGEX = /^(\d[\d,.]*)\s+videos?$/i

export function trackCountText(countText: string | null, isAlbum: boolean): string | null {
  if (!isAlbum || !countText) return countText
  return countText.replace(VIDEO_COUNT_REGEX, (_match, n: string) => {
    const count = Number.parseInt(n.replace(/[,.]/g, ''), 10)
    return `${n} ${count === 1 ? 'song' : 'songs'}`
  })
}

export function isLockup(node: unknown): node is LockupViewNode {
  return (node as { type?: string })?.type === 'LockupView'
}

export function isRadioItem(
  id?: string | null,
  title?: string | null,
  subtitle?: string | null,
  itemType?: string | null
): boolean {
  if (itemType === 'radio') return true
  const cleanId = (id || '').replace(/^VL/, '')
  if (
    cleanId.startsWith('RDAT') ||
    cleanId.startsWith('RDAM') ||
    cleanId.startsWith('RDEM') ||
    (cleanId.startsWith('RD') && !cleanId.startsWith('RDCLAK'))
  ) {
    return true
  }
  const cleanTitle = (title || '').trim().toLowerCase()
  const cleanSubtitle = (subtitle || '').trim().toLowerCase()
  if (cleanTitle.startsWith('radio •') || cleanTitle.startsWith('radio -') || cleanTitle === 'radio') return true
  if (/^radio\s*[•\-:]/i.test(cleanTitle)) return true
  if (cleanSubtitle.startsWith('radio •') || cleanSubtitle.startsWith('radio -') || cleanSubtitle === 'radio') return true
  return false
}

export function detectThumbAspect(thumbs: unknown, isMusicTrack = false): 'square' | 'wide' {
  if (Array.isArray(thumbs) && thumbs.length > 0) {
    const first = thumbs[0] as ThumbLike | undefined
    if (first?.width && first?.height) {
      return first.width / first.height <= 1.2 ? 'square' : 'wide'
    }
  }
  return isMusicTrack ? 'square' : 'wide'
}

export function dedupe(items: SearchItem[]): SearchItem[] {
  const seen = new Set<string>()
  return items.filter((item) => {
    const key = `${item.type}:${'videoId' in item ? item.videoId : 'id' in item ? item.id : ''}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
