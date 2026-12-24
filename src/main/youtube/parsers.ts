import { parseAgoDays, safeText } from '../../shared/text'
import type {
  Chapter,
  Thumb
} from '../../shared/types'
import type {
  LockupViewNode,
  TextLike,
  ThumbLike
} from './types'

// ---------------------------------------------------------------------------
// Text / number helpers
// ---------------------------------------------------------------------------

export const text = safeText


export function parseCount(value: TextLike | string | null | undefined): number | null {
  const raw = text(value)
  if (!raw) return null
  const digits = raw.replace(/[^\d]/g, '')
  if (!digits) return null
  const n = Number.parseInt(digits, 10)
  return Number.isFinite(n) ? n : null
}

const COMPACT_COUNT_REGEX = /(\d[\d,]*(?:\.\d+)?)\s*([KMB])?\b/i

/** Parses compact counts like "8.1M", "1.8B views", "960". */
export function parseCompactCount(raw: string | null | undefined): number | null {
  if (!raw) return null
  const m = COMPACT_COUNT_REGEX.exec(raw)
  if (!m) return parseCount(raw)
  const n = Number.parseFloat(m[1].replace(/[,\s]/g, ''))
  if (!Number.isFinite(n)) return parseCount(raw)
  const suffix = m[2]?.toUpperCase()
  const mult = suffix === 'K' ? 1e3 : suffix === 'M' ? 1e6 : suffix === 'B' ? 1e9 : 1
  return Math.round(n * mult)
}

/** Parses "47:42" / "1:02:03" style duration text into seconds. */
export function parseDurationText(raw: string | null | undefined): number | null {
  if (!raw || !raw.includes(':')) return null
  return parseClockParts(raw)
}

function parseClockParts(raw: string): number | null {
  const segs = raw.trim().split(':')
  if (segs.length === 0 || segs.length > 3) return null
  if (segs.some((s) => !/^\d+$/.test(s))) return null
  const parts = segs.map((p) => Number.parseInt(p, 10))
  if (parts.some((p) => !Number.isFinite(p) || p < 0)) return null
  if (parts.length >= 2 && parts[parts.length - 1] >= 60) return null
  if (parts.length === 3 && parts[1] >= 60) return null
  return parts.reduce((acc, p) => acc * 60 + p, 0)
}

/** Extracts an absolute epoch millisecond timestamp from YouTube date text or ISO timestamps. */
export function parsePublishedTimestamp(
  rawDate: string | null | undefined,
  rawStartTimestamp?: unknown
): number | null {
  if (typeof rawStartTimestamp === 'string' && rawStartTimestamp) {
    const parsed = Date.parse(rawStartTimestamp)
    if (!Number.isNaN(parsed)) return parsed
  }
  if (!rawDate) return null
  const dateMatch = rawDate.match(
    /(?:streamed(?: live)?|premiered)?\s*(?:on\s+)?([A-Za-z]+ \d{1,2}, \d{4}|\d{4}-\d{2}-\d{2})/i
  )
  if (!dateMatch) return null
  const parsed = Date.parse(dateMatch[1])
  return Number.isNaN(parsed) ? null : parsed
}

/** Shared live/premiere/past-stream detection across search/channel/video models. */
export function detectStreamFlags(opts: {
  isLive?: boolean
  isPremiere?: boolean
  textCandidates?: (string | null | undefined)[]
  badges?: unknown[]
  hasStartTimestamp?: boolean
}): { isLive: boolean; isPremiere: boolean; isStreamed: boolean } {
  const isLive = Boolean(opts.isLive)
  const texts = (opts.textCandidates ?? []).filter((s): s is string => Boolean(s))
  const badgeLabels = (opts.badges ?? []).map((b: any) =>
    typeof b === 'string' ? b : safeText(b?.label ?? b?.text ?? b)
  )
  // Require metadata phrasing or explicit badge labels so video titles like
  // "Premiere Pro Tutorial" or "Live-Streamed Concert Audio" don't false-positive.
  const isPremiere = Boolean(
    opts.isPremiere ||
      badgeLabels.some((label) => /^\s*(?:premiered?|upcoming premiere)\s*$/i.test(label)) ||
      texts.some((t) => /^\s*premiered\b/i.test(t) || /\bpremiered\s+(?:on\s+|\d+|[A-Za-z]{3,9}\s+\d)/i.test(t))
  )
  const isStreamed = Boolean(
    !isLive &&
      (opts.hasStartTimestamp ||
        badgeLabels.some((label) => /^\s*streamed(?:\s+live)?\s*$/i.test(label)) ||
        texts.some((t) => /^\s*streamed\b/i.test(t) || /\bstreamed(?:\s+live)?\s+(?:on\s+|\d+|[A-Za-z]{3,9}\s+\d)/i.test(t)))
  )
  return { isLive, isPremiere, isStreamed }
}

export { parseAgoDays }

/** Some thumbnails come protocol-relative ("//yt3.ggpht.com/…"); make them absolute. */
export function absUrl(url: string | null | undefined): string {
  if (!url || typeof url !== 'string') return ''
  const trimmed = url.trim()
  if (trimmed.startsWith('//')) return `https:${trimmed}`
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  return ''
}

export function pickThumbnail(thumbs: ThumbLike[] | undefined, targetWidth = 480): string {
  if (!Array.isArray(thumbs) || thumbs.length === 0) return ''
  let best: ThumbLike | null = null
  let minDiff = Infinity
  for (let i = 0; i < thumbs.length; i++) {
    const t = thumbs[i]
    if (!t || typeof t !== 'object' || !t.url) continue
    const diff = Math.abs((t.width || 0) - targetWidth)
    if (diff < minDiff) {
      minDiff = diff
      best = t
    }
  }
  return absUrl(best?.url)
}

export function normalizeThumbs(thumbs: { url: string; width: number; height: number }[] | undefined): Thumb[] {
  if (!thumbs) return []
  return thumbs.map((t) => ({ url: t.url, width: t.width, height: t.height }))
}

/** Collects badge texts from thumbnail overlays (duration, video counts…). */
export function badgeTexts(overlays: unknown[] | undefined): string[] {
  const out: string[] = []
  for (const overlay of overlays ?? []) {
    const badges = (overlay as { badges?: unknown[] })?.badges
    if (Array.isArray(badges)) {
      for (const badge of badges) {
        // Badges can be plain strings or { text } objects depending on view.
        const t = typeof badge === 'string' ? badge : safeText((badge as { text?: TextLike })?.text)
        if (t) out.push(t)
      }
    }
  }
  return out
}

/** LockupView overlays can sit on the image view itself or on the collection's primary thumbnail. */
export function lockupBadges(node: LockupViewNode): string[] {
  const image = node.content_image
  return [...badgeTexts(image?.overlays), ...badgeTexts(image?.primary_thumbnail?.overlays)]
}

/** Flattens LockupView metadata rows into plain text rows. */
export function lockupRows(node: LockupViewNode): string[][] {
  const rows = node.metadata?.metadata?.metadata_rows ?? []
  return rows.map((row) =>
    (row.metadata_parts ?? []).map((part) => text(part?.text)).filter(Boolean)
  )
}

/**
 * Digs the owning channel's id and picture out of a LockupView node. The
 * avatar is exposed on the metadata image and the browse id either on that
 * image's tap endpoint or on one of the metadata text parts, so all three are
 * probed before giving up.
 */
export function lockupAuthor(node: LockupViewNode): { authorId: string | null; authorAvatar: string | null } {
  const metaImg = node.metadata?.image
  const avatarImages =
    metaImg?.avatar?.image ??
    metaImg?.avatar?.sources ??
    metaImg?.decoratedAvatarViewModel?.avatar?.image ??
    metaImg?.decoratedAvatarViewModel?.avatar?.sources ??
    metaImg?.avatars?.[0]?.image
  const authorAvatar =
    Array.isArray(avatarImages) && avatarImages.length > 0
      ? pickThumbnail(avatarImages, 240) || absUrl(avatarImages[0]?.url) || null
      : null

  const directId =
    metaImg?.renderer_context?.command_context?.on_tap?.payload?.browseId ??
    metaImg?.avatar?.endpoint?.payload?.browseId ??
    metaImg?.endpoint?.payload?.browseId ??
    metaImg?.on_tap_endpoint?.payload?.browseId

  let authorId: string | null = typeof directId === 'string' && directId ? directId : null
  if (!authorId) {
    const rows = node.metadata?.metadata?.metadata_rows ?? []
    for (const row of rows) {
      for (const part of row.metadata_parts ?? []) {
        const ep =
          part.endpoint?.payload?.browseId ??
          part.endpoint?.browseEndpoint?.browseId ??
          part.endpoint?.browseId ??
          part.text?.endpoint?.payload?.browseId ??
          part.text?.runs?.[0]?.endpoint?.payload?.browseId
        if (typeof ep === 'string' && ep) {
          authorId = ep
          break
        }
      }
      if (authorId) break
    }
  }

  return { authorId, authorAvatar }
}

/** Classifies loose channel-related texts into handle / subscribers / video count. */
export function classifyChannelTexts(candidates: unknown[]): {
  handle: string | null
  subscribers: string | null
  videoCount: string | null
} {
  let handle: string | null = null
  let subscribers: string | null = null
  let videoCount: string | null = null
  for (const candidate of candidates) {
    const t = text(candidate)
    if (!t) continue
    if (!handle && t.startsWith('@')) handle = t
    else if (!subscribers && /subscriber/i.test(t)) subscribers = t
    else if (!videoCount && /\bvideos?\b/i.test(t)) videoCount = t
  }
  return { handle, subscribers, videoCount }
}

// ---------------------------------------------------------------------------
// Music channel detection
// ---------------------------------------------------------------------------

/**
 * YouTube marks music channels with a note-in-circle logo. It reaches us in
 * three different shapes depending on where the channel was parsed from, and
 * they are all normalised onto this one image name.
 */
const MUSIC_BADGE = 'AUDIO_BADGE'

interface BadgeLike {
  icon_type?: string
  iconType?: string
  imageName?: string
  clientResource?: { imageName?: string }
}

function isMusicBadge(badge: unknown): boolean {
  if (!badge || typeof badge !== 'object') return false
  const b = badge as BadgeLike
  return (
    b.icon_type === MUSIC_BADGE ||
    b.iconType === MUSIC_BADGE ||
    b.imageName === MUSIC_BADGE ||
    b.clientResource?.imageName === MUSIC_BADGE
  )
}

/**
 * True when any of the given badges is the music-channel logo.
 *
 * Search results and the legacy `C4TabbedHeader` carry `MetadataBadge` entries
 * on the channel's `Author` (`icon_type: 'AUDIO_BADGE'`, style
 * `BADGE_STYLE_TYPE_VERIFIED_ARTIST`).
 */
export function hasMusicBadge(badges: unknown): boolean {
  return Array.isArray(badges) && badges.some(isMusicBadge)
}

/** Title runs of a `Text` / `DynamicTextView` node. */
function titleRuns(title: unknown): unknown[] {
  if (!title || typeof title !== 'object') return []
  const t = title as { runs?: unknown[]; text?: { runs?: unknown[] } }
  if (Array.isArray(t.runs)) return t.runs
  if (Array.isArray(t.text?.runs)) return t.text.runs
  return []
}

/**
 * True when a channel header name carries the music logo.
 *
 * On the current `PageHeader` layout the logo is an `attachment` on the title
 * run — `header.author` (and therefore its badges) is empty there, so this
 * attachment is the only signal available on the channel page. A verified
 * (non-music) channel carries the same structure with `CHECK_CIRCLE_FILLED`,
 * which is why only `AUDIO_BADGE` counts here.
 */
export function hasMusicTitleBadge(title: unknown): boolean {
  return titleRuns(title).some((run) => {
    const image = (
      run as {
        attachment?: {
          element?: { type?: { imageType?: { image?: { sources?: unknown } } } }
        }
      }
    )?.attachment?.element?.type?.imageType?.image
    return hasMusicBadge(image?.sources)
  })
}

const BYLINE_DELIMITER = /\s+·\s+/
const YEAR_REGEX = /\b(?:19|20)\d{2}\b/
/** `Jun 26, 2026` or a bare year — the tail YouTube appends to a byline. */
const RELEASE_DATE_REGEX = /^(?:[A-Za-z]{3,9}\.?\s+\d{1,2},?\s+\d{4}|\d{4})$/

/**
 * Splits a release byline into its artist names and release year.
 *
 * YouTube formats music releases as `Artist, Featured · Jun 26, 2026` — the
 * trailing date is noise next to the artist names, and the year is the most
 * useful bit for an album card. Anything that doesn't end in a date is handed
 * back untouched.
 */
export function splitReleaseByline(raw: string | null | undefined): {
  artist: string | null
  year: string | null
} {
  const value = text(raw)
  if (!value) return { artist: null, year: null }
  const parts = value.split(BYLINE_DELIMITER).map((p) => p.trim()).filter(Boolean)
  if (parts.length < 2) return { artist: value, year: null }
  const tail = parts[parts.length - 1]
  if (!RELEASE_DATE_REGEX.test(tail)) return { artist: value, year: null }
  const artist = parts.slice(0, -1).join(', ').trim()
  return { artist: artist || value, year: YEAR_REGEX.exec(tail)?.[0] ?? null }
}

// ---------------------------------------------------------------------------
// Chapter parsing helpers
// ---------------------------------------------------------------------------

export function parseTimestampToSeconds(str: string): number {
  if (!str) return 0
  return parseClockParts(str) ?? 0
}

export function parseDescriptionChapters(desc: string, duration: number): Chapter[] {
  if (!desc) return []
  const lines = desc.split(/\r?\n/)
  const found: { title: string; start: number }[] = []

  const p1 = /^(?:\[|\()?(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:\]|\))?\s*[-–—:]?\s*(.+)$/
  const p2 = /^(.+?)\s*[-–—:]?\s*(?:\[|\()?(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:\]|\))?$/

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line) continue
    const m1 = line.match(p1)
    if (m1) {
      const hours = m1[1] ? parseInt(m1[1], 10) : 0
      const mins = parseInt(m1[2], 10)
      const secs = parseInt(m1[3], 10)
      const sec = (isNaN(hours) ? 0 : hours) * 3600 + (isNaN(mins) ? 0 : mins) * 60 + (isNaN(secs) ? 0 : secs)
      const title = m1[4].trim()
      if (title) found.push({ title, start: sec })
      continue
    }
    const m2 = line.match(p2)
    if (m2) {
      const hours = m2[2] ? parseInt(m2[2], 10) : 0
      const mins = parseInt(m2[3], 10)
      const secs = parseInt(m2[4], 10)
      const sec = (isNaN(hours) ? 0 : hours) * 3600 + (isNaN(mins) ? 0 : mins) * 60 + (isNaN(secs) ? 0 : secs)
      const title = m2[1].trim()
      if (title) found.push({ title, start: sec })
    }
  }

  if (found.length < 2) return []
  if (found[0].start > 5) return []
  for (let i = 1; i < found.length; i++) {
    if (found[i].start <= found[i - 1].start) return []
    if (duration > 0 && found[i].start >= duration) return []
  }

  const list: Chapter[] = found.map((item) => ({
    title: item.title,
    start: item.start,
    end: 0,
    thumbnail: null
  }))
  return finalizeChapters(list, duration)
}

export function finalizeChapters(chapters: Chapter[], duration: number): Chapter[] {
  const sorted = [...chapters].sort((a, b) => a.start - b.start)
  const unique: Chapter[] = []
  for (const ch of sorted) {
    if (unique.length === 0 || unique[unique.length - 1].start !== ch.start) {
      unique.push({ ...ch })
    }
  }
  if (unique.length > 0 && unique[0].start > 0) {
    unique.unshift({
      title: 'Intro',
      start: 0,
      end: unique[0].start,
      thumbnail: unique[0].thumbnail
    })
  }
  for (let i = 0; i < unique.length; i++) {
    if (i < unique.length - 1) {
      unique[i].end = unique[i + 1].start
    } else {
      unique[i].end = duration > unique[i].start ? duration : unique[i].start + 1
    }
  }
  return unique
}

/**
 * Extracts video chapters from official YouTube player bar markers,
 * macro markers engagement panels, or falls back to description timestamps.
 */
export function extractVideoChapters(
  info: unknown,
  duration: number,
  description: string
): Chapter[] {
  // 1. Official YouTube player bar markers (markers_map)
  try {
    const markers = (info as unknown as { player_overlays?: { decorated_player_bar?: { player_bar?: { markers_map?: { value?: { chapters?: { title?: TextLike; time_range_start_millis?: number; thumbnail?: ThumbLike[] }[] } }[] } } } })?.player_overlays?.decorated_player_bar?.player_bar?.markers_map
    if (Array.isArray(markers)) {
      for (const marker of markers) {
        const rawChapters = marker?.value?.chapters
        if (Array.isArray(rawChapters) && rawChapters.length > 0) {
          const list: Chapter[] = []
          for (let i = 0; i < rawChapters.length; i++) {
            const ch = rawChapters[i]
            const title = text(ch?.title) || `Chapter ${i + 1}`
            const start =
              typeof ch?.time_range_start_millis === 'number'
                ? Math.max(0, Math.floor(ch.time_range_start_millis / 1000))
                : 0
            const thumbnail = pickThumbnail(ch?.thumbnail, 640) || null
            list.push({ title, start, end: 0, thumbnail })
          }
          if (list.length > 0) {
            return finalizeChapters(list, duration)
          }
        }
      }
    }
  } catch {
    // Fall through to next source
  }

  // 2. Engagement panels (MacroMarkersList)
  try {
    const panels = (info as unknown as { page?: [{ [key: string]: unknown }, { engagement_panels?: { panel_identifier?: string; content?: { type?: string; contents?: { type?: string; title?: TextLike; time_description?: TextLike; thumbnail?: ThumbLike[] }[] } }[] }] })?.page?.[1]?.engagement_panels
    if (Array.isArray(panels)) {
      const macroPanel = panels.find(
        (p) =>
          p?.panel_identifier?.includes('macro-markers') ||
          p?.content?.type === 'MacroMarkersList'
      )
      const contents = macroPanel?.content?.contents
      if (Array.isArray(contents) && contents.length > 0) {
        const list: Chapter[] = []
        for (let i = 0; i < contents.length; i++) {
          const item = contents[i]
          if (item?.type !== 'MacroMarkersListItem') continue
          const title = text(item.title) || `Chapter ${i + 1}`
          const timeStr = text(item.time_description)
          const start = parseTimestampToSeconds(timeStr)
          const thumbnail = pickThumbnail(item.thumbnail, 640) || null
          list.push({ title, start, end: 0, thumbnail })
        }
        if (list.length > 0) {
          return finalizeChapters(list, duration)
        }
      }
    }
  } catch {
    // Fall through to next source
  }

  // 3. Fallback: Parse description timestamps
  try {
    const descChapters = parseDescriptionChapters(description, duration)
    if (descChapters.length > 0) {
      return descChapters
    }
  } catch {
    // Fall through
  }

  return []
}
