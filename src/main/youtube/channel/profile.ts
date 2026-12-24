import type { AboutInfo, ChannelInfo } from '../../../shared/types'
import { hasMusicBadge, hasMusicTitleBadge, classifyChannelTexts, pickThumbnail, text } from '../parsers'
import type { ThumbLike } from '../types'

function isYouTubeHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false
    const host = parsed.hostname.toLowerCase()
    return host === 'youtube.com' || host.endsWith('.youtube.com')
  } catch {
    return false
  }
}

export function buildChannelResolveUrl(trimmed: string): string {
  if (/^https?:\/\//i.test(trimmed)) {
    if (!isYouTubeHttpUrl(trimmed)) {
      throw new Error(`Invalid YouTube channel URL: ${trimmed}`)
    }
    return trimmed
  }
  if (trimmed.startsWith('@')) return `https://www.youtube.com/${trimmed}`
  if (
    trimmed.startsWith('c/') ||
    trimmed.startsWith('user/') ||
    trimmed.startsWith('u/') ||
    trimmed.startsWith('custom/')
  ) {
    return `https://www.youtube.com/${trimmed.startsWith('u/') ? 'user/' + trimmed.slice(2) : trimmed}`
  }
  return `https://www.youtube.com/@${trimmed}`
}

export function bannerUrl(banner: unknown): string | null {
  if (!banner || typeof banner !== 'object') return null
  const b = banner as { url?: string; image?: ThumbLike[]; sources?: ThumbLike[] }
  if (typeof b.url === 'string') return b.url
  const thumbs = b.image ?? b.sources
  return Array.isArray(thumbs) ? pickThumbnail(thumbs, 1280) || null : null
}

export function extractChannelContext(
  channel: any,
  fallbackId: string,
  overrideAuthor?: string | null
): { author?: string; authorId: string | null; authorAvatar: string | null } {
  const meta = channel?.metadata ?? {}
  const headerContent = channel?.header?.content ?? {}
  const headerAvatar =
    headerContent.image?.avatar?.image ??
    headerContent.image?.avatar?.sources ??
    headerContent.avatar?.image ??
    channel?.header?.avatar
  const canonicalId = (meta.external_id as string) || (channel?.id as string) || fallbackId
  const avatar =
    (meta.avatar ? pickThumbnail(meta.avatar, 240) : null) ||
    (Array.isArray(headerAvatar) ? pickThumbnail(headerAvatar, 240) : null) ||
    null
  return {
    author: overrideAuthor ?? (text(meta.title) || undefined),
    authorId: canonicalId || null,
    authorAvatar: avatar
  }
}

export function extractChannelInfo(channel: any, id: string): ChannelInfo {
  const meta = channel.metadata ?? {}
  const header = channel.header ?? {}
  const headerContent = header.content ?? {}
  const rows = headerContent.metadata?.metadata_rows ?? []
  const parts = rows.flatMap((row: { metadata_parts?: { text?: unknown }[] }) =>
    (row.metadata_parts ?? []).map((part) => text(part?.text))
  )
  const { handle, subscribers, videoCount } = classifyChannelTexts(parts)

  const tabs: string[] = []
  const safeHas = (prop: string): boolean => {
    try {
      return Boolean(channel[prop])
    } catch {
      return false
    }
  }

  const rawTitle = text(meta.title) || text(headerContent.page_title) || text(headerContent.title)
  const isTopicChannel = Boolean(meta.music_artist_name || / - Topic$/i.test(rawTitle || ''))
  const isMusic =
    hasMusicTitleBadge(headerContent.title) ||
    hasMusicTitleBadge(headerContent.page_title) ||
    hasMusicBadge(header.author?.badges) ||
    Boolean(meta.music_artist_name) ||
    isTopicChannel

  try {
    const names: string[] = channel.tabs ?? []
    if (names.includes('Videos') || safeHas('has_videos')) tabs.push('videos')
    if (names.includes('Playlists') || safeHas('has_playlists')) tabs.push('playlists')
    if (names.includes('Releases') || safeHas('has_releases') || isTopicChannel) tabs.push('releases')
    if (names.includes('Live') || names.includes('Streams') || safeHas('has_live_streams')) tabs.push('live')
    if (safeHas('has_about')) tabs.push('about')
  } catch {
    /* fall back to defaults below */
  }
  if (tabs.length === 0) {
    tabs.push(...(isTopicChannel ? ['releases', 'about'] : ['videos', 'playlists', 'about']))
  }

  const displayName =
    (meta.music_artist_name as string) ||
    (rawTitle ? rawTitle.replace(/\s*-\s*Topic$/i, '').trim() : '') ||
    rawTitle

  const ctx = extractChannelContext(channel, id, displayName)
  return {
    id: ctx.authorId || id,
    name: displayName,
    avatar: ctx.authorAvatar,
    banner: bannerUrl(headerContent.banner),
    handle,
    subscribers,
    videoCount,
    description: text(meta.description) || null,
    tabs,
    isMusic
  }
}

export async function fetchChannelAbout(channel: any): Promise<AboutInfo> {
  const about = await channel.getAbout()
  const m = about?.metadata ?? {}
  const links: { title: string; url: string }[] = []
  for (const l of (m.links ?? []) as any[]) {
    const title = text(l.title)
    let url =
      l.link?.endpoint?.payload?.url ??
      l.endpoint?.payload?.url ??
      l.navigation_endpoint?.payload?.url ??
      (typeof l.url === 'string' ? l.url : '')
    if (typeof url === 'string' && url) {
      try {
        const parsed = new URL(url)
        const host = parsed.hostname.toLowerCase()
        if (host === 'www.youtube.com' || host === 'youtube.com') {
          const q = parsed.searchParams.get('q')
          if (q && (q.startsWith('http://') || q.startsWith('https://'))) url = q
        }
      } catch {
        /* keep raw url */
      }
    }
    if (!url) {
      const raw = typeof l.link === 'string' ? l.link : text(l.link) || text(l.url)
      if (raw) url = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`
    }
    if (title && typeof url === 'string') {
      try {
        const finalUrl = new URL(url)
        if (finalUrl.protocol === 'http:' || finalUrl.protocol === 'https:') {
          links.push({ title, url: finalUrl.href })
        }
      } catch {
        /* skip invalid link */
      }
    }
  }
  return {
    description: text(m.description) || null,
    country: text(m.country) || null,
    subscriberCount: text(m.subscriber_count) || null,
    viewCount: text(m.view_count) || null,
    joinedDate: text(m.joined_date) || null,
    videoCount: text(m.video_count) || null,
    links
  }
}
