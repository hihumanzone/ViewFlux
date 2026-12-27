import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { isAudioItagUrl } from '../../shared/media'
import { ORIGIN, REFERER, USER_AGENT } from '../http'
import type { StreamRegistry } from '../streamRegistry'
import { rewriteHls } from './manifests'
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
} from './policy'
import { createRangeSliceStream, replay, sniffBody, type Sniffed } from './range'
import {
  PASSTHROUGH_HEADERS,
  attachCloseCleanup,
  isAllowedUpstream,
  isGoogleVideoHost,
  type MediaProxyOptions,
  type ProxyDebugLogEntry
} from './utils'

export interface HandleMediaContext {
  baseUrl: string
  options: MediaProxyOptions
  registry: StreamRegistry
  allowedTestHost?: string
  debugLog: (entry: ProxyDebugLogEntry) => void
}

export async function handleMedia(
  req: IncomingMessage,
  url: URL,
  res: ServerResponse,
  ctx: HandleMediaContext
): Promise<void> {
  const { baseUrl, options, registry, allowedTestHost, debugLog } = ctx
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
  if (!isAllowedUpstream(target, allowedTestHost)) {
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
  const connectTimeoutMs = options.timeouts?.connectTimeoutMs ?? UPSTREAM_CONNECT_TIMEOUT_MS
  const idleTimeoutMs = isLiveHint
    ? (options.timeouts?.liveIdleTimeoutMs ?? LIVE_IDLE_TIMEOUT_MS)
    : (options.timeouts?.idleTimeoutMs ?? STREAM_IDLE_TIMEOUT_MS)
  const idleCheckIntervalMs = options.timeouts?.idleCheckIntervalMs ?? IDLE_CHECK_INTERVAL_MS
  const backoffBaseMs = options.timeouts?.backoffBaseMs ?? 400
  const backoffMaxMs = options.timeouts?.backoffMaxMs ?? 6_000

  debugLog({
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

  if (canonicalVideoId) {
    const resolved = registry.resolveFreshUrl(canonicalVideoId, currentTarget.toString())
    if (resolved.replaced) {
      try {
        currentTarget = new URL(resolved.url)
        healedReason = 'url-cached-refresh'
        debugLog({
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
    if (resolved.expiringSoon && options.refreshStreamUrls) {
      const refreshFn = options.refreshStreamUrls
      void registry
        .refreshCoalesced(canonicalVideoId, refreshFn, { reason: 'expiring-soon' })
        .then((result) => {
          if (result.skippedReason === 'coalesced' || result.skippedReason === 'cooldown') return
          debugLog({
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

  const getAuthenticPoToken = async (videoId: string): Promise<string | null> => {
    if (options.getPoTokenInfo) {
      const info = await options.getPoTokenInfo(videoId)
      return info.source !== 'coldstart' ? info.token : null
    }
    return options.getPoToken ? options.getPoToken(videoId) : null
  }

  const attachPoTokenIfNeeded = async (u: URL, forceFetch = false): Promise<URL> => {
    if (
      !canonicalVideoId ||
      (!options.getPoTokenInfo && !options.getPoToken) ||
      (!isGoogleVideoHost(u) && !allowedTestHost)
    ) {
      return u
    }
    if (registry.isPoTokenSuppressed(canonicalVideoId)) {
      if (u.searchParams.has('pot')) {
        const stripped = new URL(u.toString())
        stripped.searchParams.delete('pot')
        return stripped
      }
      return u
    }
    if (!forceFetch && u.searchParams.has('pot')) return u
    try {
      const token = await getAuthenticPoToken(canonicalVideoId)
      if (token) {
        const nextUrl = new URL(u.toString())
        nextUrl.searchParams.set('pot', token)
        return nextUrl
      }
    } catch {
      /* fall through without pot */
    }
    return u
  }

  currentTarget = await attachPoTokenIfNeeded(currentTarget)
  const initialTargetStr = currentTarget.toString()

  let upstream: Response | null = null
  let lastStatus = 0
  let poRefreshTried = false
  let noPotTried = false
  let healedViaNoPot = false
  let urlRefreshTried = false
  let transientAttempts = 0
  let rateLimitAttempts = 0
  let disallowedRedirect = false
  let manifestChanged = false

  for (let iter = 0; iter < 6; iter++) {
    if (clientClosed) return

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
        if (!isAllowedUpstream(nextUrl, allowedTestHost)) {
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

      clearTimeout(connectTimer)

      if (disallowedRedirect) {
        debugLog({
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
        if (healedViaNoPot && canonicalVideoId) {
          registry.suppressPoToken(canonicalVideoId)
          options.onPoTokenRejected?.(canonicalVideoId)
          debugLog({
            level: 'warn',
            subsystem: 'PROXY',
            action: 'POT_REJECTED_STRIPPED',
            message: `HTTP 403/410 resolved by stripping pot= for video=${canonicalVideoId} (itag=${itag}); suppressing rejected PO token for this video`,
            trigger: 'PO token rejected while bare URL returned HTTP ' + resp.status,
            nextStep: 'Continuing playback cleanly without pot= and refreshing BotGuard VM in background'
          })
        }
        upstream = resp
        break
      }

      if (statusClass === 'auth_or_expired' && !clientClosed) {
        const canTryPo =
          !poRefreshTried &&
          Boolean(canonicalVideoId) &&
          !registry.isPoTokenSuppressed(canonicalVideoId) &&
          Boolean(options.getPoTokenInfo || options.getPoToken) &&
          (isGoogleVideoHost(currentTarget) || Boolean(allowedTestHost))

        if (canTryPo) {
          poRefreshTried = true
          const claimed = registry.tryClaimPoRefresh(canonicalVideoId)
          const prevPot = currentTarget.searchParams.get('pot')
          if (claimed) options.invalidatePoToken?.(canonicalVideoId)
          const freshToken = await getAuthenticPoToken(canonicalVideoId).catch(() => null)
          if (freshToken && freshToken !== prevPot) {
            const nextUrl = new URL(currentTarget.toString())
            nextUrl.searchParams.set('pot', freshToken)
            currentTarget = nextUrl
            healedReason = 'po-token-refreshed'
            debugLog({
              level: 'warn',
              subsystem: 'PROXY',
              action: 'UPSTREAM_403_PO_RECOVERY',
              message: `HTTP ${resp.status} for itag=${itag} (video=${canonicalVideoId}, client=${registry.getMeta(canonicalVideoId)?.lastClientUsed ?? 'unknown'}). Retrying Range with refreshed PO token.`,
              trigger: `Upstream HTTP ${resp.status}`,
              nextStep: 'Retrying exact Range request with fresh PO token'
            })
            await resp.body?.cancel().catch(() => undefined)
            continue
          }
        }

        if (!noPotTried && currentTarget.searchParams.has('pot')) {
          noPotTried = true
          healedViaNoPot = true
          const nextUrl = new URL(currentTarget.toString())
          nextUrl.searchParams.delete('pot')
          currentTarget = nextUrl
          healedReason = 'pot-stripped'
          debugLog({
            level: 'warn',
            subsystem: 'PROXY',
            action: 'UPSTREAM_403_NO_POT_RETRY',
            message: `HTTP ${resp.status} persisted with pot= for itag=${itag} (video=${canonicalVideoId}). Retrying once without pot=.`,
            trigger: `Upstream HTTP ${resp.status} with PO token attached`,
            nextStep: 'Testing bare URL before refreshing signed stream manifest'
          })
          await resp.body?.cancel().catch(() => undefined)
          continue
        }
        healedViaNoPot = false

        if (!urlRefreshTried && canonicalVideoId && options.refreshStreamUrls) {
          urlRefreshTried = true
          // Mark BOTH the original MPD URL and any redirected edge URL dead so
          // subsequent segment requests immediately switch to the fresh URL.
          registry.markUrlDead(canonicalVideoId, initialTargetStr)
          registry.markUrlDead(canonicalVideoId, currentTarget.toString())
          const clientUsed = registry.getMeta(canonicalVideoId)?.lastClientUsed ?? 'unknown'
          debugLog({
            level: 'warn',
            subsystem: 'PROXY',
            action: 'UPSTREAM_403_URL_RECOVERY',
            message: `HTTP ${resp.status} persisted for itag=${itag} (video=${canonicalVideoId}, client=${clientUsed}). Refreshing signed stream URLs in background.`,
            trigger: `Upstream HTTP ${resp.status} (signed URL likely expired)`,
            nextStep: 'Running coalesced refreshStreamUrls (keeping primary client) and swapping to fresh URL for same itag'
          })
          const refreshRes = await registry.refreshCoalesced(
            canonicalVideoId,
            options.refreshStreamUrls,
            {
              force: true,
              bypassCooldown: true,
              reason: `upstream-${resp.status}`
            }
          )
          const fresh = registry.resolveFreshUrl(canonicalVideoId, initialTargetStr)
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
          if (refreshRes.ok && itag !== 'unknown' && !registry.hasFormat(canonicalVideoId, initialTargetStr)) {
            manifestChanged = true
            await resp.body?.cancel().catch(() => undefined)
            break
          }
          if (refreshRes.skippedReason === 'circuit_open') {
            debugLog({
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
        if (!urlRefreshTried && canonicalVideoId && options.refreshStreamUrls) {
          urlRefreshTried = true
          registry.markUrlDead(canonicalVideoId, initialTargetStr)
          registry.markUrlDead(canonicalVideoId, currentTarget.toString())
          const refreshRes = await registry.refreshCoalesced(
            canonicalVideoId,
            options.refreshStreamUrls,
            {
              force: true,
              bypassCooldown: true,
              reason: 'upstream-404'
            }
          )
          const fresh = registry.resolveFreshUrl(canonicalVideoId, initialTargetStr)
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
          if (refreshRes.ok && itag !== 'unknown' && !registry.hasFormat(canonicalVideoId, initialTargetStr)) {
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
        debugLog({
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
    debugLog({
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
    debugLog({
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
    debugLog({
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
  const clientUsed = canonicalVideoId
    ? (registry.getMeta(canonicalVideoId)?.lastClientUsed ?? 'unknown')
    : 'unknown'
  debugLog({
    level: isErr ? 'warn' : 'debug',
    subsystem: 'PROXY',
    action: isErr ? 'UPSTREAM_HTTP_ERROR' : 'UPSTREAM_RESPONSE',
    message: `Upstream responded with HTTP ${upstream.status} for itag=${itag} (client=${clientUsed})`,
    trigger: 'fetch to media upstream',
    nextStep: isErr ? 'Returning upstream status to player' : 'Streaming response body to player',
    rawError: isErr ? `HTTP ${upstream.status} ${upstream.statusText}` : undefined,
    data: {
      status: upstream.status,
      itag,
      clientUsed,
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
    if (upstream.body) void upstream.body.cancel().catch(() => undefined)
    res.writeHead(upstream.status)
    res.end()
    return
  }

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
    (url.pathname.endsWith('/media.m3u8') ||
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
          baseUrl,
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
      if (!aborted) console.error('[proxy] failed to process HLS playlist', err)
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
      if (end !== undefined) res.setHeader('content-length', String(end - start + 1))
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
  if (!isErr && !isLiveHint) res.setHeader('accept-ranges', 'bytes')

  const existingCt = String(res.getHeader('content-type') ?? '').split(';')[0].trim().toLowerCase()
  if (isAac && (!existingCt || existingCt === 'application/octet-stream')) {
    res.setHeader('content-type', 'audio/aac')
  } else if (isTsSegment && (!existingCt || existingCt === 'application/octet-stream')) {
    res.setHeader('content-type', 'video/mp2t')
  }
  res.writeHead(outStatus)

  const stream = sniffed
    ? Readable.from(replay(sniffed))
    : Readable.fromWeb(upstream.body as unknown as import('stream/web').ReadableStream)

  let lastActivityAt = Date.now()
  let idleTimer: NodeJS.Timeout | null = setInterval(() => {
    if (res.writableNeedDrain) {
      lastActivityAt = Date.now()
      return
    }
    const stalledMs = Date.now() - lastActivityAt
    if (stalledMs < idleTimeoutMs) return
    clearIdleTimer()
    debugLog({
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
