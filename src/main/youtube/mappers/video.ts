import type { VideoSummary } from '../../../shared/types'
import {
  absUrl,
  detectStreamFlags,
  lockupAuthor,
  lockupBadges,
  lockupRows,
  parseCompactCount,
  parseDurationText,
  parsePublishedTimestamp,
  pickThumbnail,
  text
} from '../parsers'
import type { TextLike, ThumbLike } from '../types'
import { isLockup } from './shared'

export function toSummary(
  node: unknown,
  ctx?: { author?: string | null; authorId?: string | null; authorAvatar?: string | null }
): VideoSummary | null {
  const v = node as {
    video_id?: string
    id?: string
    title?: TextLike
    author?: {
      name?: string
      id?: string
      best_thumbnail?: { url?: string }
      thumbnails?: ThumbLike[]
      endpoint?: { browseEndpoint?: { browseId?: string }; payload?: { browseId?: string } }
    }
    duration?: { seconds?: number }
    thumbnails?: ThumbLike[]
    view_count?: TextLike
    short_view_count?: TextLike
    views?: TextLike
    published?: TextLike
    video_info?: TextLike
    accessibility_label?: string
    is_live?: boolean
  }
  const videoId = v.video_id ?? v.id
  if (!videoId) return null
  const authorId =
    v.author?.id ??
    v.author?.endpoint?.payload?.browseId ??
    v.author?.endpoint?.browseEndpoint?.browseId ??
    ctx?.authorId ??
    null

  let viewCount =
    parseCompactCount(text(v.view_count)) ??
    parseCompactCount(text(v.short_view_count)) ??
    parseCompactCount(text(v.views))
  let published = text(v.published) || null

  const viText = text(v.video_info)
  if (viText) {
    const parts = viText
      .split(/[•·|]/)
      .map((p) => p.trim())
      .filter(Boolean)
    for (const part of parts) {
      if (!published && /ago|streamed|premiered|\d{4}/i.test(part)) {
        published = part
      } else if (viewCount == null && /\bviews?\b/i.test(part) && !part.startsWith('@')) {
        viewCount = parseCompactCount(part)
      }
    }
    if (viewCount == null) {
      const match = viText.match(/(\d[\d,.]*\s*[KMBkmb]?)\s+views?\b/i)
      if (match) viewCount = parseCompactCount(match[1])
    }
    if (!published) {
      const match = viText.match(
        /((?:(?:streamed(?: live)?|premiered)\s+)?(?:\d+\s+(?:years?|months?|weeks?|days?|hours?|minutes?|y|mo|w|d|h|m)\s+ago|\w+\s+\d{1,2},\s*\d{4}))/i
      )
      if (match) published = match[1]
    }
  }

  if ((viewCount == null || !published) && v.accessibility_label) {
    const a11y = v.accessibility_label
    if (viewCount == null) {
      const vMatch = a11y.match(/(\d[\d,.]*\s*[KMBkmb]?|\d[\d,.]*)\s+views\b/i)
      if (vMatch) viewCount = parseCompactCount(vMatch[1])
    }
    if (!published) {
      const pMatch = a11y.match(
        /((?:(?:streamed(?: live)?|premiered)\s+)?\d+\s+(?:years?|months?|weeks?|days?|hours?|minutes?)\s+ago)/i
      )
      if (pMatch) published = pMatch[1]
    }
  }

  const { isLive, isPremiere, isStreamed } = detectStreamFlags({
    isLive: Boolean(v.is_live),
    isPremiere: Boolean((v as { is_premiere?: unknown }).is_premiere),
    textCandidates: [viText, published],
    badges: (v as { badges?: unknown[] }).badges
  })

  return {
    videoId,
    title: text(v.title),
    author: v.author?.name || ctx?.author || '',
    authorId,
    authorAvatar:
      pickThumbnail(v.author?.thumbnails, 240) ||
      absUrl(v.author?.best_thumbnail?.url) ||
      ctx?.authorAvatar ||
      null,
    duration: v.duration?.seconds ?? null,
    thumbnail: pickThumbnail(v.thumbnails),
    viewCount,
    published,
    publishTimestamp: parsePublishedTimestamp(published),
    isPremiere,
    isStreamed,
    isLive
  }
}

export function toLockupVideo(
  node: unknown,
  ctx?: { author?: string | null; authorId?: string | null; authorAvatar?: string | null }
): VideoSummary | null {
  if (!isLockup(node)) return toSummary(node, ctx)
  if (!node.content_id || node.content_type !== 'VIDEO') return null

  const thumbs = node.content_image?.image
  const badges = lockupBadges(node)
  const durationBadge = badges.find((b) => b.includes(':'))
  const rows = lockupRows(node)
  const { authorId: baseAuthorId, authorAvatar: baseAuthorAvatar } = lockupAuthor(node)
  const metaImg = (node as any).metadata?.image
  const rawRows = (node as any).metadata?.metadata?.metadata_rows ?? []

  let authorId = baseAuthorId
  if (!authorId) {
    const listItems =
      metaImg?.renderer_context?.command_context?.on_tap?.payload?.panelLoadingStrategy?.inlineContent
        ?.dialogViewModel?.customContent?.listViewModel?.listItems
    const firstBrowseId =
      listItems?.[0]?.listItemViewModel?.title?.commandRuns?.[0]?.onTap?.innertubeCommand
        ?.browseEndpoint?.browseId ??
      listItems?.[0]?.renderer_context?.command_context?.on_tap?.payload?.browseId
    if (typeof firstBrowseId === 'string' && firstBrowseId) authorId = firstBrowseId
  }
  authorId = authorId ?? ctx?.authorId ?? null
  const authorAvatar = baseAuthorAvatar ?? ctx?.authorAvatar ?? null

  let author: string | null = null
  for (const row of rawRows) {
    for (const part of row.metadata_parts ?? []) {
      const ep =
        part.endpoint?.payload?.browseId ??
        part.endpoint?.browseEndpoint?.browseId ??
        part.endpoint?.browseId ??
        part.text?.endpoint?.payload?.browseId ??
        part.text?.runs?.[0]?.endpoint?.payload?.browseId
      const partText = text(part.text)
      if (typeof ep === 'string' && ep.startsWith('UC') && partText) {
        author = partText
        break
      }
    }
    if (author) break
  }

  if (author == null) {
    const firstRow = rows[0] ?? []
    const candidate =
      firstRow.find(
        (p) =>
          /[a-zA-Z]/.test(p) &&
          !/^(playlist|mixes?)$/i.test(p.trim()) &&
          !/ago|streamed|premiered/i.test(p) &&
          !/^\d[\d,.\sKMB]*\s*(views|subscribers|followers)?$/i.test(p.trim())
      ) ?? null
    if (candidate) {
      author = candidate
    } else {
      const a11y = metaImg?.a11y_label
      if (typeof a11y === 'string' && a11y) {
        author = a11y.replace(/^go to channel\s+/i, '').replace(/^go to\s+/i, '').trim()
      }
    }
  }
  author = author ?? ctx?.author ?? null

  let viewsText: string | null = null
  let published: string | null = null
  for (const row of rows) {
    for (const part of row) {
      if (author && part === author) continue
      if (!published && /ago|streamed|premiered/i.test(part)) published = part
      else if (!viewsText && /\d/.test(part) && !part.startsWith('@')) viewsText = part
    }
  }

  const { isLive, isPremiere, isStreamed } = detectStreamFlags({
    isLive: Boolean(durationBadge && /live/i.test(durationBadge)),
    textCandidates: [...rows.flat(), published],
    badges: [...badges, ...((node as { metadata?: { badges?: unknown[] } }).metadata?.badges ?? [])]
  })

  return {
    videoId: node.content_id,
    title: text(node.metadata?.title),
    author: author ?? '',
    authorId,
    authorAvatar,
    duration: durationBadge ? parseDurationText(durationBadge) : null,
    thumbnail: pickThumbnail(thumbs, 480),
    viewCount: parseCompactCount(viewsText),
    published,
    publishTimestamp: parsePublishedTimestamp(published),
    isPremiere,
    isStreamed,
    isLive
  }
}

export function feedVideos(
  feed: unknown,
  ctx?: { author?: string | null; authorId?: string | null; authorAvatar?: string | null }
): VideoSummary[] {
  let nodes: unknown[] | undefined
  try {
    const videos = (feed as { videos?: unknown[] }).videos
    if (Array.isArray(videos)) nodes = videos
  } catch {
    /* ignore */
  }
  if (!nodes) {
    try {
      const items = (feed as { items?: unknown[] }).items
      if (Array.isArray(items)) nodes = items
    } catch {
      /* ignore */
    }
  }
  if (!nodes) {
    const results = (feed as { results?: unknown[] })?.results
    if (Array.isArray(results)) nodes = results
  }
  const items: VideoSummary[] = []
  for (const node of nodes ?? []) {
    const summary = toLockupVideo(node, ctx)
    if (summary) items.push(summary)
  }
  return items
}
