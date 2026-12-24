import type { ChannelVideosPage, VideoSummary } from '../../../shared/types'
import { USER_AGENT } from '../../http'
import { parseAgoDays } from '../parsers'

const FEED_CONCURRENCY = 5

export async function fetchSavedChannelsFeed(
  channelIds: string[],
  maxAgeDays: number | undefined,
  onProgress: ((done: number, total: number) => void) | undefined,
  deps: {
    resolveCanonicalId: (id: string) => Promise<string>
    getChannelVideos: (id: string, sort: 'newest') => Promise<ChannelVideosPage>
  }
): Promise<VideoSummary[]> {
  if (!channelIds || channelIds.length === 0) return []
  const uniqueIds = Array.from(new Set(channelIds))
  const allVideos: VideoSummary[] = []
  const seenVideoIds = new Set<string>()
  const total = uniqueIds.length
  let done = 0
  onProgress?.(done, total)

  const fetchRssTimestamps = async (channelId: string): Promise<Map<string, number>> => {
    const map = new Map<string, number>()
    try {
      const canonical = await deps.resolveCanonicalId(channelId).catch(() => channelId)
      const res = await fetch(
        `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(canonical)}`,
        {
          headers: { 'User-Agent': USER_AGENT },
          signal: AbortSignal.timeout(6000)
        }
      )
      if (!res.ok) return map
      const xml = await res.text()
      const entryRegex = /<entry>([\s\S]*?)<\/entry>/g
      let match: RegExpExecArray | null
      while ((match = entryRegex.exec(xml)) !== null) {
        const entryContent = match[1]
        const idMatch = entryContent.match(/<yt:videoId>([^<]+)<\/yt:videoId>/)
        const pubMatch = entryContent.match(/<published>([^<]+)<\/published>/)
        if (idMatch && pubMatch) {
          const time = Date.parse(pubMatch[1])
          if (!Number.isNaN(time)) map.set(idMatch[1], time)
        }
      }
    } catch {
      /* RSS fallback */
    }
    return map
  }

  const fetchChannelWithTimeout = async (id: string): Promise<ChannelVideosPage | null> => {
    let timer: NodeJS.Timeout | null = null
    try {
      return await Promise.race([
        deps.getChannelVideos(id, 'newest'),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Channel feed fetch timed out')), 8000)
        })
      ])
    } catch {
      return null
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  let currentIndex = 0
  const worker = async (): Promise<void> => {
    while (currentIndex < uniqueIds.length) {
      const id = uniqueIds[currentIndex++]
      const [page, rssTimestamps] = await Promise.all([
        fetchChannelWithTimeout(id),
        fetchRssTimestamps(id)
      ])
      done += 1
      if (page?.items) {
        page.items.forEach((item, itemIdx) => {
          if (seenVideoIds.has(item.videoId)) return
          seenVideoIds.add(item.videoId)
          const rssTs = rssTimestamps.get(item.videoId)
          let publishTs = rssTs ?? item.publishTimestamp ?? null
          if (publishTs == null) {
            const ageDays = parseAgoDays(item.published) ?? 99999
            publishTs = Date.now() - ageDays * 86400000 - itemIdx * 1000
          }
          allVideos.push({ ...item, publishTimestamp: publishTs })
        })
      }
      onProgress?.(done, total)
    }
  }

  const workerCount = Math.min(FEED_CONCURRENCY, uniqueIds.length)
  await Promise.all(Array.from({ length: workerCount }, () => worker()))

  const now = Date.now()
  const filtered =
    typeof maxAgeDays === 'number' && maxAgeDays > 0
      ? allVideos.filter((v) => {
          const ts = v.publishTimestamp ?? now - (parseAgoDays(v.published) ?? 99999) * 86400000
          return now - ts <= maxAgeDays * 86400000
        })
      : allVideos

  filtered.sort((a, b) => {
    const diff = (b.publishTimestamp ?? 0) - (a.publishTimestamp ?? 0)
    if (diff !== 0) return diff
    return a.videoId.localeCompare(b.videoId)
  })

  return filtered
}
