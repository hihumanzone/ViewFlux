/**
 * Tracks fresh signed media URLs, expiration timestamps, dead-URL fingerprints,
 * PO-token refresh cooldowns, and circuit-broken single-flight refreshes per
 * video ID.
 *
 * Inspired by OuterTune's expiry-aware `ResolvingDataSource` and SmartTube's
 * fast dead-URL invalidation (clean original TypeScript implementation).
 */

export const PROACTIVE_REFRESH_MARGIN_MS = 5 * 60 * 1000
export const REFRESH_COOLDOWN_MS = 10_000
export const PO_REFRESH_COOLDOWN_MS = 5_000
export const CIRCUIT_WINDOW_MS = 60_000
export const MAX_REFRESHES_PER_WINDOW = 3
const MAX_REGISTRY_VIDEOS = 40
const MAX_DEAD_URLS_PER_VIDEO = 40
const PO_SUPPRESS_TTL_MS = 15 * 60 * 1000

export interface RefreshStreamOptions {
  /** Force re-extraction even when cached URLs have not expired yet. */
  force?: boolean
  /** Ask ManifestService to prefer a fallback client instead of the last failing one. */
  preferAlternateClient?: boolean
  /** Bypass the normal proactive cooldown (used once on proven 403/410 errors). */
  bypassCooldown?: boolean
  /** Diagnostic reason surfaced in Player Debug Console logs. */
  reason?: string
}

export interface RefreshStreamResult {
  ok: boolean
  clientUsed: string | null
  itags: string[]
  /** True when the refresh returned streams, but an expected itag is no longer present. */
  manifestChanged?: boolean
  skippedReason?: 'coalesced' | 'cooldown' | 'circuit_open' | 'no_handler'
  error?: string
}

export interface RegisteredUrlEntry {
  url: string
  expireAt: number | null
  clientUsed: string | null
  generation: number
  registeredAt: number
}

interface VideoStreamRecord {
  generation: number
  fetchedAt: number
  lastClientUsed: string | null
  urlsByItag: Map<string, RegisteredUrlEntry>
  deadFingerprints: Set<string>
  poSuppressedUntil: number
  lastRefreshAt: number
  lastPoRefreshAt: number
  refreshTimestamps: number[]
  inFlightRefresh: Promise<RefreshStreamResult> | null
}

export interface ResolveFreshUrlResult {
  url: string
  replaced: boolean
  expiringSoon: boolean
  itag: string | null
  expireAt: number | null
  clientUsed: string | null
}

/**
 * Extracts YouTube's signed `expire=<unix_seconds>` timestamp as epoch ms.
 */
export function parseExpireMs(rawUrl: string): number | null {
  try {
    const parsed = new URL(rawUrl)
    const exp = parsed.searchParams.get('expire')
    if (!exp || !/^\d+$/.test(exp)) return null
    const secs = Number.parseInt(exp, 10)
    if (!Number.isFinite(secs) || secs <= 0) return null
    return secs * 1000
  } catch {
    return null
  }
}

/**
 * Extracts the YouTube `itag` from either `?itag=248` or `/itag/248/` paths.
 */
export function extractItag(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl)
    const queryItag = parsed.searchParams.get('itag')
    if (queryItag && /^\d+$/.test(queryItag)) return queryItag
    const pathMatch = /\/itag\/(\d+)(?:\/|$)/.exec(parsed.pathname)
    return pathMatch ? pathMatch[1] : null
  } catch {
    return null
  }
}

/**
 * Computes a collision-free format identity combining `itag` and `xtags`
 * (e.g. `drc=1`, `acont=dubbed`, `lang=en`) so distinct audio tracks sharing
 * `itag=140` never overwrite each other inside `StreamRegistry`.
 */
export function extractFormatKey(rawUrl: string): string | null {
  const itag = extractItag(rawUrl)
  if (!itag) return null
  try {
    const parsed = new URL(rawUrl)
    const xtags = parsed.searchParams.get('xtags')?.trim()
    return xtags ? `${itag}|${xtags}` : itag
  } catch {
    return itag
  }
}

/**
 * Computes a stable identity for a signed stream URL that ignores mutable PO
 * tokens (`pot`), playback nonces (`cpn`), and cache-busters (`_t`). Two
 * requests pointing to the same signed grant with different nonces or PO tokens
 * share the same fingerprint so healthy requests never trigger bogus swaps.
 */
export function urlFingerprint(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl)
    parsed.searchParams.delete('pot')
    parsed.searchParams.delete('cpn')
    parsed.searchParams.delete('_t')
    parsed.searchParams.sort()
    return parsed.toString()
  } catch {
    return rawUrl
  }
}

/**
 * Returns `true` for live/per-segment URLs whose path changes per chunk
 * (e.g. `/sq/2317/`). Replacing one segment URL with another segment URL
 * sharing the same `itag` would corrupt the timeline, so only range-addressed
 * base stream URLs are stored in `urlsByItag`.
 */
export function isPerSegmentUrl(rawUrl: string): boolean {
  try {
    const { pathname } = new URL(rawUrl)
    return (
      pathname.includes('/sq/') ||
      pathname.includes('/seg.ts') ||
      pathname.includes('/file/seg.') ||
      pathname.includes('/govp/') ||
      pathname.includes('/goap/')
    )
  } catch {
    return false
  }
}

export class StreamRegistry {
  private readonly records = new Map<string, VideoStreamRecord>()

  private getOrCreate(videoId: string): VideoStreamRecord {
    const existing = this.records.get(videoId)
    if (existing) {
      // Refresh LRU position.
      this.records.delete(videoId)
      this.records.set(videoId, existing)
      return existing
    }
    const created: VideoStreamRecord = {
      generation: 0,
      fetchedAt: 0,
      lastClientUsed: null,
      urlsByItag: new Map(),
      deadFingerprints: new Set(),
      poSuppressedUntil: 0,
      lastRefreshAt: 0,
      lastPoRefreshAt: 0,
      refreshTimestamps: [],
      inFlightRefresh: null
    }
    this.records.set(videoId, created)
    this.prune()
    return created
  }

  private prune(now = Date.now()): void {
    if (this.records.size <= MAX_REGISTRY_VIDEOS) return
    // First sweep stale records whose entries have all expired or are > 6h old.
    for (const [id, rec] of this.records) {
      if (this.records.size <= MAX_REGISTRY_VIDEOS) break
      if (rec.inFlightRefresh) continue
      const age = now - rec.fetchedAt
      if (rec.fetchedAt === 0 || age > 6 * 3600_000) {
        this.records.delete(id)
      }
    }
    // Fall back to LRU eviction if still over cap.
    for (const [id, rec] of this.records) {
      if (this.records.size <= MAX_REGISTRY_VIDEOS) break
      if (rec.inFlightRefresh) continue
      this.records.delete(id)
    }
  }

  /**
   * Registers newly extracted stream URLs for a video ID. Bumps generation and
   * clears any dead fingerprint that matches a genuinely new signed grant.
   */
  registerUrls(
    videoId: string,
    urls: readonly string[],
    meta: { clientUsed?: string | null; now?: number } = {}
  ): string[] {
    if (!videoId) return []
    const now = meta.now ?? Date.now()
    const rec = this.getOrCreate(videoId)
    rec.generation += 1
    rec.fetchedAt = now
    if (meta.clientUsed !== undefined) {
      rec.lastClientUsed = meta.clientUsed
    }

    const registeredItags: string[] = []
    for (const rawUrl of urls) {
      if (!rawUrl || isPerSegmentUrl(rawUrl)) continue
      const itag = extractItag(rawUrl)
      const formatKey = extractFormatKey(rawUrl)
      if (!itag || !formatKey) continue
      const expireAt = parseExpireMs(rawUrl)
      // Do not replace a live entry with an already-expired URL.
      if (expireAt !== null && expireAt <= now) continue
      const entry: RegisteredUrlEntry = {
        url: rawUrl,
        expireAt,
        clientUsed: meta.clientUsed ?? rec.lastClientUsed,
        generation: rec.generation,
        registeredAt: now
      }
      rec.urlsByItag.set(formatKey, entry)
      rec.deadFingerprints.delete(urlFingerprint(rawUrl))
      registeredItags.push(itag)
    }
    return registeredItags
  }

  /**
   * Checks whether a fresher URL exists for `(videoId, itag)` and whether the
   * current URL is approaching expiration (`< 5 min` remaining).
   */
  resolveFreshUrl(
    videoId: string,
    originalUrl: string,
    now: number = Date.now()
  ): ResolveFreshUrlResult {
    const itag = extractItag(originalUrl)
    const formatKey = extractFormatKey(originalUrl)
    const originalExpire = parseExpireMs(originalUrl)
    const rec = videoId ? this.records.get(videoId) : undefined

    if (rec && formatKey && !isPerSegmentUrl(originalUrl)) {
      const candidate = rec.urlsByItag.get(formatKey)
      const originalDead = rec.deadFingerprints.has(urlFingerprint(originalUrl))
      if (candidate) {
        const candidateDead = rec.deadFingerprints.has(urlFingerprint(candidate.url))
        const candidateNotExpired = candidate.expireAt === null || candidate.expireAt > now
        const isNewer =
          candidate.url !== originalUrl &&
          (originalDead ||
            (originalExpire !== null && candidate.expireAt !== null && candidate.expireAt > originalExpire) ||
            (candidate.registeredAt > 0 && urlFingerprint(candidate.url) !== urlFingerprint(originalUrl)))
        if (!candidateDead && candidateNotExpired && isNewer) {
          const remaining = candidate.expireAt !== null ? candidate.expireAt - now : Infinity
          return {
            url: candidate.url,
            replaced: true,
            expiringSoon: remaining < PROACTIVE_REFRESH_MARGIN_MS,
            itag,
            expireAt: candidate.expireAt,
            clientUsed: candidate.clientUsed
          }
        }
      }
    }

    const remaining = originalExpire !== null ? originalExpire - now : Infinity
    return {
      url: originalUrl,
      replaced: false,
      expiringSoon: remaining < PROACTIVE_REFRESH_MARGIN_MS,
      itag,
      expireAt: originalExpire,
      clientUsed: rec?.lastClientUsed ?? null
    }
  }

  markUrlDead(videoId: string, failedUrl: string): void {
    if (!videoId || !failedUrl) return
    const rec = this.getOrCreate(videoId)
    const fp = urlFingerprint(failedUrl)
    rec.deadFingerprints.add(fp)
    if (rec.deadFingerprints.size > MAX_DEAD_URLS_PER_VIDEO) {
      const first = rec.deadFingerprints.values().next().value
      if (first) rec.deadFingerprints.delete(first)
    }
  }

  isUrlDead(videoId: string, rawUrl: string): boolean {
    const rec = this.records.get(videoId)
    if (!rec) return false
    return rec.deadFingerprints.has(urlFingerprint(rawUrl))
  }

  hasItag(videoId: string, itag: string): boolean {
    const rec = this.records.get(videoId)
    if (!rec) return false
    if (rec.urlsByItag.has(itag)) return true
    const prefix = `${itag}|`
    for (const key of rec.urlsByItag.keys()) {
      if (key.startsWith(prefix)) return true
    }
    return false
  }

  hasFormat(videoId: string, rawUrl: string): boolean {
    const rec = this.records.get(videoId)
    if (!rec) return false
    const formatKey = extractFormatKey(rawUrl)
    return Boolean(formatKey && rec.urlsByItag.has(formatKey))
  }

  /** Temporarily stops attaching `pot=` for a video after GVS rejects a PO token while accepting the bare URL. */
  suppressPoToken(videoId: string, ttlMs: number = PO_SUPPRESS_TTL_MS, now: number = Date.now()): void {
    if (!videoId) return
    const rec = this.getOrCreate(videoId)
    rec.poSuppressedUntil = now + ttlMs
  }

  isPoTokenSuppressed(videoId: string, now: number = Date.now()): boolean {
    const rec = this.records.get(videoId)
    return Boolean(rec && rec.poSuppressedUntil > now)
  }

  getMeta(videoId: string): {
    generation: number
    fetchedAt: number
    lastClientUsed: string | null
    knownItags: string[]
    recentRefreshes: number
  } | null {
    const rec = this.records.get(videoId)
    if (!rec) return null
    const now = Date.now()
    const recentRefreshes = rec.refreshTimestamps.filter((ts) => now - ts < CIRCUIT_WINDOW_MS).length
    return {
      generation: rec.generation,
      fetchedAt: rec.fetchedAt,
      lastClientUsed: rec.lastClientUsed,
      knownItags: [...rec.urlsByItag.keys()],
      recentRefreshes
    }
  }

  /**
   * Prevents parallel audio + video 403 responses from triggering repeated PO
   * token invalidations within `PO_REFRESH_COOLDOWN_MS`.
   */
  tryClaimPoRefresh(videoId: string, now: number = Date.now()): boolean {
    if (!videoId) return false
    const rec = this.getOrCreate(videoId)
    if (now - rec.lastPoRefreshAt < PO_REFRESH_COOLDOWN_MS) {
      return false
    }
    rec.lastPoRefreshAt = now
    return true
  }

  /**
   * Executes a single-flight stream URL refresh protected by both a cooldown
   * and a sliding-window circuit breaker so retries can never loop endlessly.
   */
  async refreshCoalesced(
    videoId: string,
    handler: (videoId: string, opts: RefreshStreamOptions) => Promise<RefreshStreamResult>,
    opts: RefreshStreamOptions = {},
    now: number = Date.now()
  ): Promise<RefreshStreamResult> {
    if (!videoId) {
      return { ok: false, clientUsed: null, itags: [], error: 'missing videoId' }
    }
    const rec = this.getOrCreate(videoId)

    // Always coalesce concurrent calls for the same videoId.
    if (rec.inFlightRefresh) {
      return rec.inFlightRefresh
    }

    // Prune timestamps outside sliding circuit-breaker window.
    rec.refreshTimestamps = rec.refreshTimestamps.filter((ts) => now - ts < CIRCUIT_WINDOW_MS)
    if (rec.refreshTimestamps.length >= MAX_REFRESHES_PER_WINDOW) {
      return {
        ok: false,
        clientUsed: rec.lastClientUsed,
        itags: [...rec.urlsByItag.keys()],
        skippedReason: 'circuit_open',
        error: `Refresh circuit breaker open (${MAX_REFRESHES_PER_WINDOW} attempts within ${CIRCUIT_WINDOW_MS / 1000}s)`
      }
    }

    if (!opts.bypassCooldown && rec.lastRefreshAt > 0 && now - rec.lastRefreshAt < REFRESH_COOLDOWN_MS) {
      return {
        ok: true,
        clientUsed: rec.lastClientUsed,
        itags: [...rec.urlsByItag.keys()],
        skippedReason: 'cooldown'
      }
    }

    rec.lastRefreshAt = now
    rec.refreshTimestamps.push(now)

    const task = handler(videoId, opts)
      .catch((err): RefreshStreamResult => ({
        ok: false,
        clientUsed: rec.lastClientUsed,
        itags: [...rec.urlsByItag.keys()],
        error: err instanceof Error ? err.message : String(err)
      }))
      .finally(() => {
        if (rec.inFlightRefresh === task) {
          rec.inFlightRefresh = null
        }
      })

    rec.inFlightRefresh = task
    return task
  }

  /**
   * Resets refresh circuit-breaker counters after a user explicitly hits Retry
   * or when a fresh video load begins.
   */
  resetCircuit(videoId: string): void {
    const rec = this.records.get(videoId)
    if (!rec) return
    rec.refreshTimestamps = []
    rec.lastRefreshAt = 0
  }

  clear(videoId?: string): void {
    if (videoId) {
      this.records.delete(videoId)
    } else {
      this.records.clear()
    }
  }
}
