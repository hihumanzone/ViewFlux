import { ORIGIN, REFERER, USER_AGENT } from '../http'
import { rewriteDash, rewriteHls } from '../proxy'
import {
  StreamRegistry,
  type RefreshStreamOptions,
  type RefreshStreamResult
} from '../streamRegistry'
import { CLIENT, getClient, resetClient } from './client'
import { pruneMap } from './tokens'
import { poTokenService } from './pot'
import { emitPlayerDebugLog } from '../debugLogger'
import type { CachedManifest } from './types'
import type { VideoService } from './video'

const MANIFEST_TTL_MS = 3 * 60 * 1000
const LIVE_TTL_MS = 10 * 1000
const SESSION_RESET_COOLDOWN_MS = 30_000
// Keep VISIONOS primary for all VOD refreshes: live probes show ANDROID_VR,
// TV_SIMPLY, and IOS deterministically return HTTP 403 mid-video (~10 MB / ≤60s).
// ANDROID_VR is reserved solely as a last-resort fallback when VISIONOS cannot
// produce a playable manifest at all.
const CLIENT_PRIORITY = [CLIENT] as const
const FALLBACK_CLIENTS = ['ANDROID_VR'] as const
const LIVE_CLIENT_PRIORITY = [CLIENT, 'ANDROID'] as const

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
}

function encodeXmlEntities(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function isGoogleMediaHost(hostname: string): boolean {
  return (
    hostname === 'googlevideo.com' ||
    hostname.endsWith('.googlevideo.com') ||
    hostname === 'youtube.com' ||
    hostname.endsWith('.youtube.com')
  )
}

function collectFormatUrls(info: unknown): string[] {
  const sd = (
    info as {
      streaming_data?: {
        adaptive_formats?: { url?: string }[]
        formats?: { url?: string }[]
      }
    }
  )?.streaming_data
  if (!sd) return []
  const urls: string[] = []
  for (const list of [sd.adaptive_formats, sd.formats]) {
    if (!Array.isArray(list)) continue
    for (const f of list) {
      if (typeof f?.url === 'string' && f.url) urls.push(f.url)
    }
  }
  return urls
}

export class ManifestService {
  private readonly videoService: VideoService
  private readonly streamRegistry: StreamRegistry
  private readonly manifestCache = new Map<string, CachedManifest>()
  private readonly inFlight = new Map<string, { generation: number; promise: Promise<RefreshStreamResult & { xml: string | null }> }>()
  private readonly generations = new Map<string, number>()
  private readonly lastClientByVideo = new Map<string, string>()
  private lastSessionResetAt = 0
  private proxyBase = ''

  constructor(
    videoService: VideoService,
    streamRegistry: StreamRegistry = new StreamRegistry()
  ) {
    this.videoService = videoService
    this.streamRegistry = streamRegistry
  }

  setProxyBase(base: string): void {
    this.proxyBase = base
  }

  async getManifest(videoId: string, force = false): Promise<string | null> {
    const result = await this.resolveManifest(videoId, {
      force,
      reason: force ? 'manual-or-recovery-refresh' : 'initial-load'
    })
    return result.xml
  }

  async refreshStreamUrls(
    videoId: string,
    opts: RefreshStreamOptions = {}
  ): Promise<RefreshStreamResult> {
    const result = await this.resolveManifest(videoId, {
      force: opts.force ?? true,
      preferAlternateClient: opts.preferAlternateClient,
      reason: opts.reason ?? 'stream-url-refresh'
    })
    return {
      ok: result.ok,
      clientUsed: result.clientUsed,
      itags: result.itags,
      error: result.error
    }
  }

  private async resolveManifest(
    videoId: string,
    opts: { force?: boolean; preferAlternateClient?: boolean; reason?: string }
  ): Promise<RefreshStreamResult & { xml: string | null }> {
    const force = Boolean(opts.force)

    if (!force) {
      const existing = this.inFlight.get(videoId)
      if (existing) return existing.promise

      const cached = this.manifestCache.get(videoId)
      if (cached && Date.now() - cached.fetchedAt < cached.ttl) {
        this.manifestCache.delete(videoId)
        this.manifestCache.set(videoId, cached)
        const meta = this.streamRegistry.getMeta(videoId)
        return {
          ok: true,
          xml: cached.xml,
          clientUsed: this.lastClientByVideo.get(videoId) ?? meta?.lastClientUsed ?? null,
          itags: meta?.knownItags ?? []
        }
      }
    }

    // Monotonic per-video generation prevents a slower `force=false` request
    // from overwriting a newer `force=true` manifest inside `manifestCache`.
    const generation = (this.generations.get(videoId) ?? 0) + 1
    this.generations.set(videoId, generation)

    const promise = this.fetchManifestInternal(videoId, generation, opts)
    this.inFlight.set(videoId, { generation, promise })
    try {
      return await promise
    } finally {
      const current = this.inFlight.get(videoId)
      if (current && current.generation === generation) {
        this.inFlight.delete(videoId)
      }
    }
  }

  private buildClientOrder(_videoId: string, isLive: boolean, _preferAlternateClient?: boolean): string[] {
    // Do not rotate a healthy primary VISIONOS stream onto ANDROID_VR on
    // refresh — only fall back to FALLBACK_CLIENTS when VISIONOS itself fails
    // to yield a playable manifest.
    return isLive ? [...LIVE_CLIENT_PRIORITY] : [...CLIENT_PRIORITY]
  }

  private commitManifest(videoId: string, generation: number, xml: string, ttl: number, clientUsed: string): void {
    // Only cache if this call is still the latest generation for this videoId.
    if ((this.generations.get(videoId) ?? 0) !== generation) return
    this.lastClientByVideo.set(videoId, clientUsed)
    pruneMap(this.lastClientByVideo, 40)
    this.manifestCache.set(videoId, { xml, fetchedAt: Date.now(), ttl })
    pruneMap(this.manifestCache, 30)
  }

  private async fetchManifestInternal(
    videoId: string,
    generation: number,
    opts: { force?: boolean; preferAlternateClient?: boolean; reason?: string }
  ): Promise<RefreshStreamResult & { xml: string | null }> {
    const force = Boolean(opts.force)
    if (!this.proxyBase) {
      return { ok: false, xml: null, clientUsed: null, itags: [], error: 'proxyBase not initialized' }
    }

    if (force) {
      this.videoService.clearInfoCache(videoId)
      this.manifestCache.delete(videoId)
      const isAuthFailure = opts.reason === 'upstream-403' || opts.reason === 'upstream-410'
      const recentRefreshes = this.streamRegistry.getMeta(videoId)?.recentRefreshes ?? 0
      const now = Date.now()
      if (
        isAuthFailure &&
        recentRefreshes >= 2 &&
        now - this.lastSessionResetAt >= SESSION_RESET_COOLDOWN_MS
      ) {
        this.lastSessionResetAt = now
        emitPlayerDebugLog({
          level: 'warn',
          subsystem: 'MANIFEST',
          action: 'SESSION_RESET_403',
          message: `Repeated ${opts.reason} on video=${videoId} — rotating Innertube session to obtain fresh visitorData/grant`,
          trigger: opts.reason,
          data: { videoId, recentRefreshes }
        })
        await resetClient()
      }
    }

    const yt = await getClient()
    const poTokenInfo = await poTokenService.resolveTokenInfoForVideo(videoId)
    const poSuppressed = this.streamRegistry.isPoTokenSuppressed(videoId)
    // Only stamp authentic PO tokens onto MPD URLs so placeholder cold-start
    // tokens don't stick after the BotGuard minter finishes warming up, and
    // skip tokens when GVS already rejected `pot=` on this video.
    const poToken =
      !poSuppressed && poTokenInfo.source !== 'coldstart'
        ? (poTokenInfo.token ?? undefined)
        : undefined
    const primaryClients = this.buildClientOrder(videoId, false, opts.preferAlternateClient)
    const clientsToTry = [...primaryClients, ...FALLBACK_CLIENTS]

    emitPlayerDebugLog({
      level: 'info',
      subsystem: 'MANIFEST',
      action: 'MANIFEST_RESOLVE_START',
      message: `Resolving manifest for video=${videoId} (force=${force}, reason=${opts.reason ?? 'load'}, hasPoToken=${Boolean(poToken)}, poSource=${poTokenInfo.source})`,
      trigger: force ? 'Stream recovery / URL refresh request' : 'Initial video load',
      nextStep: `Attempting Innertube client priority: [${clientsToTry.join(', ')}]`,
      data: { videoId, force, clients: clientsToTry, hasPoToken: Boolean(poToken), poSource: poTokenInfo.source }
    })

    let lastError: string | undefined
    const triedClients = new Set<string>()
    let sawLive = false

    for (const client of clientsToTry) {
      const isFallbackClient = !primaryClients.includes(client)
      if (isFallbackClient) {
        emitPlayerDebugLog({
          level: 'warn',
          subsystem: 'MANIFEST',
          action: 'CLIENT_LAST_RESORT_FALLBACK',
          message: `Primary client did not yield a playable manifest; trying last-resort fallback client=${client}`,
          trigger: lastError ?? 'primary client unavailable',
          data: { videoId, client }
        })
      }
      triedClients.add(client)
      try {
        const cachedInfo = !force && client === CLIENT ? this.videoService.getCachedBasicInfo(videoId) : null
        emitPlayerDebugLog({
          level: 'debug',
          subsystem: 'MANIFEST',
          action: cachedInfo ? 'CLIENT_CACHE_REUSE' : 'CLIENT_ATTEMPT',
          message: cachedInfo
            ? `Reusing warm VideoService info for client=${client}`
            : `Querying Innertube basicInfo with client=${client}`,
          trigger: 'ManifestService client loop',
          data: { videoId, client, reusedWarmInfo: Boolean(cachedInfo) }
        })

        const info =
          cachedInfo ??
          (await yt.getBasicInfo(videoId, {
            client: client as typeof CLIENT,
            po_token: poToken
          }))
        if (info.playability_status?.status !== 'OK' || !info.streaming_data) {
          lastError = info.playability_status?.reason ?? `playability ${info.playability_status?.status ?? 'UNKNOWN'}`
          emitPlayerDebugLog({
            level: 'warn',
            subsystem: 'MANIFEST',
            action: 'CLIENT_PLAYABILITY_UNAVAILABLE',
            message: `Client ${client} returned playability status=${info.playability_status?.status ?? 'UNKNOWN'}`,
            trigger: 'yt.getBasicInfo playability check',
            nextStep: 'Falling back to next client profile',
            rawError: lastError,
            data: { status: info.playability_status?.status, client }
          })
          continue
        }

        const sd = info.streaming_data as unknown as {
          dash_manifest_url?: string
          hls_manifest_url?: string
        }
        const isLive = Boolean(info.basic_info?.is_live)
        if (isLive) sawLive = true

        if (isLive) {
          const candidates = [sd.hls_manifest_url, sd.dash_manifest_url].filter(
            (u): u is string => typeof u === 'string' && u.length > 0
          )
          for (const candidateUrl of candidates) {
            const xml = await this.fetchLiveManifest(candidateUrl, poToken, videoId, client)
            if (xml) {
              this.commitManifest(videoId, generation, xml, LIVE_TTL_MS, client)
              emitPlayerDebugLog({
                level: 'info',
                subsystem: 'MANIFEST',
                action: 'LIVE_MANIFEST_RESOLVED',
                message: `Live stream manifest resolved via client=${client} (length=${xml.length}B)`,
                data: { isLive: true, length: xml.length, client }
              })
              return { ok: true, xml, clientUsed: client, itags: [] }
            }
          }
          // Do NOT return null early here — continue trying remaining clients!
          lastError = `Live manifest unavailable on client=${client}`
          continue
        }

        // Register all extracted format URLs in StreamRegistry (preserving expire= timestamps)
        // so MediaProxy can swap expired URLs transparently without tearing down Shaka.
        const extractedUrls: string[] = []
        const xml = await info
          .toDash({
            url_transformer: (url: URL) => {
              if (poToken && !url.searchParams.has('pot')) {
                url.searchParams.set('pot', poToken)
              }
              const upstreamStr = url.toString()
              extractedUrls.push(upstreamStr)
              return new URL(
                `${this.proxyBase}/media?v=${encodeURIComponent(videoId)}&u=${encodeURIComponent(upstreamStr)}`
              )
            }
          })
          .catch(async (dashErr: unknown) => {
            lastError = (dashErr as Error)?.message ?? String(dashErr)
            emitPlayerDebugLog({
              level: 'warn',
              subsystem: 'MANIFEST',
              action: 'DASH_GENERATION_FAILED',
              message: `info.toDash() failed on client=${client}: ${lastError}`,
              trigger: 'info.toDash() error',
              nextStep: 'Attempting provided manifest fallback',
              rawError: (dashErr as Error)?.stack ?? String(dashErr)
            })
            const fallbackUrls = [sd.hls_manifest_url, sd.dash_manifest_url].filter(
              (u): u is string => typeof u === 'string' && u.length > 0
            )
            for (const candidateUrl of fallbackUrls) {
              const fb = await this.fetchLiveManifest(candidateUrl, poToken, videoId, client)
              if (fb) return fb
            }
            return null
          })

        if (xml) {
          // Put raw format URLs FIRST so `extractedUrls` (from `info.toDash()`,
          // which carry `cpn` and authentic `pot`) win per-itag inside StreamRegistry.
          const allUrls = [...collectFormatUrls(info), ...extractedUrls]
          const registeredItags =
            (this.generations.get(videoId) ?? 0) === generation
              ? this.streamRegistry.registerUrls(videoId, allUrls, { clientUsed: client })
              : []
          const ttl = isLive ? LIVE_TTL_MS : MANIFEST_TTL_MS
          this.commitManifest(videoId, generation, xml, ttl, client)
          emitPlayerDebugLog({
            level: 'info',
            subsystem: 'MANIFEST',
            action: 'DASH_MANIFEST_GENERATED',
            message: `Generated DASH MPD with client=${client} (length=${xml.length}B, itags=${registeredItags.length}, poToken=${Boolean(poToken)})`,
            trigger: 'info.toDash()',
            nextStep: 'Delivering MPD to Shaka player & registering URLs in StreamRegistry',
            data: { client, length: xml.length, itagCount: registeredItags.length, hasPoToken: Boolean(poToken) }
          })
          return { ok: true, xml, clientUsed: client, itags: registeredItags }
        }
      } catch (clientErr) {
        lastError = (clientErr as Error)?.message ?? String(clientErr)
        emitPlayerDebugLog({
          level: 'warn',
          subsystem: 'MANIFEST',
          action: 'CLIENT_FETCH_ERROR',
          message: `Client ${client} threw error: ${lastError}`,
          trigger: 'ManifestService client catch block',
          nextStep: 'Trying next client fallback',
          rawError: (clientErr as Error)?.stack ?? String(clientErr)
        })
      }
    }

    // If this was a live stream and standard clients failed, try any extra live client profile.
    if (sawLive) {
      for (const client of LIVE_CLIENT_PRIORITY) {
        if (triedClients.has(client)) continue
        try {
          const info = await yt.getBasicInfo(videoId, {
            client: client as typeof CLIENT,
            po_token: poToken
          })
          if (info.playability_status?.status !== 'OK' || !info.streaming_data) continue
          const sd = info.streaming_data as unknown as {
            dash_manifest_url?: string
            hls_manifest_url?: string
          }
          const candidates = [sd.hls_manifest_url, sd.dash_manifest_url].filter(
            (u): u is string => typeof u === 'string' && u.length > 0
          )
          for (const candidateUrl of candidates) {
            const xml = await this.fetchLiveManifest(candidateUrl, poToken, videoId, client)
            if (xml) {
              this.commitManifest(videoId, generation, xml, LIVE_TTL_MS, client)
              return { ok: true, xml, clientUsed: client, itags: [] }
            }
          }
        } catch (err) {
          lastError = (err as Error)?.message ?? String(err)
        }
      }
    }

    emitPlayerDebugLog({
      level: 'error',
      subsystem: 'MANIFEST',
      action: 'ALL_CLIENTS_EXHAUSTED',
      message: `Failed to resolve stream manifest for video=${videoId} across all clients`,
      trigger: 'ManifestService getManifest exhaustion',
      nextStep: 'Returning null (404 to Shaka player)',
      rawError: lastError
    })
    return { ok: false, xml: null, clientUsed: null, itags: [], error: lastError ?? 'all clients exhausted' }
  }

  private async fetchLiveManifest(
    manifestUrl: string,
    poToken?: string,
    videoId?: string,
    clientUsed?: string
  ): Promise<string | null> {
    let target = manifestUrl
    try {
      const decipher = (await getClient()).session.player
      if (decipher) target = (await decipher.decipher(manifestUrl)) ?? manifestUrl
    } catch {
      /* play undeciphered URL */
    }

    try {
      const u = new URL(target)
      if (poToken && !u.searchParams.has('pot')) {
        u.searchParams.set('pot', poToken)
      }
      target = u.toString()
    } catch {
      // keep target as is
    }

    try {
      const res = await fetch(target, {
        headers: {
          'User-Agent': USER_AGENT,
          Referer: REFERER,
          Origin: ORIGIN
        },
        signal: AbortSignal.timeout(12_000)
      })
      if (!res.ok) return null
      const body = await res.text()
      const trimmed = body.trimStart()
      const isHls = trimmed.startsWith('#EXTM3U')
      const isDash = /<MPD[\s>]/i.test(trimmed)
      // Never cache HTML captcha / error pages returned with HTTP 200.
      if (!isHls && !isDash) {
        emitPlayerDebugLog({
          level: 'warn',
          subsystem: 'MANIFEST',
          action: 'INVALID_MANIFEST_BODY',
          message: `Ignoring non-manifest HTTP 200 body for video=${videoId ?? 'unknown'}`,
          data: { preview: trimmed.slice(0, 80), clientUsed }
        })
        return null
      }
      if (!this.proxyBase) return body
      const targetUrl = new URL(target)
      if (isHls) {
        return rewriteHls(body, this.proxyBase, targetUrl, videoId)
      }
      try {
        return rewriteDash(body, this.proxyBase, targetUrl, videoId)
      } catch {
        // Fallback XML-safe URL wrapper
        return body.replace(/https:\/\/[^\s"'<>\]]+/g, (rawMatch) => {
          const decoded = decodeXmlEntities(rawMatch)
          try {
            const parsed = new URL(decoded)
            if (!isGoogleMediaHost(parsed.hostname)) return rawMatch
            if (poToken && !parsed.searchParams.has('pot')) {
              parsed.searchParams.set('pot', poToken)
            }
            const vQuery = videoId ? `&v=${encodeURIComponent(videoId)}` : ''
            return encodeXmlEntities(
              `${this.proxyBase}/media?u=${encodeURIComponent(parsed.toString())}${vQuery}`
            )
          } catch {
            return rawMatch
          }
        })
      }
    } catch {
      return null
    }
  }
}
