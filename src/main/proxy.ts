import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { Readable, Transform } from 'node:stream'
import { isAudioItagUrl } from '../shared/media'
import type { PlaybackLogEntry } from '../shared/types'
import { ORIGIN, REFERER, USER_AGENT } from './http'

const ALLOWED_HOST_SUFFIXES = [
  'googlevideo.com',
  'youtube.com',
  'ytimg.com',
  'googleusercontent.com',
  'ggpht.com'
]

function isAllowed(target: URL): boolean {
  if (target.protocol !== 'https:') return false
  return ALLOWED_HOST_SUFFIXES.some(
    (suffix) => target.hostname === suffix || target.hostname.endsWith(`.${suffix}`)
  )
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
  const prefix = Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)))
  if (!isPlaylistPrefix(prefix)) return { playlist: null, prefix, reader }

  const decoder = new TextDecoder('utf-8')
  let text = decoder.decode(prefix, { stream: true })
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) text += decoder.decode(value, { stream: true })
  }
  return { playlist: text + decoder.decode(), prefix, reader }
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
  let ended = false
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

export interface MediaProxyOptions {
  /** Returns a DASH manifest (already rewritten to proxy URLs) for a video. */
  getManifest: (videoId: string, force?: boolean) => Promise<string | null>
  getPoToken?: (videoId: string) => Promise<string | null>
  invalidatePoToken?: (videoId: string) => void
  getVisitorData?: () => string | null
  getCookies?: () => Promise<string | null>
  onDebugLog?: (entry: ProxyDebugLogEntry) => void
}

function attachCloseCleanup(req: IncomingMessage, res: ServerResponse, cleanup: () => void): void {
  let cleaned = false
  const run = (): void => {
    if (cleaned) return
    cleaned = true
    cleanup()
  }
  req.once('close', run)
  res.once('close', run)
}

/**
 * A minimal localhost reverse proxy for YouTube media. It exists for three reasons:
 *  1. googlevideo URLs are bound to a matching Origin/Referer/User-Agent — the proxy supplies them.
 *  2. HTTP Range requests must pass through unchanged to keep adaptive seeking fast.
 *  3. Only allow-listed YouTube domains can be requested, so the proxy can't be abused.
 */
export class MediaProxy {
  private readonly options: MediaProxyOptions
  private server: Server | null = null
  private port = 0

  constructor(options: MediaProxyOptions) {
    this.options = options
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
    if (this.server) return this.baseUrl
    this.server = createServer((req, res) => {
      this.handle(req, res).catch((err) => {
        console.error('[proxy] unhandled error', err)
        if (!res.headersSent) res.writeHead(502)
        res.end()
      })
    })
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject)
      this.server!.listen(0, '127.0.0.1', () => {
        const address = this.server!.address()
        if (address && typeof address === 'object') this.port = address.port
        resolve()
      })
    })
    return this.baseUrl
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
    res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Content-Length, Accept-Ranges, Date, ETag')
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
    if (!isAllowed(target)) {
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
    const canonicalVideoId = url.searchParams.get('v') || target.searchParams.get('id') || 'VIEWFLUX_MEDIA'

    this.debugLog({
      level: 'debug',
      subsystem: 'PROXY',
      action: 'PROXY_MEDIA_REQUEST',
      message: `GET /media (itag=${itag}, video=${canonicalVideoId}, Range: ${requestedRange})`,
      trigger: 'Shaka/HTML5 video range request to localhost proxy',
      data: {
        host: target.host,
        itag,
        range: requestedRange,
        pathname: target.pathname,
        videoId: canonicalVideoId
      }
    })

    const controller = new AbortController()
    let clientClosed = false
    req.once('close', () => {
      clientClosed = true
      controller.abort()
    })

    let currentTarget = target
    // Ensure googlevideo requests carry a PO token if one is available
    if (
      currentTarget.hostname.endsWith('googlevideo.com') &&
      !currentTarget.searchParams.has('pot') &&
      this.options.getPoToken
    ) {
      try {
        const token = await this.options.getPoToken(canonicalVideoId)
        if (token) {
          const nextUrl = new URL(currentTarget.toString())
          nextUrl.searchParams.set('pot', token)
          currentTarget = nextUrl
        }
      } catch {
        // Fall through to query without pot
      }
    }

    let upstream: Response | null = null
    let lastStatus = 0
    for (let attempt = 0; attempt < 3; attempt++) {
      if (clientClosed) return
      try {
        const timeoutSignal = AbortSignal.timeout(15_000)
        const attemptSignal = AbortSignal.any
          ? AbortSignal.any([controller.signal, timeoutSignal])
          : controller.signal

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
          const nextUrl = new URL(location, currentTarget)
          if (!isAllowed(nextUrl)) break
          currentTarget = nextUrl
          resp = await fetch(currentTarget, {
            headers,
            redirect: 'manual',
            signal: attemptSignal
          })
          lastStatus = resp.status
        }

        // Automatic 403 Forbidden recovery: Invalidate expired token and retry with freshly minted PO token
        if (resp.status === 403 && attempt === 0 && !clientClosed && this.options.getPoToken) {
          this.debugLog({
            level: 'warn',
            subsystem: 'PROXY',
            action: 'UPSTREAM_403_RECOVERY',
            message: `Upstream returned 403 Forbidden for itag=${itag} (video=${canonicalVideoId}). Invalidating PO token and attempting recovery refresh.`,
            trigger: 'GVS 403 Forbidden',
            nextStep: 'Invalidating token and attempting fresh request'
          })
          this.options.invalidatePoToken?.(canonicalVideoId)
          const freshToken = await this.options.getPoToken(canonicalVideoId)
          if (freshToken) {
            const nextUrl = new URL(currentTarget.toString())
            nextUrl.searchParams.set('pot', freshToken)
            currentTarget = nextUrl
            await resp.body?.cancel().catch(() => undefined)
            continue
          }
        }

        if (resp.status >= 500) {
          await resp.body?.cancel().catch(() => undefined)
          if (attempt < 2 && !clientClosed) {
            await new Promise((resolve) => setTimeout(resolve, 300 * 2 ** attempt))
            continue
          }
        }
        upstream = resp
        break
      } catch (err) {
        if (clientClosed || controller.signal.aborted) return
        if (attempt < 2) {
          await new Promise((resolve) => setTimeout(resolve, 300 * 2 ** attempt))
          continue
        }
        console.error('[proxy] upstream media fetch failed', err)
        break
      }
    }

    if (!upstream) {
      this.debugLog({
        level: 'error',
        subsystem: 'PROXY',
        action: 'UPSTREAM_FETCH_FAILED',
        message: `Upstream fetch failed after 3 attempts for itag=${itag} (lastStatus: ${lastStatus})`,
        trigger: 'MediaProxy fetch loop exhausted',
        nextStep: 'Responding with HTTP 502 to Shaka player to trigger retry/recovery',
        rawError: `Upstream unavailable (status ${lastStatus})`,
        data: { itag, lastStatus, host: target.host }
      })
      if (!res.headersSent && !clientClosed) {
        res.writeHead(502, { 'Cache-Control': 'no-store' })
        res.end(`upstream unavailable (status ${lastStatus})`)
      }
      return
    }

    const isErr = upstream.status >= 400
    this.debugLog({
      level: isErr ? 'warn' : 'debug',
      subsystem: 'PROXY',
      action: isErr ? 'UPSTREAM_HTTP_ERROR' : 'UPSTREAM_RESPONSE',
      message: `Upstream responded with HTTP ${upstream.status} for itag=${itag}`,
      trigger: 'fetch to googlevideo.com',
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
          const rewritten = rewriteHls(sniffed.playlist, this.baseUrl, target)
          const buffer = Buffer.from(rewritten, 'utf-8')
          res.setHeader('content-type', 'application/vnd.apple.mpegurl')
          res.setHeader('content-length', String(buffer.byteLength))
          res.setHeader('cache-control', 'no-cache, no-store, must-revalidate')
          res.writeHead(upstream.status)
          res.end(buffer)
          return
        }
      } catch (err) {
        // Client navigations abort in-flight playlist fetches constantly
        // (Shaka re-requests variant playlists every few seconds and drops
        // the old one) — an AbortError here is routine, not a failure.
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

    const rangeHeader = req.headers.range
    let rangeStart: number | undefined
    let rangeEnd: number | undefined
    if (typeof rangeHeader === 'string') {
      const match = /^bytes=(\d+)-(\d+)?$/i.exec(rangeHeader)
      if (match) {
        rangeStart = parseInt(match[1], 10)
        if (match[2] !== undefined) {
          rangeEnd = parseInt(match[2], 10)
        }
      }
    }

    const shouldSlice = upstream.status === 200 && rangeStart !== undefined
    let outStatus = upstream.status

    if (shouldSlice && rangeStart !== undefined) {
      outStatus = 206
      const upstreamTotalStr = upstream.headers.get('content-length')
      const totalSize = upstreamTotalStr ? parseInt(upstreamTotalStr, 10) : undefined
      if (rangeEnd === undefined && totalSize !== undefined) {
        rangeEnd = totalSize - 1
      }
      for (const name of PASSTHROUGH_HEADERS) {
        if (name === 'content-length' || name === 'content-range') continue
        const value = upstream.headers.get(name)
        if (value) res.setHeader(name, value)
      }
      if (rangeEnd !== undefined) {
        const sliceLen = Math.max(0, rangeEnd - rangeStart + 1)
        res.setHeader('content-length', String(sliceLen))
        res.setHeader('content-range', `bytes ${rangeStart}-${rangeEnd}/${totalSize ?? '*'}`)
      } else {
        res.setHeader('content-range', `bytes ${rangeStart}-*/*`)
      }
    } else {
      for (const name of PASSTHROUGH_HEADERS) {
        const value = upstream.headers.get(name)
        if (value) res.setHeader(name, value)
      }
    }

    res.setHeader('cache-control', 'no-cache, no-store, must-revalidate')
    res.setHeader('pragma', 'no-cache')
    res.setHeader('vary', 'Range, Origin')
    res.setHeader('accept-ranges', 'bytes')

    if (isAac) {
      const ct = res.getHeader('content-type')
      if (!ct || ct === 'application/octet-stream') {
        res.setHeader('content-type', 'audio/aac')
      }
    } else if (isTsSegment) {
      const ct = res.getHeader('content-type')
      if (!ct || ct === 'application/octet-stream') {
        res.setHeader('content-type', 'video/mp2t')
      }
    }
    res.writeHead(outStatus)

    // `sniffed.prefix` holds bytes already pulled off the wire; replay them in
    // front of the rest of the body so the response stays byte-identical.
    const stream = sniffed
      ? Readable.from(replay(sniffed))
      : Readable.fromWeb(upstream.body as unknown as import('stream/web').ReadableStream)

    // Abort if upstream stops sending data for 10 seconds to prevent hanging TCP sockets
    let idleTimer: NodeJS.Timeout | null = null
    const resetIdleTimer = (): void => {
      if (idleTimer) clearTimeout(idleTimer)
      idleTimer = setTimeout(() => {
        this.debugLog({
          level: 'error',
          subsystem: 'PROXY',
          action: 'STREAM_IDLE_TIMEOUT',
          message: `Upstream media body stalled for 10s (itag=${itag}). Terminating socket to prevent player freeze.`,
          trigger: 'MediaProxy handleMedia 10s inactivity timer',
          nextStep: 'Socket destroyed; Shaka/watchdogs will detect drop and trigger recovery retry'
        })
        console.warn('[proxy] upstream media body stalled (10s idle timeout), terminating connection')
        stream.destroy(new Error('upstream body timeout'))
        res.destroy()
      }, 10_000)
      idleTimer.unref?.()
    }
    const clearIdleTimer = (): void => {
      if (idleTimer) {
        clearTimeout(idleTimer)
        idleTimer = null
      }
    }

    resetIdleTimer()
    stream.on('data', resetIdleTimer)
    stream.on('end', clearIdleTimer)
    stream.on('close', clearIdleTimer)
    stream.on('error', () => {
      clearIdleTimer()
      res.destroy()
    })

    if (shouldSlice && rangeStart !== undefined) {
      const sliceStream = createRangeSliceStream(rangeStart, rangeEnd)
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
export function rewriteHls(content: string, proxyBase: string, targetUrl: URL): string {
  const lines = content.split(/\r?\n/)
  const out: string[] = []

  const isAudioPlaylist = isAudioItagUrl(targetUrl.href)

  const wrap = (rawUri: string, forceAudio = false): string => {
    const trimmed = rawUri.trim()
    if (!trimmed || trimmed.startsWith(proxyBase) || trimmed.startsWith('/media')) {
      return trimmed
    }
    try {
      const resolved = new URL(trimmed, targetUrl)
      const potParam = targetUrl.searchParams.get('pot')
      if (potParam && !resolved.searchParams.has('pot') && (resolved.hostname.endsWith('googlevideo.com') || resolved.hostname.endsWith('youtube.com'))) {
        resolved.searchParams.set('pot', potParam)
      }
      const resolvedStr = resolved.toString()
      const isSegment =
        resolvedStr.includes('/sq/') ||
        resolvedStr.includes('/file/seg.ts') ||
        resolvedStr.includes('/seg.ts') ||
        resolvedStr.includes('/govp/') ||
        resolvedStr.includes('/goap/')
      const isAudio = forceAudio || isAudioPlaylist || isAudioItagUrl(resolvedStr)

      let ext = ''
      if (resolvedStr.includes('.m3u8') && !isSegment) {
        ext = '.m3u8'
      } else if (isAudio) {
        ext = '.aac'
      } else {
        ext = '.ts'
      }
      const vParam = targetUrl.searchParams.get('v') || targetUrl.searchParams.get('id')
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
export function rewriteDash(content: string, proxyBase: string, targetUrl: URL): string {
  // Base for references outside any <Representation> (the MPD's own location).
  const documentBase = targetUrl.toString()
  let base = documentBase

  const wrap = (raw: string): string => {
    const trimmed = raw.trim()
    if (!trimmed || trimmed.startsWith(proxyBase) || trimmed.startsWith('/media')) {
      return trimmed
    }
    let resolved: string
    try {
      if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
        resolved = trimmed
      } else if (trimmed.startsWith('//')) {
        resolved = `https:${trimmed}`
      } else if (trimmed.startsWith('/')) {
        resolved = `${new URL(base).origin}${trimmed}`
      } else {
        resolved = new URL(trimmed, base).toString()
      }
      let potParam = targetUrl.searchParams.get('pot')
      if (!potParam && base) {
        try { potParam = new URL(base).searchParams.get('pot') } catch {}
      }
      if (potParam && (resolved.includes('.googlevideo.com') || resolved.includes('.youtube.com')) && !resolved.includes('pot=')) {
        try {
          const u = new URL(resolved)
          u.searchParams.set('pot', potParam)
          resolved = u.toString()
        } catch {}
      }
    } catch {
      return trimmed
    }
      const vParam = targetUrl.searchParams.get('v') || targetUrl.searchParams.get('id')
      const vQuery = vParam ? `&v=${encodeURIComponent(vParam)}` : ''
      return `${proxyBase}/media?u=${encodeURIComponent(resolved)}${vQuery}`
  }

  return content.replace(
    /<BaseURL>([\s\S]*?)<\/BaseURL>|<Representation\b[^>]*>|<\/Representation>|<SegmentURL\b[^>]*\/?>/g,
    (match, baseUrl) => {
      if (baseUrl !== undefined) {
        const inner = baseUrl.trim()
        if (inner) {
          // Adopt the *original* googlevideo URL as the resolution base for the
          // relative <SegmentURL> refs that follow it in this representation.
          try {
            base = new URL(inner, documentBase).toString()
          } catch {
            /* keep the previous base */
          }
        }
        return `<BaseURL>${wrap(inner)}</BaseURL>`
      }
      if (match.startsWith('<Representation')) {
        // A new representation begins; wait for its own <BaseURL>.
        base = documentBase
        return match
      }
      if (match.startsWith('</')) {
        base = documentBase
        return match
      }
      return match.replace(
        /\b(media|init|index)="([^"]*)"/g,
        (_m, attr: string, value: string) => `${attr}="${wrap(value)}"`
      )
    }
  )
}

