import type { RydResult, SponsorSegment } from '../shared/types'
import { USER_AGENT } from './http'

const SPONSOR_API = 'https://sponsor.ajay.app/api/skipSegments'
const RYD_API = 'https://returnyoutubedislikeapi.com/votes'
const CACHE_TTL_MS = 5 * 60 * 1000
const MAX_CACHE = 100

interface RawSponsorSegment {
  category: string
  segment: [number, number]
  UUID: string
  actionType: string
  votes: number
  locked: number
}

interface CacheEntry<T> {
  value: T
  expiresAt: number
}

const sponsorCache = new Map<string, CacheEntry<SponsorSegment[]>>()
const sponsorInFlight = new Map<string, Promise<SponsorSegment[]>>()
const rydCache = new Map<string, CacheEntry<RydResult | null>>()
const rydInFlight = new Map<string, Promise<RydResult | null>>()

function setCache<T>(map: Map<string, CacheEntry<T>>, key: string, value: T): void {
  map.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS })
  if (map.size > MAX_CACHE) {
    const oldest = map.keys().next().value
    if (oldest) map.delete(oldest)
  }
}

export async function fetchSponsorSegments(
  videoId: string,
  categories: string[]
): Promise<SponsorSegment[]> {
  if (!videoId || typeof videoId !== 'string') return []
  const validCats = [...new Set(categories.filter((c): c is string => typeof c === 'string' && c.length > 0))].sort()
  if (validCats.length === 0) return []

  const key = JSON.stringify([videoId, validCats])
  const cached = sponsorCache.get(key)
  if (cached && Date.now() < cached.expiresAt) return cached.value
  const pending = sponsorInFlight.get(key)
  if (pending) return pending

  const url = new URL(SPONSOR_API)
  url.searchParams.set('videoID', videoId)
  url.searchParams.set('categories', JSON.stringify(validCats))

  const task = (async (): Promise<SponsorSegment[]> => {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(5000)
      })
      if (res.status === 404) {
        setCache(sponsorCache, key, [])
        return []
      }
      if (!res.ok) return []
      const data = await res.json()
      if (!Array.isArray(data)) return []
      const valid = data
        .filter((seg): seg is RawSponsorSegment => {
          return Boolean(
            seg &&
              typeof seg === 'object' &&
              typeof seg.category === 'string' &&
              typeof seg.UUID === 'string' &&
              Array.isArray(seg.segment) &&
              seg.segment.length === 2 &&
              Number.isFinite(seg.segment[0]) &&
              Number.isFinite(seg.segment[1])
          )
        })
        .map((seg) => ({
          category: seg.category,
          segment: [seg.segment[0], seg.segment[1]] as [number, number],
          uuid: seg.UUID,
          actionType: typeof seg.actionType === 'string' ? seg.actionType : 'skip',
          votes: Number.isFinite(seg.votes) ? seg.votes : 0,
          locked: Boolean(seg.locked)
        }))
      setCache(sponsorCache, key, valid)
      return valid
    } catch {
      return []
    }
  })().finally(() => {
    sponsorInFlight.delete(key)
  })

  sponsorInFlight.set(key, task)
  return task
}

export async function fetchDislikes(videoId: string): Promise<RydResult | null> {
  if (!videoId || typeof videoId !== 'string') return null
  const cached = rydCache.get(videoId)
  if (cached && Date.now() < cached.expiresAt) return cached.value
  const pending = rydInFlight.get(videoId)
  if (pending) return pending

  const task = (async (): Promise<RydResult | null> => {
    try {
      const url = new URL(RYD_API)
      url.searchParams.set('videoId', videoId)
      const res = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(5000)
      })
      if (!res.ok) return null
      const data = (await res.json()) as {
        likes?: unknown
        dislikes?: unknown
        rating?: unknown
        viewCount?: unknown
      }
      if (
        typeof data?.likes !== 'number' ||
        !Number.isFinite(data.likes) ||
        typeof data?.dislikes !== 'number' ||
        !Number.isFinite(data.dislikes)
      ) {
        return null
      }
      const result: RydResult = {
        likes: data.likes,
        dislikes: data.dislikes,
        rating: typeof data.rating === 'number' && Number.isFinite(data.rating) ? data.rating : 0,
        viewCount:
          typeof data.viewCount === 'number' && Number.isFinite(data.viewCount) ? data.viewCount : 0
      }
      setCache(rydCache, videoId, result)
      return result
    } catch {
      return null
    }
  })().finally(() => {
    rydInFlight.delete(videoId)
  })

  rydInFlight.set(videoId, task)
  return task
}
