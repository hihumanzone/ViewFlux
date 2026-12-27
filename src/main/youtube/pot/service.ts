import type {
  CachedPoToken,
  BotGuardChallenge,
  PoTokenMode,
  PoTokenOptions,
  PoTokenStatus
} from './types'
import { createColdStartToken } from './coldStart'
import { ElectronPoMinter } from './electronMinter'
import { ExternalPoProvider } from './externalProvider'
import { emitPlayerDebugLog } from '../../debugLogger'

const TOKEN_CACHE_TTL_MS = 6 * 3600 * 1000 // 6 hours per video token
const COLD_START_TTL_MS = 30 * 1000 // Short TTL so playback upgrades quickly once BotGuard is ready
const MAX_CACHE_SIZE = 150
const INVALIDATION_COOLDOWN_MS = 5_000
const MINTER_REFRESH_THRESHOLD = 3
const MINTER_REFRESH_WINDOW_MS = 60_000

export class PoTokenService {
  private mode: PoTokenMode = 'auto'
  private externalUrl = 'http://127.0.0.1:4416'
  private manualToken = ''
  private manualVisitorData = ''

  private readonly tokenCache = new Map<string, CachedPoToken>()
  private readonly inFlightMints = new Map<string, Promise<{ token: string | null; source: CachedPoToken['source'] }>>()
  private readonly lastInvalidationByVideo = new Map<string, number>()
  private invalidationTimestamps: number[] = []
  private readonly electronMinter = new ElectronPoMinter()
  private externalProvider = new ExternalPoProvider(this.externalUrl)

  private challengeFetcher: (() => Promise<BotGuardChallenge>) | null = null
  private mintedCount = 0
  private fallbackCount = 0
  private lastMintedAt: number | null = null
  private lastError: string | null = null

  setOptions(options: Partial<PoTokenOptions>): void {
    const nextMode = options.mode ?? this.mode
    const nextExternalUrl = options.externalUrl ?? this.externalUrl
    const nextManualToken = options.manualToken !== undefined ? options.manualToken.trim() : this.manualToken
    const nextManualVisitor =
      options.manualVisitorData !== undefined ? options.manualVisitorData.trim() : this.manualVisitorData

    const changed =
      nextMode !== this.mode ||
      nextExternalUrl !== this.externalUrl ||
      nextManualToken !== this.manualToken ||
      nextManualVisitor !== this.manualVisitorData

    this.mode = nextMode
    if (nextExternalUrl !== this.externalUrl) {
      this.externalUrl = nextExternalUrl
      this.externalProvider = new ExternalPoProvider(this.externalUrl)
    }
    this.manualToken = nextManualToken
    this.manualVisitorData = nextManualVisitor

    if (changed) {
      this.tokenCache.clear()
      this.lastError = null
    }

    if (this.mode !== 'auto') {
      this.electronMinter.destroy()
    } else if (this.challengeFetcher && !this.electronMinter.isHealthy) {
      void this.electronMinter.initialize(this.challengeFetcher).catch(() => {})
    }
  }

  setChallengeFetcher(fetcher: () => Promise<BotGuardChallenge>): void {
    this.challengeFetcher = fetcher
    // Warm up native minter in background if in auto mode
    if (this.mode === 'auto') {
      void this.electronMinter.initialize(fetcher).catch(() => {})
    }
  }

  async refresh(): Promise<boolean> {
    if (!this.challengeFetcher) return false
    this.tokenCache.clear()
    const ok = await this.electronMinter.initialize(this.challengeFetcher, true)
    if (ok) this.lastError = null
    return ok
  }

  /**
   * Retrieves a valid Proof of Origin token bound to the requested video ID.
   */
  async getTokenForVideo(videoId: string): Promise<string | null> {
    const res = await this.resolveTokenForVideo(videoId, false)
    return res.token
  }

  /**
   * Retrieves both the PO token and its provenance so callers can avoid
   * permanently stamping placeholder `coldstart` tokens onto MPD URLs.
   */
  async resolveTokenInfoForVideo(
    videoId: string
  ): Promise<{ token: string | null; source: CachedPoToken['source'] }> {
    return this.resolveTokenForVideo(videoId, false)
  }

  private async resolveTokenForVideo(
    videoId: string,
    skipCache: boolean
  ): Promise<{ token: string | null; source: CachedPoToken['source'] }> {
    if (this.mode === 'disabled') return { token: null, source: 'coldstart' }

    const now = Date.now()
    if (!skipCache) {
      const cached = this.tokenCache.get(videoId)
      const canUpgradeColdStart =
        cached?.source === 'coldstart' &&
        ((this.mode === 'auto' && this.electronMinter.isHealthy) ||
          (this.mode === 'manual' && Boolean(this.manualToken)))
      if (cached && now < cached.expiresAt && !canUpgradeColdStart) {
        // Refresh LRU recency
        this.tokenCache.delete(videoId)
        this.tokenCache.set(videoId, cached)
        emitPlayerDebugLog({
          level: 'debug',
          subsystem: 'POTOKEN',
          action: 'TOKEN_CACHE_HIT',
          message: `Reusing cached PO token for video=${videoId} (source=${cached.source})`,
          data: { videoId, source: cached.source }
        })
        return { token: cached.token, source: cached.source }
      }
    }

    // Coalesce concurrent mints for the same videoId so parallel manifest + range
    // requests never trigger duplicate BotGuard / external HTTP calls.
    const existing = !skipCache ? this.inFlightMints.get(videoId) : undefined
    if (existing) return existing

    const task = this.mintFreshToken(videoId, !skipCache)
    if (!skipCache) {
      this.inFlightMints.set(videoId, task)
    }
    try {
      return await task
    } finally {
      if (!skipCache && this.inFlightMints.get(videoId) === task) {
        this.inFlightMints.delete(videoId)
      }
    }
  }

  private async mintFreshToken(
    videoId: string,
    writeCache: boolean
  ): Promise<{ token: string | null; source: CachedPoToken['source'] }> {
    // 1. Manual override
    if (this.mode === 'manual' && this.manualToken) {
      if (writeCache) this.cacheToken(videoId, this.manualToken, 'manual')
      this.lastError = null
      return { token: this.manualToken, source: 'manual' }
    }

    // 2. External Provider mode
    if (this.mode === 'external') {
      const extToken = await this.externalProvider.getPoToken(videoId)
      if (extToken) {
        if (writeCache) this.cacheToken(videoId, extToken, 'external')
        this.lastError = null
        return { token: extToken, source: 'external' }
      }
      this.lastError = 'External PO token provider failed'
      emitPlayerDebugLog({
        level: 'warn',
        subsystem: 'POTOKEN',
        action: 'EXTERNAL_PROVIDER_FAILED',
        message: `External PO token provider failed for video=${videoId}; falling back to cold-start`,
        nextStep: 'Falling back to cold-start token'
      })
    }

    // 3. Automatic Mode: Native BotGuard Minter
    if (this.mode === 'auto' && this.challengeFetcher) {
      if (this.electronMinter.isHealthy) {
        try {
          const startTime = Date.now()
          const token = await this.electronMinter.mint(videoId)
          const duration = Date.now() - startTime

          if (writeCache) this.cacheToken(videoId, token, 'botguard')
          this.lastError = null
          emitPlayerDebugLog({
            level: 'info',
            subsystem: 'POTOKEN',
            action: 'TOKEN_MINT_SUCCESS',
            message: `Minted BotGuard PO token for video=${videoId} in ${duration}ms`,
            data: { videoId, durationMs: duration, tokenLength: token.length }
          })
          return { token, source: 'botguard' }
        } catch (err) {
          this.lastError = (err as Error).message
          emitPlayerDebugLog({
            level: 'warn',
            subsystem: 'POTOKEN',
            action: 'TOKEN_MINT_ERROR',
            message: `Native minting failed: ${(err as Error).message}; falling back to cold-start`,
            rawError: (err as Error).stack ?? String(err)
          })
        }
      } else {
        // Trigger background initialization if not already underway
        void this.electronMinter.initialize(this.challengeFetcher).catch(() => {})
      }
    }

    // 4. Cold-Start Fallback Generator (short TTL so we upgrade immediately once BotGuard is ready)
    const coldToken = createColdStartToken(videoId)
    if (writeCache) {
      this.cacheToken(videoId, coldToken, 'coldstart', COLD_START_TTL_MS)
    }

    emitPlayerDebugLog({
      level: 'info',
      subsystem: 'POTOKEN',
      action: 'COLD_START_TOKEN_GENERATED',
      message: `Generated Cold Start PO token for video=${videoId} (upgrades automatically once minter is healthy)`,
      data: { videoId, tokenLength: coldToken.length }
    })

    return { token: coldToken, source: 'coldstart' }
  }

  /**
   * Retrieves a session-level PO token along with its provenance so
   * `Innertube.create()` avoids seeding a fake `coldstart` token into the session.
   */
  async resolveSessionTokenInfo(): Promise<{
    token: string | null
    source: CachedPoToken['source']
  }> {
    if (this.mode === 'disabled') return { token: null, source: 'coldstart' }
    if (this.mode === 'manual') {
      return this.manualToken
        ? { token: this.manualToken, source: 'manual' }
        : { token: null, source: 'coldstart' }
    }
    if (this.mode === 'external') {
      const extToken = await this.externalProvider.getPoToken('VIEWFLUX_SESSION')
      if (extToken) return { token: extToken, source: 'external' }
    }
    if (this.mode === 'auto' && this.electronMinter.isHealthy) {
      try {
        const token = await this.electronMinter.mint('')
        if (token) return { token, source: 'botguard' }
      } catch {
        // Fall through
      }
    }
    return { token: null, source: 'coldstart' }
  }

  /**
   * Retrieves a session-level PO token for Innertube creation.
   */
  async getSessionToken(): Promise<string | null> {
    if (this.mode === 'disabled') return null
    if (this.mode === 'manual') {
      return this.manualToken || createColdStartToken('VIEWFLUX_SESSION')
    }

    if (this.mode === 'external') {
      const extToken = await this.externalProvider.getPoToken('VIEWFLUX_SESSION')
      if (extToken) return extToken
    }

    // When the BotGuard VM is healthy, mint an authentic session token (unbound)
    if (this.mode === 'auto' && this.electronMinter.isHealthy) {
      try {
        const token = await this.electronMinter.mint('')
        if (token) return token
      } catch {
        // Fall through to instant cold-start generator
      }
    }

    return createColdStartToken('VIEWFLUX_SESSION')
  }

  getVisitorData(): string | null {
    return this.mode === 'disabled' ? null : this.manualVisitorData || null
  }

  /**
   * Invalidates a token (e.g. upon receiving an upstream 403 on googlevideo.com).
   * Rate-limited per videoId so parallel range requests don't cause invalidation
   * storms; repeated 403s across the session refresh the BotGuard integrity VM.
   */
  invalidateToken(videoId: string): void {
    const now = Date.now()
    const lastForVideo = this.lastInvalidationByVideo.get(videoId) ?? 0
    if (now - lastForVideo < INVALIDATION_COOLDOWN_MS) {
      return
    }
    this.lastInvalidationByVideo.set(videoId, now)
    if (this.lastInvalidationByVideo.size > MAX_CACHE_SIZE) {
      for (const [k, ts] of this.lastInvalidationByVideo) {
        if (now - ts >= MINTER_REFRESH_WINDOW_MS) this.lastInvalidationByVideo.delete(k)
      }
    }
    this.tokenCache.delete(videoId)
    this.invalidationTimestamps = this.invalidationTimestamps.filter(
      (ts) => now - ts < MINTER_REFRESH_WINDOW_MS
    )
    this.invalidationTimestamps.push(now)

    emitPlayerDebugLog({
      level: 'warn',
      subsystem: 'POTOKEN',
      action: 'TOKEN_INVALIDATED',
      message: `Invalidated PO token for video=${videoId}`,
      trigger: '403 Forbidden or manual refresh'
    })

    if (
      this.mode === 'auto' &&
      this.challengeFetcher &&
      this.invalidationTimestamps.length >= MINTER_REFRESH_THRESHOLD
    ) {
      this.invalidationTimestamps = []
      emitPlayerDebugLog({
        level: 'warn',
        subsystem: 'POTOKEN',
        action: 'MINTER_INTEGRITY_REFRESH',
        message: 'Repeated 403 invalidations detected — refreshing BotGuard integrity token in background',
        trigger: `>= ${MINTER_REFRESH_THRESHOLD} invalidations within ${MINTER_REFRESH_WINDOW_MS / 1000}s`
      })
      void this.electronMinter.initialize(this.challengeFetcher, true).catch(() => {})
    }
  }

  /**
   * Called when GVS rejected a `pot=`-bearing request with 403/410 while the
   * exact same URL without `pot=` returned 200/206. Clears the bad token and
   * refreshes the BotGuard integrity VM in the background immediately.
   */
  reportPotRejected(videoId: string): void {
    this.tokenCache.delete(videoId)
    const now = Date.now()
    const last = this.lastInvalidationByVideo.get(videoId) ?? 0
    if (now - last < INVALIDATION_COOLDOWN_MS) return
    this.lastInvalidationByVideo.set(videoId, now)
    emitPlayerDebugLog({
      level: 'warn',
      subsystem: 'POTOKEN',
      action: 'MINTER_INTEGRITY_REFRESH',
      message: `PO token rejected on video=${videoId} (bare URL succeeded) — refreshing BotGuard integrity VM`,
      trigger: 'HTTP 403/410 healed by stripping pot='
    })
    if (this.mode === 'auto' && this.challengeFetcher) {
      void this.electronMinter.initialize(this.challengeFetcher, true).catch(() => {})
    }
  }

  private cacheToken(
    videoId: string,
    token: string,
    source: CachedPoToken['source'],
    ttl = TOKEN_CACHE_TTL_MS
  ): void {
    const now = Date.now()
    this.tokenCache.set(videoId, {
      token,
      source,
      createdAt: now,
      expiresAt: now + ttl
    })
    if (source === 'botguard' || source === 'external') {
      this.mintedCount++
      this.lastMintedAt = now
    } else if (source === 'coldstart') {
      this.fallbackCount++
    }

    // Sweep expired entries before evicting valid LRU entries.
    if (this.tokenCache.size > MAX_CACHE_SIZE) {
      for (const [k, v] of this.tokenCache) {
        if (now >= v.expiresAt) this.tokenCache.delete(k)
      }
    }
    while (this.tokenCache.size > MAX_CACHE_SIZE) {
      const first = this.tokenCache.keys().next().value
      if (!first) break
      this.tokenCache.delete(first)
    }
  }

  getFallbackCount(): number {
    return this.fallbackCount
  }

  getStatus(): PoTokenStatus {
    const hasIntegrity = this.mode !== 'disabled' && this.electronMinter.isHealthy
    let activeProvider = 'None'
    let healthy = false

    if (this.mode === 'auto') {
      activeProvider = hasIntegrity ? 'Native Chromium BotGuard' : 'Cold-Start Fallback (Minter Warming)'
      healthy = hasIntegrity || !this.electronMinter.lastError
    } else if (this.mode === 'external') {
      activeProvider = `External (${this.externalUrl})`
      healthy = !this.lastError
    } else if (this.mode === 'manual') {
      activeProvider = 'Manual Override'
      healthy = Boolean(this.manualToken)
    } else if (this.mode === 'disabled') {
      activeProvider = 'Disabled'
      healthy = false
    }

    return {
      mode: this.mode,
      healthy,
      activeProvider,
      hasIntegrityToken: hasIntegrity,
      expiresAt: hasIntegrity ? (this.electronMinter.expiresAt || null) : null,
      mintedCount: this.mintedCount,
      lastMintedAt: this.lastMintedAt,
      lastError: this.mode === 'disabled' ? null : (this.lastError ?? this.electronMinter.lastError)
    }
  }

  async testMint(videoId = 'dQw4w9WgXcQ'): Promise<{
    token: string
    source: string
    durationMs: number
  }> {
    const start = Date.now()
    const result = await this.resolveTokenForVideo(videoId, true)
    return {
      token: result.token ?? '',
      source: result.source,
      durationMs: Date.now() - start
    }
  }

  destroy(): void {
    this.electronMinter.destroy()
    this.tokenCache.clear()
  }
}

export const poTokenService = new PoTokenService()
