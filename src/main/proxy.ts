import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { Readable, Transform } from 'node:stream'
import { isAudioItagUrl } from '../shared/media'
import type { PlaybackLogEntry } from '../shared/types'
import { ORIGIN, REFERER, USER_AGENT } from './http'
import {
  IDLE_CHECK_INTERVAL_MS,
  LIVE_IDLE_TIMEOUT_MS,
  MAX_TRANSIENT_ATTEMPTS,
  STREAM_IDLE_TIMEOUT_MS,
  UPSTREAM_CONNECT_TIMEOUT_MS,
  classifyUpstreamStatus,
  computeBackoffMs,
  isLiveStreamPath,
  parseRangeRequest,
  parseRetryAfterMs,
  resolveRangeSlice,
  sleepAbortable
} from './proxyPolicy'
import {
  StreamRegistry,
  type RefreshStreamOptions,
  type RefreshStreamResult
} from './streamRegistry'

const ALLOWED_HOST_SUFFIXES = [
  'googlevideo.com',
  'youtube.com',
  'ytimg.com',
  'googleusercontent.com',
  'ggpht.com'
]

function isGoogleVideoHost(target: URL): boolean {
  return target.hostname === 'googlevideo.com' || target.hostname.endsWith('.googlevideo.com')
}

function isGoogleMediaHost(hostname: string): boolean {
  return (
    hostname === 'googlevideo.com' ||
    hostname.endsWith('.googlevideo.com') ||
    hostname === 'youtube.com' ||
    hostname.endsWith('.youtube.com')
  )
}

function isAllowed(target: URL, allowedTestHost?: string): boolean {
  if (allowedTestHost && target.protocol === 'http:' && target.hostname === allowedTestHost) {
    return true
  }
  if (target.protocol !== 'https:') return false
  return ALLOWED_HOST_SUFFIXES.some(
    (suffix) => target.hostname === suffix || target.hostname.endsWith(`.${suffix}`)
  )
}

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

const PASSTHROUGH_HEADERS = [
  'content-type',
  'content-length',
  'content-range',
  'accept-ranges'
]

const PLAYLIST_MAGIC = '#EXTM3U'

/** Bytes read ahead of the playlist decision — enough for any magic string. */
const SNIFF_LIMIT = 64

interface Sniffed {
  /** Full playlist text when the body really is HLS, otherwise null. */
  playlist: string | null
  /** Bytes already consumed from the body (replayed verbatim when binary). */
  prefix: Uint8Array
  /** Reader for whatever is left of the body. */
  reader: ReadableStreamDefaultReader<Uint8Array>
}

function isPlaylistPrefix(bytes: Uint8Array): boolean {
  let i = 0
  // RFC 8216 §4.1: a playlist starts with `#EXTM3U`, optionally behind a BOM.
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) i = 3
  while (
    i < bytes.length &&
    (bytes[i] === 0x20 || bytes[i] === 0x09 || bytes[i] === 0x0a || bytes[i] === 0x0d)
  ) {
    i++
  }
  if (i + PLAYLIST_MAGIC.length > bytes.length) return false
  for (let k = 0; k < PLAYLIST_MAGIC.length; k++) {
    if (bytes[i + k] !== PLAYLIST_MAGIC.charCodeAt(k)) return false
  }
  return true
}

/**
 * Consumes at most `SNIFF_LIMIT` bytes of an upstream body to decide whether it
 * is an HLS playlist. If it is, the rest of the body is drained as text;
 * otherwise the caller replays the prefix and streams the remainder untouched.
 */
async function sniffBody(body: ReadableStream<Uint8Array>): Promise<Sniffed> {
  const reader = body.getReader()
  try {
    const chunks: Uint8Array[] = []
    let size = 0
    while (size < SNIFF_LIMIT) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) {
        chunks.push(value)
        size += value.byteLength
      }
    }
    const prefix = Buffer.concat(
      chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength))
    )
    if (!isPlaylistPrefix(prefix)) return { playlist: null, prefix, reader }

    const decoder = new TextDecoder('utf-8')
    let text = decoder.decode(prefix, { stream: true })
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) text += decoder.decode(value, { stream: true })
    }
    return { playlist: text + decoder.decode(), prefix, reader }
  } catch (err) {
    void reader.cancel().catch(() => undefined)
    throw err
  }
}

/** Re-emits already-sniffed bytes followed by the rest of the body, unchanged. */
async function* replay(sniffed: Sniffed): AsyncGenerator<Buffer> {
  try {
    if (sniffed.prefix.byteLength > 0) yield Buffer.from(sniffed.prefix)
    for (;;) {
      const { done, value } = await sniffed.reader.read()
      if (done) break
      if (value) yield Buffer.from(value.buffer, value.byteOffset, value.byteLength)
    }
  } finally {
    void sniffed.reader.cancel().catch(() => undefined)
  }
}

/**
 * Slices an upstream stream to the requested byte range [start, end] when
 * upstream returns 200 OK (the full file) instead of honoring 206 Partial Content.
 */
export function createRangeSliceStream(start: number, end?: number): Transform {
  let bytesSeen = 0
  let ended = end !== undefined && end < start
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      if (ended) {
        callback()
        return
      }
      const chunkStart = bytesSeen
      const chunkEnd = bytesSeen + chunk.length - 1
      bytesSeen += chunk.length

      if (chunkEnd < start) {
        callback()
        return
      }
      if (end !== undefined && chunkStart > end) {
        ended = true
        this.push(null)
        callback()
        return
      }

      const sliceFrom = Math.max(0, start - chunkStart)
      const sliceTo =
        end !== undefined ? Math.min(chunk.length, end - chunkStart + 1) : chunk.length
      this.push(chunk.subarray(sliceFrom, sliceTo))

      if (end !== undefined && chunkEnd >= end) {
        ended = true
        this.push(null)
      }
      callback()
    }
  })
}

export type ProxyDebugLogEntry = Omit<PlaybackLogEntry, 'id' | 'timestamp' | 'isoTime'>

export interface MediaProxyTimeouts {
  connectTimeoutMs?: number
  idleTimeoutMs?: number
  liveIdleTimeoutMs?: number
  idleCheckIntervalMs?: number
  backoffBaseMs?: number
  backoffMaxMs?: number
}

export interface MediaProxyOptions {
  /** Returns a DASH/HLS manifest (already rewritten to proxy URLs) for a video. */
  getManifest: (videoId: string, force?: boolean) => Promise<string | null>
  /** Refreshes signed stream URLs in StreamRegistry without tearing down the player. */
  refreshStreamUrls?: (videoId: string, opts?: RefreshStreamOptions) => Promise<RefreshStreamResult>
  streamRegistry?: StreamRegistry
  getPoToken?: (videoId: string) => Promise<string | null>
  invalidatePoToken?: (videoId: string) => void
  getVisitorData?: () => string | null
  getCookies?: () => Promise<string | null>
  onDebugLog?: (entry: ProxyDebugLogEntry) => void
  timeouts?: MediaProxyTimeouts
  /**
   * Test-only override allowing HTTP loopback upstreams (must be `127.0.0.1`
   * when set). Never supplied in production.
   */
  allowedTestHost?: string
}

function attachCloseCleanup(_req: IncomingMessage, res: ServerResponse, cleanup: () => void): void {
  let cleaned = false
  const run = (): void => {
    if (cleaned) return
    cleaned = true
    cleanup()
  }
  res.once('close', () => {
    if (!res.writableEnded) run()
  })
}

/**
 * A minimal localhost reverse proxy for YouTube media. It exists for three reasons:
 *  1. googlevideo URLs are bound to a matching Origin/Referer/User-Agent — the proxy supplies them.
 *  2. HTTP Range requests must pass through unchanged to keep adaptive seeking fast.
 *  3. Only allow-listed YouTube domains can be requested, so the proxy can't be abused.
 */
export class MediaProxy {
  private readonly options: MediaProxyOptions
  private readonly registry: StreamRegistry
  private readonly allowedTestHost?: string
  private server: Server | null = null
  private startPromise: Promise<string> | null = null
  private port = 0

  constructor(options: MediaProxyOptions) {
    this.options = options
    this.registry = options.streamRegistry ?? new StreamRegistry()
    this.allowedTestHost =
      options.allowedTestHost === '127.0.0.1' ? options.allowedTestHost : undefined
  }

  get baseUrl(): string {
    return `http://127.0.0.1:${this.port}`
  }

  /** Wraps an upstream media URL so the renderer requests it through this proxy. */
  mediaUrl(target: string): string {
    return `${this.baseUrl}/media?u=${encodeURIComponent(target)}`
  }

  /** Proxied, VTT-converted URL for a YouTube timedtext caption track. */
  captionUrl(baseUrl: string, languageCode: string, targetLanguageCode?: string): string {
    const q = new URLSearchParams({ lang: languageCode, u: baseUrl })
    if (targetLanguageCode) q.set('tlang', targetLanguageCode)
    return `${this.baseUrl}/captions?${q.toString()}`
  }

  async start(): Promise<string> {
    if (this.server && this.port > 0) return this.baseUrl
    if (this.startPromise) return this.startPromise

    this.startPromise = new Promise<string>((resolve, reject) => {
      const server = createServer((req, res) => {
        this.handle(req, res).catch((err) => {
          console.error('[proxy] unhandled error', err)
          if (!res.headersSent) res.writeHead(502)
          res.end()
        })
      })
      server.once('error', (err) => {
        this.server = null
        this.port = 0
        this.startPromise = null
        reject(err)
      })
      server.listen(0, '127.0.0.1', () => {
        const address = server.address()
        if (address && typeof address === 'object') this.port = address.port
        this.server = server
        this.startPromise = null
        resolve(this.baseUrl)
      })
    })
    return this.startPromise
  }

  async stop(): Promise<void> {
    if (!this.server) return
    const server = this.server
    this.server = null
    // closeAllConnections drops keep-alive media streams immediately. Plain
    // close() waits for them and never resolves after video playback, which
    // leaves the main process (and its Singleton lock) alive after the window
    // closes — the next launch then exits silently with no window.
    try {
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections()
    } catch {
      // Older Node typings may miss this; fall through to close().
    }
    await new Promise<void>((resolve) => {
      const done = (): void => resolve()
      const timer = setTimeout(done, 1500)
      timer.unref?.()
      server.close(() => {
        clearTimeout(timer)
        done()
      })
    })
  }

  private setCors(res: ServerResponse): void {
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type, Authorization, X-Client-Data, Accept, If-Range, If-None-Match, If-Modified-Since')
    res.setHeader(
      'Access-Control-Expose-Headers',
      'Content-Range, Content-Length, Accept-Ranges, Date, ETag, X-ViewFlux-Healed, X-ViewFlux-Recovery'
    )
  }

  private debugLog(entry: ProxyDebugLogEntry): void {
    this.options.onDebugLog?.(entry)
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    this.setCors(res)

    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD, OPTIONS' })
      res.end('method not allowed')
      return
    }

    let url: URL
    try {
      url = new URL(req.url ?? '/', this.baseUrl)
    } catch {
      res.writeHead(400)
      res.end('invalid request url')
      return
    }

    if (url.pathname === '/manifest') {
      const videoId = url.searchParams.get('id')
      if (!videoId) {
        res.writeHead(400)
        res.end('missing id')
        return
      }
      const manifest = await this.options.getManifest(videoId, url.searchParams.get('refresh') === '1')
      if (!manifest) {
        res.writeHead(404)
        res.end('manifest unavailable')
        return
      }
      // Live streams served from YouTube's HLS playlist come back as m3u8;
      // everything else is a DASH MPD.
      const isHls = manifest.trimStart().startsWith('#EXTM3U')
      res.writeHead(200, {
        'Content-Type': isHls ? 'application/vnd.apple.mpegurl' : 'application/dash+xml',
        'Cache-Control': 'no-store'
      })
      if (req.method === 'HEAD') {
        res.end()
        return
      }
      res.end(manifest)
      return
    }

    if (url.pathname === '/captions') {
      await this.handleCaptions(req, url, res)
      return
    }

    if (
      url.pathname === '/media' ||
      url.pathname === '/media.ts' ||
      url.pathname === '/media.aac' ||
      url.pathname === '/media.m3u8'
    ) {
      await this.handleMedia(req, url, res)
      return
    }

    res.writeHead(404)
    res.end('not found')
  }

  private async handleMedia(
    req: IncomingMessage,
    url: URL,
    res: ServerResponse
  ): Promise<void> {
    const raw = url.searchParams.get('u')
    if (!raw) {
      res.writeHead(400)
      res.end('missing u')
      return
    }
    let target: URL
    try {
      target = new URL(raw)
    } catch {
      res.writeHead(400)
      res.end('invalid url')
      return
    }
    if (!isAllowed(target, this.allowedTestHost)) {
      res.writeHead(403)
      res.end('host not allowed')
      return
    }

    const headers: Record<string, string> = {
      'User-Agent': USER_AGENT,
      Referer: REFERER,
      Origin: ORIGIN,
      'Accept-Encoding': 'identity'
    }
    if (req.headers.range) headers.Range = req.headers.range

    const itag = target.searchParams.get('itag') ?? 'unknown'
    const requestedRange = (req.headers.range as string) ?? 'full'
    const canonicalVideoId = url.searchParams.get('v') || target.searchParams.get('id') || ''
    const isLiveHint = isLiveStreamPath(target) || url.searchParams.get('live') === '1'
    const connectTimeoutMs = this.options.timeouts?.connectTimeoutMs ?? UPSTREAM_CONNECT_TIMEOUT_MS
    const idleTimeoutMs = isLiveHint
      ? (this.options.timeouts?.liveIdleTimeoutMs ?? LIVE_IDLE_TIMEOUT_MS)
      : (this.options.timeouts?.idleTimeoutMs ?? STREAM_IDLE_TIMEOUT_MS)
    const idleCheckIntervalMs = this.options.timeouts?.idleCheckIntervalMs ?? IDLE_CHECK_INTERVAL_MS
    const backoffBaseMs = this.options.timeouts?.backoffBaseMs ?? 400
    const backoffMaxMs = this.options.timeouts?.backoffMaxMs ?? 6_000

    this.debugLog({
      level: 'debug',
      subsystem: 'PROXY',
      action: 'PROXY_MEDIA_REQUEST',
      message: `GET /media (itag=${itag}, video=${canonicalVideoId || 'none'}, Range: ${requestedRange})`,
      trigger: 'Shaka/HTML5 video range request to localhost proxy',
      data: {
        host: target.host,
        itag,
        range: requestedRange,
        pathname: target.pathname,
        videoId: canonicalVideoId || null
      }
    })

    const controller = new AbortController()
    let clientClosed = false
    res.once('close', () => {
      if (!res.writableEnded) {
        clientClosed = true
        controller.abort()
      }
    })

    let currentTarget = target
    let healedReason: string | null = null

    // OuterTune-style expiry-aware URL resolution: if a fresher signed URL is
    // already registered for (videoId, itag), swap transparently before hitting CDN.
    if (canonicalVideoId) {
      const resolved = this.registry.resolveFreshUrl(canonicalVideoId, currentTarget.toString())
      if (resolved.replaced) {
        try {
          currentTarget = new URL(resolved.url)
          healedReason = 'url-cached-refresh'
          this.debugLog({
            level: 'info',
            subsystem: 'PROXY',
            action: 'TRANSPARENT_HEAL',
            message: `Swapped stale URL for fresh cached URL (itag=${itag}, video=${canonicalVideoId})`,
            trigger: 'StreamRegistry proactive cache hit',
            nextStep: 'Forwarding Range request directly to fresh CDN URL'
          })
        } catch {
          /* keep original URL */
        }
      }
      if (resolved.expiringSoon && this.options.refreshStreamUrls) {
        // Fire-and-forget proactive refresh before current signed URL hits 403.
        const refreshFn = this.options.refreshStreamUrls
        void this.registry
          .refreshCoalesced(canonicalVideoId, refreshFn, {
            reason: 'expiring-soon'
          })
          .then((result) => {
            if (result.skippedReason === 'coalesced' || result.skippedReason === 'cooldown') return
            this.debugLog({
              level: result.ok ? 'info' : 'warn',
              subsystem: 'PROXY',
              action: result.ok ? 'PROACTIVE_URL_REFRESH_OK' : 'PROACTIVE_URL_REFRESH_FAIL',
              message: result.ok
                ? `Proactively refreshed stream URLs before expiry (video=${canonicalVideoId}, client=${result.clientUsed ?? 'unknown'})`
                : `Proactive URL refresh skipped/failed: ${result.error ?? result.skippedReason ?? 'unknown'}`,
              trigger: 'Signed URL nearing expiration (< 5m remaining)',
              data: { videoId: canonicalVideoId, clientUsed: result.clientUsed, itags: result.itags.length }
            })
          })
      }
    }

    // Ensure googlevideo requests carry a PO token if one is available
    const attachPoTokenIfNeeded = async (u: URL, forceFetch = false): Promise<URL> => {
      if (
        !canonicalVideoId ||
        !this.options.getPoToken ||
        (!isGoogleVideoHost(u) && !this.allowedTestHost)
      ) {
        return u
      }
      if (!forceFetch && u.searchParams.has('pot')) return u
      try {
        const token = await this.options.getPoToken(canonicalVideoId)
        if (token) {
          const nextUrl = new URL(u.toString())
          nextUrl.searchParams.set('pot', token)
          return nextUrl
        }
      } catch {
        // Fall through without pot
      }
      return u
    }

    currentTarget = await attachPoTokenIfNeeded(currentTarget)

    let upstream: Response | null = null
    let lastStatus = 0
    let poRefreshTried = false
    let urlRefreshTried = false
    let transientAttempts = 0
    let rateLimitAttempts = 0
    let disallowedRedirect = false
    let manifestChanged = false

    const maxLoopIterations = 6
    for (let iter = 0; iter < maxLoopIterations; iter++) {
      if (clientClosed) return

      // Connect/header timeout ONLY: cleared immediately once response headers
      // arrive so slow-but-progressing downloads are never aborted prematurely.
      const connectController = new AbortController()
      const connectTimer = setTimeout(() => {
        connectController.abort(new Error(`upstream connect timeout after ${connectTimeoutMs}ms`))
      }, connectTimeoutMs)
      connectTimer.unref?.()
      const attemptSignal = AbortSignal.any([controller.signal, connectController.signal])

      try {
        let resp = await fetch(currentTarget, {
          headers,
          redirect: 'manual',
          signal: attemptSignal
        })
        lastStatus = resp.status

        // Explicitly follow redirects so Range and other headers are never dropped by fetch
        let redirects = 0
        while (resp.status >= 300 && resp.status < 400 && redirects < 5) {
          redirects++
          const location = resp.headers.get('location')
          if (!location) break
          let nextUrl: URL
          try {
            nextUrl = new URL(location, currentTarget)
          } catch {
            break
          }
          if (!isAllowed(nextUrl, this.allowedTestHost)) {
            await resp.body?.cancel().catch(() => undefined)
            disallowedRedirect = true
            break
          }
          await resp.body?.cancel().catch(() => undefined)
          currentTarget = nextUrl
          resp = await fetch(currentTarget, {
            headers,
            redirect: 'manual',
            signal: attemptSignal
          })
          lastStatus = resp.status
        }

        // Headers received — disarm connect timeout so the streaming body can
        // trickle as slowly as needed as long as bytes keep arriving.
        clearTimeout(connectTimer)

        if (disallowedRedirect) {
          this.debugLog({
            level: 'warn',
            subsystem: 'PROXY',
            action: 'REDIRECT_BLOCKED',
            message: `Blocked redirect to disallowed host for itag=${itag}`,
            trigger: 'MediaProxy redirect allowlist check',
            nextStep: 'Returning HTTP 403'
          })
          if (!res.headersSent && !clientClosed) {
            res.writeHead(403, { 'Cache-Control': 'no-store' })
            res.end('redirect host not allowed')
          }
          return
        }

        const statusClass = classifyUpstreamStatus(resp.status)

        if (statusClass === 'ok') {
          upstream = resp
          break
        }

        if (statusClass === 'auth_or_expired' && !clientClosed) {
          // Stage A: Rate-limited PO token invalidation + refresh (cheap fix first).
          const canTryPo =
            !poRefreshTried &&
            Boolean(canonicalVideoId) &&
            Boolean(this.options.getPoToken) &&
            (isGoogleVideoHost(currentTarget) || Boolean(this.allowedTestHost))

          if (canTryPo) {
            poRefreshTried = true
            const claimed = this.registry.tryClaimPoRefresh(canonicalVideoId)
            const prevPot = currentTarget.searchParams.get('pot')
            if (claimed) {
              this.options.invalidatePoToken?.(canonicalVideoId)
            }
            const freshToken = await this.options.getPoToken!(canonicalVideoId).catch(() => null)
            if (freshToken && freshToken !== prevPot) {
              const nextUrl = new URL(currentTarget.toString())
              nextUrl.searchParams.set('pot', freshToken)
              currentTarget = nextUrl
              healedReason = 'po-token-refreshed'
              this.debugLog({
                level: 'warn',
                subsystem: 'PROXY',
                action: 'UPSTREAM_403_PO_RECOVERY',
                message: `HTTP ${resp.status} for itag=${itag} (video=${canonicalVideoId}). Retrying Range with refreshed PO token.`,
                trigger: `Upstream HTTP ${resp.status}`,
                nextStep: 'Retrying exact Range request with fresh PO token'
              })
              await resp.body?.cancel().catch(() => undefined)
              continue
            }
          }

          // Stage B: SmartTube / OuterTune lesson — never hammer a dead signed URL!
          // Refresh the manifest once (coalesced across parallel audio/video requests),
          // swap to the fresh URL for this (videoId, itag), and retry exact Range.
          if (!urlRefreshTried && canonicalVideoId && this.options.refreshStreamUrls) {
            urlRefreshTried = true
            this.registry.markUrlDead(canonicalVideoId, currentTarget.toString())
            this.debugLog({
              level: 'warn',
              subsystem: 'PROXY',
              action: 'UPSTREAM_403_URL_RECOVERY',
              message: `HTTP ${resp.status} persisted for itag=${itag} (video=${canonicalVideoId}). Refreshing signed stream URLs in background.`,
              trigger: `Upstream HTTP ${resp.status} (signed URL likely expired)`,
              nextStep: 'Running coalesced refreshStreamUrls and swapping to fresh URL for same itag'
            })
            const refreshRes = await this.registry.refreshCoalesced(
              canonicalVideoId,
              this.options.refreshStreamUrls,
              {
                force: true,
                bypassCooldown: true,
                preferAlternateClient: true,
                reason: `upstream-${resp.status}`
              }
            )

            const fresh = this.registry.resolveFreshUrl(canonicalVideoId, currentTarget.toString())
            if (fresh.replaced) {
              try {
                currentTarget = await attachPoTokenIfNeeded(new URL(fresh.url))
                healedReason = 'url-refreshed'
                await resp.body?.cancel().catch(() => undefined)
                continue
              } catch {
                /* fall through */
              }
            }

            if (refreshRes.ok && itag !== 'unknown' && !this.registry.hasItag(canonicalVideoId, itag)) {
              // Refreshed manifest succeeded on an alternate client that lacks this itag.
              // Signal Shaka so it cleanly reloads the new manifest preserving resumeAt.
              manifestChanged = true
              await resp.body?.cancel().catch(() => undefined)
              break
            }

            if (refreshRes.skippedReason === 'circuit_open') {
              this.debugLog({
                level: 'error',
                subsystem: 'PROXY',
                action: 'REFRESH_CIRCUIT_OPEN',
                message: refreshRes.error ?? 'Stream refresh circuit breaker open',
                trigger: `Repeated HTTP ${resp.status}`,
                nextStep: 'Returning upstream error cleanly to prevent infinite retry loop'
              })
            }
          }

          upstream = resp
          break
        }

        if (statusClass === 'not_found' && !clientClosed) {
          // Live/rotated VOD URLs occasionally 404 right as they expire: allow
          // at most 1 URL refresh, then fail fast without retrying blindly.
          if (!urlRefreshTried && canonicalVideoId && this.options.refreshStreamUrls) {
            urlRefreshTried = true
            this.registry.markUrlDead(canonicalVideoId, currentTarget.toString())
            const refreshRes = await this.registry.refreshCoalesced(
              canonicalVideoId,
              this.options.refreshStreamUrls,
              {
                force: true,
                bypassCooldown: true,
                preferAlternateClient: true,
                reason: 'upstream-404'
              }
            )
            const fresh = this.registry.resolveFreshUrl(canonicalVideoId, currentTarget.toString())
            if (fresh.replaced) {
              try {
                currentTarget = await attachPoTokenIfNeeded(new URL(fresh.url))
                healedReason = 'url-refreshed'
                await resp.body?.cancel().catch(() => undefined)
                continue
              } catch {
                /* fall through */
              }
            }
            if (refreshRes.ok && itag !== 'unknown' && !this.registry.hasItag(canonicalVideoId, itag)) {
              manifestChanged = true
              await resp.body?.cancel().catch(() => undefined)
              break
            }
          }
          upstream = resp
          break
        }

        if (statusClass === 'rate_limited' && rateLimitAttempts < 2 && !clientClosed) {
          rateLimitAttempts++
          const retryAfterMs = parseRetryAfterMs(resp.headers.get('retry-after'))
          const delayMs =
            retryAfterMs ?? computeBackoffMs(rateLimitAttempts - 1, backoffBaseMs * 2, backoffMaxMs)
          await resp.body?.cancel().catch(() => undefined)
          this.debugLog({
            level: 'warn',
            subsystem: 'PROXY',
            action: 'UPSTREAM_429_BACKOFF',
            message: `Rate-limited (HTTP 429) for itag=${itag}. Backing off ${delayMs}ms (attempt ${rateLimitAttempts}/2).`,
            trigger: 'Upstream HTTP 429',
            nextStep: 'Retrying Range request after Retry-After / jittered backoff'
          })
          const ok = await sleepAbortable(delayMs, controller.signal)
          if (!ok) return
          continue
        }

        if (statusClass === 'transient' && transientAttempts < MAX_TRANSIENT_ATTEMPTS - 1 && !clientClosed) {
          transientAttempts++
          const retryAfterMs = parseRetryAfterMs(resp.headers.get('retry-after'))
          const delayMs =
            retryAfterMs ?? computeBackoffMs(transientAttempts - 1, backoffBaseMs, backoffMaxMs)
          await resp.body?.cancel().catch(() => undefined)
          const ok = await sleepAbortable(delayMs, controller.signal)
          if (!ok) return
          continue
        }

        upstream = resp
        break
      } catch (err) {
        clearTimeout(connectTimer)
        if (clientClosed || controller.signal.aborted) return
        if (transientAttempts < MAX_TRANSIENT_ATTEMPTS - 1) {
          transientAttempts++
          const delayMs = computeBackoffMs(transientAttempts - 1, backoffBaseMs, backoffMaxMs)
          const ok = await sleepAbortable(delayMs, controller.signal)
          if (!ok) return
          continue
        }
        console.error('[proxy] upstream media fetch failed', err)
        break
      }
    }

    if (manifestChanged) {
      this.debugLog({
        level: 'warn',
        subsystem: 'PROXY',
        action: 'MANIFEST_CHANGED_SIGNAL',
        message: `Refreshed stream no longer includes itag=${itag}; signaling Shaka to reload manifest`,
        trigger: 'Client fallback changed available representations',
        nextStep: 'Returning 409 with X-ViewFlux-Recovery: manifest-changed'
      })
      if (!res.headersSent && !clientClosed) {
        res.writeHead(409, {
          'Cache-Control': 'no-store',
          'X-ViewFlux-Recovery': 'manifest-changed'
        })
        res.end('manifest changed after stream refresh')
      }
      return
    }

    if (!upstream) {
      this.debugLog({
        level: 'error',
        subsystem: 'PROXY',
        action: 'UPSTREAM_FETCH_FAILED',
        message: `Upstream fetch failed for itag=${itag} (lastStatus: ${lastStatus})`,
        trigger: 'MediaProxy fetch loop exhausted',
        nextStep: 'Responding with HTTP 502 to Shaka player',
        rawError: `Upstream unavailable (status ${lastStatus})`,
        data: { itag, lastStatus, host: target.host }
      })
      if (!res.headersSent && !clientClosed) {
        res.writeHead(502, { 'Cache-Control': 'no-store' })
        res.end(`upstream unavailable (status ${lastStatus})`)
      }
      return
    }

    if (healedReason) {
      res.setHeader('X-ViewFlux-Healed', healedReason)
      this.debugLog({
        level: 'info',
        subsystem: 'PROXY',
        action: 'TRANSPARENT_HEAL_SUCCESS',
        message: `Transparently healed itag=${itag} via ${healedReason} (HTTP ${upstream.status})`,
        trigger: healedReason,
        nextStep: 'Serving recovered bytes directly to Shaka without player teardown',
        data: { itag, healedReason, status: upstream.status }
      })
    }

    const isErr = upstream.status >= 400
    this.debugLog({
      level: isErr ? 'warn' : 'debug',
      subsystem: 'PROXY',
      action: isErr ? 'UPSTREAM_HTTP_ERROR' : 'UPSTREAM_RESPONSE',
      message: `Upstream responded with HTTP ${upstream.status} for itag=${itag}`,
      trigger: 'fetch to media upstream',
      nextStep: isErr ? 'Returning upstream status to player' : 'Streaming response body to player',
      rawError: isErr ? `HTTP ${upstream.status} ${upstream.statusText}` : undefined,
      data: {
        status: upstream.status,
        itag,
        contentLength: upstream.headers.get('content-length'),
        contentRange: upstream.headers.get('content-range')
      }
    })

    if (req.method === 'HEAD' || !upstream.body) {
      for (const name of PASSTHROUGH_HEADERS) {
        const value = upstream.headers.get(name)
        if (value) res.setHeader(name, value)
      }
      res.setHeader('cache-control', 'no-cache, no-store, must-revalidate')
      res.setHeader('vary', 'Range, Origin')
      if (upstream.body) {
        void upstream.body.cancel().catch(() => undefined)
      }
      res.writeHead(upstream.status)
      res.end()
      return
    }

    // Never decide "this is a playlist" from the URL alone: YouTube serves
    // live MPEG-TS *segments* from `/api/manifest/playlist/index.m3u8/sq/...`,
    // so a path heuristic text-decodes binary media and hands the player
    // corrupted bytes (Shaka stalls with no error). Suspected playlists are
    // therefore confirmed by their own `#EXTM3U` magic (RFC 8216 §4.1) before
    // a single byte is reinterpreted; everything else streams through verbatim.
    const isSegment =
      url.pathname.endsWith('.ts') ||
      url.pathname.endsWith('.aac') ||
      target.pathname.includes('/sq/') ||
      target.pathname.includes('/file/seg.ts') ||
      target.pathname.includes('/seg.ts') ||
      target.pathname.includes('/govp/') ||
      target.pathname.includes('/goap/')

    const contentType = upstream.headers.get('content-type') ?? ''
    const maybePlaylist =
      !isSegment &&
      (url.pathname === '/media.m3u8' ||
        contentType.includes('mpegurl') ||
        target.pathname.endsWith('.m3u8') ||
        target.pathname.includes('/playlist/') ||
        target.pathname.includes('/hls_playlist/'))

    let sniffed: Sniffed | null = null
    if (upstream.status === 200 && maybePlaylist) {
      try {
        sniffed = await sniffBody(upstream.body)
        if (sniffed.playlist !== null) {
          const rewritten = rewriteHls(
            sniffed.playlist,
            this.baseUrl,
            target,
            canonicalVideoId || undefined
          )
          const buffer = Buffer.from(rewritten, 'utf-8')
          res.setHeader('content-type', 'application/vnd.apple.mpegurl')
          res.setHeader('content-length', String(buffer.byteLength))
          res.setHeader('cache-control', 'no-cache, no-store, must-revalidate')
          res.writeHead(upstream.status)
          res.end(buffer)
          return
        }
      } catch (err) {
        const aborted =
          clientClosed ||
          (err instanceof DOMException && err.name === 'AbortError') ||
          (err as { name?: string })?.name === 'AbortError'
        if (!aborted) {
          console.error('[proxy] failed to process HLS playlist', err)
        }
        if (!res.headersSent && !clientClosed) {
          res.writeHead(502, { 'Cache-Control': 'no-store' })
          res.end('hls processing error')
        }
        return
      }
    }

    const isAac =
      url.pathname.endsWith('.aac') ||
      (!url.pathname.endsWith('.ts') &&
        (target.pathname.includes('/goap/') ||
          (isAudioItagUrl(target.href) &&
            (target.pathname.includes('/sq/') || target.pathname.includes('/file/seg.')))))

    const isTsSegment =
      url.pathname.endsWith('.ts') ||
      (!isAac &&
        (target.pathname.endsWith('.ts') ||
          target.pathname.includes('/seg.ts') ||
          target.pathname.includes('/govp/') ||
          (target.pathname.includes('/sq/') && !isAudioItagUrl(target.href))))

    const parsedRange = parseRangeRequest(req.headers.range)
    const contentEncoding = (upstream.headers.get('content-encoding') ?? '').toLowerCase()
    const isDecompressed = contentEncoding !== '' && contentEncoding !== 'identity'
    const upstreamTotalStr = !isDecompressed ? upstream.headers.get('content-length') : null
    const parsedTotal = upstreamTotalStr ? Number.parseInt(upstreamTotalStr, 10) : undefined
    const totalSize = parsedTotal !== undefined && Number.isFinite(parsedTotal) ? parsedTotal : undefined

    let shouldSlice = false
    let sliceBounds: { start: number; end?: number } | null = null
    let outStatus = upstream.status

    if (upstream.status === 200 && parsedRange !== null) {
      const resolved = resolveRangeSlice(parsedRange, totalSize)
      if (resolved === 'unsatisfiable') {
        void upstream.body.cancel().catch(() => undefined)
        res.writeHead(416, {
          'Content-Range': `bytes */${totalSize ?? '*'}`,
          'Cache-Control': 'no-store'
        })
        res.end()
        return
      }
      shouldSlice = true
      outStatus = 206
      for (const name of PASSTHROUGH_HEADERS) {
        if (name === 'content-length' || name === 'content-range') continue
        const value = upstream.headers.get(name)
        if (value) res.setHeader(name, value)
      }
      if (resolved === 'unknown_total') {
        const start = parsedRange.kind === 'bounds' ? parsedRange.start : 0
        const end = parsedRange.kind === 'bounds' ? parsedRange.end : undefined
        sliceBounds = { start, end }
        res.setHeader(
          'content-range',
          end !== undefined ? `bytes ${start}-${end}/*` : `bytes ${start}-*/*`
        )
        if (end !== undefined) {
          res.setHeader('content-length', String(end - start + 1))
        }
      } else {
        sliceBounds = { start: resolved.start, end: resolved.end }
        res.setHeader('content-length', String(resolved.contentLength))
        res.setHeader('content-range', `bytes ${resolved.start}-${resolved.end}/${totalSize}`)
      }
    } else {
      for (const name of PASSTHROUGH_HEADERS) {
        if (isDecompressed && name === 'content-length') continue
        const value = upstream.headers.get(name)
        if (value) res.setHeader(name, value)
      }
    }

    res.setHeader('cache-control', 'no-cache, no-store, must-revalidate')
    res.setHeader('pragma', 'no-cache')
    res.setHeader('vary', 'Range, Origin')
    if (!isErr && !isLiveHint) {
      res.setHeader('accept-ranges', 'bytes')
    }

    const existingCt = String(res.getHeader('content-type') ?? '').split(';')[0].trim().toLowerCase()
    if (isAac && (!existingCt || existingCt === 'application/octet-stream')) {
      res.setHeader('content-type', 'audio/aac')
    } else if (isTsSegment && (!existingCt || existingCt === 'application/octet-stream')) {
      res.setHeader('content-type', 'video/mp2t')
    }
    res.writeHead(outStatus)

    // `sniffed.prefix` holds bytes already pulled off the wire; replay them in
    // front of the rest of the body so the response stays byte-identical.
    const stream = sniffed
      ? Readable.from(replay(sniffed))
      : Readable.fromWeb(upstream.body as unknown as import('stream/web').ReadableStream)

    // Progress-aware idle detector: single interval checking last byte timestamp
    // instead of allocating a new timer on every chunk. Also pauses while the
    // response socket is under backpressure (`res.writableNeedDrain`), so a full
    // browser buffer never triggers a false stall disconnect.
    let lastActivityAt = Date.now()
    let idleTimer: NodeJS.Timeout | null = setInterval(() => {
      if (res.writableNeedDrain) {
        lastActivityAt = Date.now()
        return
      }
      const stalledMs = Date.now() - lastActivityAt
      if (stalledMs < idleTimeoutMs) return
      clearIdleTimer()
      this.debugLog({
        level: 'error',
        subsystem: 'PROXY',
        action: 'STREAM_IDLE_TIMEOUT',
        message: `Upstream media body sent 0 bytes for ${(stalledMs / 1000).toFixed(1)}s (itag=${itag}). Terminating stalled socket.`,
        trigger: `MediaProxy progress-aware idle monitor (${idleTimeoutMs}ms)`,
        nextStep: 'Socket destroyed; Shaka/recovery will retry cleanly'
      })
      console.warn(
        `[proxy] upstream media body stalled (${idleTimeoutMs}ms with no bytes), terminating connection`
      )
      stream.destroy(new Error('upstream body timeout'))
      res.destroy()
    }, idleCheckIntervalMs)
    idleTimer.unref?.()

    const clearIdleTimer = (): void => {
      if (idleTimer) {
        clearInterval(idleTimer)
        idleTimer = null
      }
    }

    stream.on('data', () => {
      lastActivityAt = Date.now()
    })
    stream.on('end', clearIdleTimer)
    stream.on('close', clearIdleTimer)
    stream.on('error', () => {
      clearIdleTimer()
      res.destroy()
    })

    if (shouldSlice && sliceBounds) {
      const sliceStream = createRangeSliceStream(sliceBounds.start, sliceBounds.end)
      sliceStream.on('error', () => {
        clearIdleTimer()
        res.destroy()
      })
      sliceStream.on('end', () => {
        clearIdleTimer()
        stream.destroy()
      })
      stream.pipe(sliceStream).pipe(res)
      attachCloseCleanup(req, res, () => {
        clearIdleTimer()
        stream.destroy()
        sliceStream.destroy()
      })
    } else {
      stream.pipe(res)
      attachCloseCleanup(req, res, () => {
        clearIdleTimer()
        stream.destroy()
      })
    }
  }

  private async handleCaptions(
    req: IncomingMessage,
    url: URL,
    res: ServerResponse
  ): Promise<void> {
    const raw = url.searchParams.get('u')
    const lang = url.searchParams.get('lang') ?? 'en'
    const tlang = url.searchParams.get('tlang')
    if (!raw) {
      res.writeHead(400)
      res.end('missing u')
      return
    }
    let target: URL
    try {
      target = new URL(raw)
    } catch {
      res.writeHead(400)
      res.end('invalid url')
      return
    }
    if (!isAllowed(target)) {
      res.writeHead(403)
      res.end('host not allowed')
      return
    }
    const cacheKey = `${target.toString()}_tlang=${tlang ?? ''}`
    const cachedVtt = getCachedTranslation(cacheKey)
    if (cachedVtt) {
      res.writeHead(200, {
        'Content-Type': 'text/vtt; charset=utf-8',
        'Cache-Control': 'no-store'
      })
      if (req.method === 'HEAD') {
        res.end()
        return
      }
      res.end(cachedVtt)
      return
    }

    target.searchParams.set('fmt', 'json3')

    try {
      const headers: Record<string, string> = {
        'User-Agent': USER_AGENT,
        Referer: REFERER,
        Origin: ORIGIN,
        'Accept-Encoding': 'identity'
      }

      const visitorData = this.options.getVisitorData?.()
      if (visitorData) {
        headers['X-Goog-Visitor-Id'] = visitorData
      }

      if (this.options.getCookies) {
        try {
          const cookieHeader = await this.options.getCookies()
          if (cookieHeader) {
            headers['Cookie'] = cookieHeader
          }
        } catch {
          /* ignore cookie lookup failure */
        }
      }

      const upstream = await fetch(target, {
        headers,
        redirect: 'follow',
        signal: AbortSignal.timeout(10_000)
      })
      if (!upstream.ok) {
        res.writeHead(404)
        res.end('captions unavailable')
        return
      }
      let json = (await upstream.json()) as CaptionJson
      if (tlang) {
        json = await translateCaptionJson(json, tlang)
      }
      const vtt = json3ToVtt(json)
      setCachedTranslation(cacheKey, vtt)
      res.writeHead(200, { 'Content-Type': 'text/vtt; charset=utf-8', 'Cache-Control': 'no-store' })
      if (req.method === 'HEAD') {
        res.end()
        return
      }
      res.end(vtt)
    } catch (err) {
      console.error('[proxy] caption fetch failed', err)
      res.writeHead(502)
      res.end('caption error')
    }
    void lang
  }
}

interface CaptionJson {
  events?: {
    tStartMs?: number
    dDurationMs?: number
    segs?: { utf8?: string }[]
  }[]
}

const captionTranslationCache = new Map<string, string>()
const MAX_TRANSLATION_CACHE_SIZE = 200
const MAX_TRANSLATION_CACHE_CHARS = 8 * 1024 * 1024
let captionTranslationCacheChars = 0

function getCachedTranslation(key: string): string | undefined {
  const hit = captionTranslationCache.get(key)
  if (hit !== undefined) {
    // Refresh recency for true LRU eviction
    captionTranslationCache.delete(key)
    captionTranslationCache.set(key, hit)
  }
  return hit
}

function setCachedTranslation(key: string, vtt: string): void {
  const existing = captionTranslationCache.get(key)
  if (existing !== undefined) {
    captionTranslationCacheChars -= existing.length
    captionTranslationCache.delete(key)
  }
  while (
    captionTranslationCache.size > 0 &&
    (captionTranslationCache.size >= MAX_TRANSLATION_CACHE_SIZE ||
      captionTranslationCacheChars + vtt.length > MAX_TRANSLATION_CACHE_CHARS)
  ) {
    const oldestKey = captionTranslationCache.keys().next().value
    if (!oldestKey) break
    const oldestVal = captionTranslationCache.get(oldestKey)
    captionTranslationCacheChars -= oldestVal?.length ?? 0
    captionTranslationCache.delete(oldestKey)
  }
  captionTranslationCache.set(key, vtt)
  captionTranslationCacheChars += vtt.length
}

async function fetchTranslatedBatch(combined: string, targetLang: string): Promise<string[]> {
  const encodedTarget = encodeURIComponent(targetLang)
  const encodedQuery = encodeURIComponent(combined)
  const urls = [
    `https://translate.googleapis.com/translate_a/single?client=dict-chrome-ex&sl=auto&tl=${encodedTarget}&dt=t&q=${encodedQuery}`,
    `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodedTarget}&dt=t&q=${encodedQuery}`
  ]

  let resp: Response | null = null
  for (const endpoint of urls) {
    const attempt = await fetch(endpoint, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: '*/*'
      },
      signal: AbortSignal.timeout(8_000)
    })
    if (attempt.ok) {
      resp = attempt
      break
    }
    resp = attempt
  }

  if (!resp || !resp.ok) {
    throw new Error(`Translation returned status ${resp?.status ?? 'unknown'}`)
  }

  const data = (await resp.json()) as unknown
  const rawSegments = Array.isArray(data) && Array.isArray(data[0]) ? data[0] : []
  const translatedFull = rawSegments
    .map((s) => (Array.isArray(s) ? String(s[0] ?? '') : ''))
    .join('')
  return translatedFull.split('\n')
}

/**
 * Translates an array of text strings into the target language using Google's public translation endpoint.
 * Batches items to minimize HTTP requests while keeping query sizes safe.
 */
async function translateTextBatches(
  texts: string[],
  targetLang: string
): Promise<string[]> {
  if (texts.length === 0) return []
  const results: string[] = new Array(texts.length).fill('')

  // Split texts into batches of at most 40 items or ~2000 characters
  const batches: { indices: number[]; batchTexts: string[] }[] = []
  let currentIndices: number[] = []
  let currentTexts: string[] = []
  let currentChars = 0

  for (let i = 0; i < texts.length; i++) {
    const t = texts[i]
    if (currentTexts.length >= 40 || currentChars + t.length > 2000) {
      if (currentTexts.length > 0) {
        batches.push({ indices: currentIndices, batchTexts: currentTexts })
        currentIndices = []
        currentTexts = []
        currentChars = 0
      }
    }
    currentIndices.push(i)
    currentTexts.push(t)
    currentChars += t.length
  }
  if (currentTexts.length > 0) {
    batches.push({ indices: currentIndices, batchTexts: currentTexts })
  }

  let cursor = 0
  const workerCount = Math.min(3, batches.length)
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < batches.length) {
        const batch = batches[cursor++]
        if (!batch) break
        try {
          const translatedLines = await fetchTranslatedBatch(batch.batchTexts.join('\n'), targetLang)
          for (let j = 0; j < batch.indices.length; j++) {
            results[batch.indices[j]] = (translatedLines[j] ?? batch.batchTexts[j]).trim()
          }
        } catch (err) {
          console.warn('[proxy] GTX batch translation failed, falling back to original texts:', err)
          for (let j = 0; j < batch.indices.length; j++) {
            results[batch.indices[j]] = batch.batchTexts[j]
          }
        }
      }
    })
  )

  return results
}

async function translateCaptionJson(
  json: CaptionJson,
  targetLang: string
): Promise<CaptionJson> {
  const events = json.events ?? []
  const textIndices: number[] = []
  const originalTexts: string[] = []

  for (let i = 0; i < events.length; i++) {
    const event = events[i]
    if (event.tStartMs == null || !event.segs) continue
    const text = event.segs
      .map((seg) => seg.utf8 ?? '')
      .join('')
      .replace(/\r?\n/g, ' ')
      .trim()
    if (!text) continue
    textIndices.push(i)
    originalTexts.push(text)
  }

  if (originalTexts.length === 0) return json

  const translatedTexts = await translateTextBatches(originalTexts, targetLang)

  const newEvents = events.map((e) => ({ ...e, segs: e.segs ? [...e.segs] : undefined }))
  for (let k = 0; k < textIndices.length; k++) {
    const eventIdx = textIndices[k]
    const trans = translatedTexts[k]
    if (trans) {
      newEvents[eventIdx] = {
        ...newEvents[eventIdx],
        segs: [{ utf8: trans }]
      }
    }
  }

  return { events: newEvents }
}

function formatTimestamp(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = Math.floor(seconds % 60)
  const ms = Math.round((seconds - Math.floor(seconds)) * 1000)
  const pad = (n: number, len = 2): string => String(n).padStart(len, '0')
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(ms, 3)}`
}

export function json3ToVtt(json: CaptionJson): string {
  const lines: string[] = ['WEBVTT', '']
  for (const event of json.events ?? []) {
    if (event.tStartMs == null || !event.segs) continue
    const text = event.segs
      .map((seg) => seg.utf8 ?? '')
      .join('')
      .replace(/\r?\n/g, ' ')
      .trim()
    if (!text) continue
    const start = event.tStartMs / 1000
    const end = start + (event.dDurationMs ?? 2000) / 1000
    lines.push(`${formatTimestamp(start)} --> ${formatTimestamp(end)}`)
    lines.push(text)
    lines.push('')
  }
  return lines.join('\n')
}

/**
 * Rewrites an HLS playlist (master or variant) so all URI references
 * (segment URLs, sub-playlist URLs, initialization maps, keys, media tags)
 * route through our local reverse proxy.
 */
export function rewriteHls(
  content: string,
  proxyBase: string,
  targetUrl: URL,
  videoId?: string
): string {
  const lines = content.split(/\r?\n/)
  const out: string[] = []

  const isAudioPlaylist = isAudioItagUrl(targetUrl.href)

  const wrap = (rawUri: string, forceAudio = false): string => {
    const trimmed = rawUri.trim()
    if (
      !trimmed ||
      trimmed.startsWith(proxyBase) ||
      trimmed.startsWith('data:') ||
      trimmed.startsWith('skd:') ||
      trimmed.startsWith('urn:')
    ) {
      return trimmed
    }
    try {
      const resolved = new URL(trimmed, targetUrl)
      if (resolved.protocol !== 'https:' && resolved.protocol !== 'http:') {
        return trimmed
      }
      const potParam = targetUrl.searchParams.get('pot')
      if (potParam && !resolved.searchParams.has('pot') && isGoogleMediaHost(resolved.hostname)) {
        resolved.searchParams.set('pot', potParam)
      }
      const resolvedStr = resolved.toString()
      const isSegment =
        resolved.pathname.includes('/sq/') ||
        resolved.pathname.includes('/file/seg.ts') ||
        resolved.pathname.includes('/seg.ts') ||
        resolved.pathname.includes('/govp/') ||
        resolved.pathname.includes('/goap/')
      const isAudio = forceAudio || isAudioPlaylist || isAudioItagUrl(resolvedStr)

      let ext = ''
      if (resolved.pathname.endsWith('.m3u8') && !isSegment) {
        ext = '.m3u8'
      } else if (isAudio) {
        ext = '.aac'
      } else {
        ext = '.ts'
      }
      const vParam = videoId || targetUrl.searchParams.get('v') || targetUrl.searchParams.get('id')
      const vQuery = vParam ? `&v=${encodeURIComponent(vParam)}` : ''
      return `${proxyBase}/media${ext}?u=${encodeURIComponent(resolvedStr)}${vQuery}`
    } catch {
      return trimmed
    }
  }

  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) {
      out.push(line)
      continue
    }

    if (trimmed.startsWith('#')) {
      // Tags like #EXT-X-MEDIA, #EXT-X-MAP, #EXT-X-KEY can contain URI="..."
      if (trimmed.includes('URI=')) {
        const isAudioTag = trimmed.includes('TYPE=AUDIO')
        const rewrittenTag = line.replace(/URI=(["'])(.*?)\1/g, (_match, quote, uri) => {
          return `URI=${quote}${wrap(uri, isAudioTag)}${quote}`
        })
        out.push(rewrittenTag)
      } else {
        out.push(line)
      }
      continue
    }

    // Segment or sub-playlist URI line
    out.push(wrap(trimmed))
  }

  return out.join('\n')
}

/**
 * Rewrites a DASH MPD so every media reference routes through the local proxy.
 *
 * YouTube's *live* MPDs use `<SegmentList><SegmentTimeline>` and give each
 * `<Representation>` a `<BaseURL>`, with every `<SegmentURL media="…"/>` holding
 * a **relative** path (e.g. `sq/2317/lmt/1`). A plain absolute-URL regex misses
 * all of them, and the renderer CSP (`media-src 'self' http://127.0.0.1:* blob:`)
 * then blocks every segment — the manifest parses and the stream never plays.
 * So the rewrite is representation-scoped: inside each `<Representation>` the
 * `<BaseURL>` becomes the resolution base, and both the `<BaseURL>` and the
 * `media`/`init` attributes are wrapped.
 */
export function rewriteDash(
  content: string,
  proxyBase: string,
  targetUrl: URL,
  videoId?: string
): string {
  // Scope-stack bases for <Period>, <AdaptationSet>, and <Representation> so
  // nested <BaseURL> tags resolve cleanly instead of resetting to documentBase.
  const documentBase = targetUrl.toString()
  const baseStack: string[] = [documentBase]
  const currentBase = (): string => baseStack[baseStack.length - 1] ?? documentBase
  const setCurrentBase = (next: string): void => {
    baseStack[baseStack.length - 1] = next
  }

  const wrap = (rawEscaped: string): string => {
    const trimmed = decodeXmlEntities(rawEscaped.trim())
    if (!trimmed || trimmed.startsWith(proxyBase)) {
      return rawEscaped
    }
    let resolved: URL
    try {
      resolved = new URL(trimmed, currentBase())
      if (resolved.protocol !== 'https:' && resolved.protocol !== 'http:') {
        return rawEscaped
      }
      let potParam = targetUrl.searchParams.get('pot')
      if (!potParam) {
        try {
          potParam = new URL(currentBase()).searchParams.get('pot')
        } catch {
          /* ignore */
        }
      }
      if (potParam && isGoogleMediaHost(resolved.hostname) && !resolved.searchParams.has('pot')) {
        resolved.searchParams.set('pot', potParam)
      }
    } catch {
      return rawEscaped
    }
    const vParam = videoId || targetUrl.searchParams.get('v') || targetUrl.searchParams.get('id')
    const vQuery = vParam ? `&v=${encodeURIComponent(vParam)}` : ''
    return encodeXmlEntities(`${proxyBase}/media?u=${encodeURIComponent(resolved.toString())}${vQuery}`)
  }

  return content.replace(
    /<BaseURL(\b[^>]*)>([\s\S]*?)<\/BaseURL>|<(Period|AdaptationSet|Representation)\b[^>]*>|<\/(Period|AdaptationSet|Representation)>|<(?:SegmentURL|Initialization|SegmentTemplate)\b[^>]*\/?>/g,
    (match, baseAttrs: string | undefined, baseUrl: string | undefined, openScope: string | undefined, closeScope: string | undefined) => {
      if (baseUrl !== undefined) {
        const inner = decodeXmlEntities(baseUrl.trim())
        if (inner) {
          try {
            setCurrentBase(new URL(inner, currentBase()).toString())
          } catch {
            /* keep previous base */
          }
        }
        return `<BaseURL${baseAttrs ?? ''}>${wrap(baseUrl)}</BaseURL>`
      }
      if (openScope) {
        baseStack.push(currentBase())
        return match
      }
      if (closeScope) {
        if (baseStack.length > 1) baseStack.pop()
        return match
      }
      return match.replace(
        /\b(media|init|index|sourceURL|initialization)="([^"]*)"/g,
        (_m, attr: string, value: string) => {
          // Do not wrap DASH template strings containing `$Number$` / `$Time$` placeholders.
          if (value.includes('$')) return `${attr}="${value}"`
          return `${attr}="${wrap(value)}"`
        }
      )
    }
  )
}

