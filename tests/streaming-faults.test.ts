import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { test } from 'node:test'
import { MediaProxy } from '../src/main/proxy'
import {
  classifyUpstreamStatus,
  computeBackoffMs,
  parseRangeRequest,
  parseRetryAfterMs,
  resolveRangeSlice
} from '../src/main/proxy/policy'
import {
  MAX_REFRESHES_PER_WINDOW,
  StreamRegistry,
  extractItag,
  isPerSegmentUrl,
  parseExpireMs,
  urlFingerprint
} from '../src/main/streamRegistry'
import {
  RecoveryBudget,
  SHAKA_CATEGORY_MANIFEST,
  SHAKA_CATEGORY_NETWORK,
  SHAKA_CATEGORY_TEXT,
  SHAKA_CODE_BAD_HTTP_STATUS,
  SHAKA_CODE_HLS_EMPTY_MEDIA_PLAYLIST,
  clampResumePosition,
  classifyShakaError,
  getBufferedAheadSeconds,
  selectRecoveryTier,
  shouldTriggerPlayheadWatchdog,
  shouldTriggerStallWatchdog
} from '../src/renderer/src/components/player/recoveryPolicy'

interface FaultServer {
  baseUrl: string
  close: () => Promise<void>
}

async function startFaultServer(
  handler: (req: IncomingMessage, res: ServerResponse, url: URL) => void
): Promise<FaultServer> {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    handler(req, res, url)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  if (!addr || typeof addr !== 'object') throw new Error('failed to bind fault server')
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.()
        server.close(() => resolve())
      })
  }
}

test('proxyPolicy classifies HTTP statuses, parses Retry-After, Range, and backoff', () => {
  assert.equal(classifyUpstreamStatus(200), 'ok')
  assert.equal(classifyUpstreamStatus(206), 'ok')
  assert.equal(classifyUpstreamStatus(403), 'auth_or_expired')
  assert.equal(classifyUpstreamStatus(410), 'auth_or_expired')
  assert.equal(classifyUpstreamStatus(429), 'rate_limited')
  assert.equal(classifyUpstreamStatus(404), 'not_found')
  assert.equal(classifyUpstreamStatus(503), 'transient')
  assert.equal(classifyUpstreamStatus(400), 'fatal')

  assert.equal(parseRetryAfterMs('2', 10_000), 2_000)
  assert.equal(parseRetryAfterMs('999', 10_000), 10_000)
  assert.equal(parseRetryAfterMs('0', 10_000), 500)
  const futureDate = new Date(1_000_000 + 3_000).toUTCString()
  assert.equal(parseRetryAfterMs(futureDate, 10_000, 1_000_000), 3_000)

  assert.deepEqual(parseRangeRequest('bytes=10-20'), { kind: 'bounds', start: 10, end: 20 })
  assert.deepEqual(parseRangeRequest('bytes=-500'), { kind: 'suffix', length: 500 })
  assert.deepEqual(parseRangeRequest('bytes=20-10'), { kind: 'invalid' })
  assert.deepEqual(parseRangeRequest('bytes=0-1, 2-3'), { kind: 'invalid' })

  assert.equal(resolveRangeSlice({ kind: 'bounds', start: 10 }, 10), 'unsatisfiable')
  assert.equal(resolveRangeSlice({ kind: 'bounds', start: 0 }, 0), 'unsatisfiable')
  assert.deepEqual(resolveRangeSlice({ kind: 'bounds', start: 5, end: 99 }, 12), {
    start: 5,
    end: 11,
    contentLength: 7
  })
  assert.deepEqual(resolveRangeSlice({ kind: 'suffix', length: 4 }, 10), {
    start: 6,
    end: 9,
    contentLength: 4
  })

  assert.equal(computeBackoffMs(0, 400, 6000, 0), 400)
  assert.equal(computeBackoffMs(2, 400, 6000, 0), 1600)
  assert.equal(computeBackoffMs(10, 400, 6000, 0), 6000)
})

test('StreamRegistry tracks expiry, ignores per-segment URLs, coalesces refreshes, and circuit-breaks', async () => {
  const registry = new StreamRegistry()
  const now = 1_700_000_000_000
  const oldExp = Math.floor((now + 60_000) / 1000)
  const freshExp = Math.floor((now + 6 * 3600_000) / 1000)

  const oldUrl = `https://rr1.googlevideo.com/videoplayback?itag=248&expire=${oldExp}&sig=OLD&pot=p1`
  const freshUrl = `https://rr1.googlevideo.com/videoplayback?itag=248&expire=${freshExp}&sig=NEW&pot=p2`
  const liveSeg = `https://rr1.googlevideo.com/api/manifest/hls_playlist/sq/2317/itag/248/seg.ts?expire=${freshExp}`

  assert.equal(parseExpireMs(oldUrl), oldExp * 1000)
  assert.equal(extractItag(oldUrl), '248')
  assert.equal(isPerSegmentUrl(oldUrl), false)
  assert.equal(isPerSegmentUrl(liveSeg), true)
  assert.equal(
    urlFingerprint('https://rr1.googlevideo.com/videoplayback?itag=248&sig=A&pot=1'),
    urlFingerprint('https://rr1.googlevideo.com/videoplayback?pot=2&sig=A&itag=248')
  )

  registry.registerUrls('vid1', [oldUrl, liveSeg], { clientUsed: 'VISIONOS', now })
  assert.deepEqual(registry.getMeta('vid1')?.knownItags, ['248'])
  assert.equal(registry.resolveFreshUrl('vid1', oldUrl, now).expiringSoon, true)

  // Live per-segment URLs must never be swapped with a different segment URL.
  assert.equal(registry.resolveFreshUrl('vid1', liveSeg, now).replaced, false)

  registry.registerUrls('vid1', [freshUrl], { clientUsed: 'VISIONOS', now })
  const swapped = registry.resolveFreshUrl('vid1', oldUrl, now)
  assert.equal(swapped.replaced, true)
  assert.equal(swapped.url, freshUrl)
  assert.equal(swapped.expiringSoon, false)

  // Coalescing: 5 concurrent callers share 1 underlying refresh invocation.
  let refreshCalls = 0
  const handler = async () => {
    refreshCalls++
    await new Promise((r) => setTimeout(r, 20))
    return { ok: true, clientUsed: 'ANDROID_VR', itags: ['248'] }
  }
  const results = await Promise.all(
    Array.from({ length: 5 }, () =>
      registry.refreshCoalesced('vid2', handler, { bypassCooldown: true }, now)
    )
  )
  assert.equal(refreshCalls, 1)
  assert.ok(results.every((r) => r.ok))

  // Circuit breaker caps refreshes inside the sliding window (no infinite loop).
  for (let i = 1; i < MAX_REFRESHES_PER_WINDOW; i++) {
    const r = await registry.refreshCoalesced('vid2', handler, { bypassCooldown: true }, now + i * 100)
    assert.equal(r.ok, true)
  }
  const tripped = await registry.refreshCoalesced(
    'vid2',
    handler,
    { bypassCooldown: true },
    now + 1000
  )
  assert.equal(tripped.ok, false)
  assert.equal(tripped.skippedReason, 'circuit_open')
  assert.equal(refreshCalls, MAX_REFRESHES_PER_WINDOW)
})

test('MediaProxy lets slow-but-progressing downloads finish past connectTimeout', async (t) => {
  const upstream = await startFaultServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': '12' })
    const parts = ['abcd', 'efgh', 'ijkl']
    parts.forEach((p, idx) => {
      setTimeout(() => {
        res.write(p)
        if (idx === parts.length - 1) res.end()
      }, 60 * (idx + 1))
    })
  })
  t.after(() => upstream.close())

  // connectTimeoutMs (120ms) is SHORTER than total transfer (~180ms+) to prove
  // connect timeout disarms once headers arrive and slow bodies finish cleanly.
  const proxy = new MediaProxy({
    getManifest: async () => null,
    allowedTestHost: '127.0.0.1',
    timeouts: {
      connectTimeoutMs: 120,
      idleTimeoutMs: 500,
      idleCheckIntervalMs: 30
    }
  })
  const baseUrl = await proxy.start()
  t.after(() => proxy.stop())

  const res = await fetch(
    `${baseUrl}/media?v=slow1&u=${encodeURIComponent(`${upstream.baseUrl}/videoplayback?itag=18`)}`
  )
  assert.equal(res.status, 200)
  assert.equal(await res.text(), 'abcdefghijkl')
})

test('MediaProxy aborts truly stalled mid-body sockets via progress-aware idle monitor', async (t) => {
  const upstream = await startFaultServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'video/mp4' })
    res.write('partial')
    // Intentionally hang with no more bytes and no end().
  })
  t.after(() => upstream.close())

  const proxy = new MediaProxy({
    getManifest: async () => null,
    allowedTestHost: '127.0.0.1',
    timeouts: {
      connectTimeoutMs: 2_000,
      idleTimeoutMs: 120,
      idleCheckIntervalMs: 30
    }
  })
  const baseUrl = await proxy.start()
  t.after(() => proxy.stop())

  const startedAt = Date.now()
  let failedOrAborted = false
  try {
    const res = await fetch(
      `${baseUrl}/media?v=stall1&u=${encodeURIComponent(`${upstream.baseUrl}/videoplayback?itag=18`)}`
    )
    await res.text()
  } catch {
    failedOrAborted = true
  }
  const elapsed = Date.now() - startedAt
  assert.equal(failedOrAborted, true)
  assert.ok(elapsed < 2_000, `expected idle abort quickly, took ${elapsed}ms`)
})

test('MediaProxy heals 403 via Stage A PO token refresh without invalidation storm', async (t) => {
  let token = 'old-pot'
  let invalidations = 0
  const upstream = await startFaultServer((req, res, url) => {
    if (url.searchParams.get('pot') !== 'fresh-pot') {
      res.writeHead(403)
      res.end('expired pot')
      return
    }
    const payload = Buffer.from('0123456789abcdef')
    const range = req.headers.range
    if (range === 'bytes=4-9') {
      res.writeHead(206, {
        'Content-Type': 'video/mp4',
        'Content-Range': `bytes 4-9/${payload.length}`,
        'Content-Length': '6'
      })
      res.end(payload.subarray(4, 10))
      return
    }
    res.writeHead(200, { 'Content-Length': String(payload.length) })
    res.end(payload)
  })
  t.after(() => upstream.close())

  const proxy = new MediaProxy({
    getManifest: async () => null,
    getPoToken: async () => token,
    invalidatePoToken: () => {
      invalidations++
      token = 'fresh-pot'
    },
    allowedTestHost: '127.0.0.1'
  })
  const baseUrl = await proxy.start()
  t.after(() => proxy.stop())

  const mediaUrl = `${baseUrl}/media?v=po1&u=${encodeURIComponent(`${upstream.baseUrl}/videoplayback?itag=140&pot=old-pot`)}`
  const [r1, r2] = await Promise.all([
    fetch(mediaUrl, { headers: { Range: 'bytes=4-9' } }),
    fetch(mediaUrl, { headers: { Range: 'bytes=4-9' } })
  ])
  assert.equal(r1.status, 206)
  assert.equal(r2.status, 206)
  assert.equal(await r1.text(), '456789')
  assert.equal(await r2.text(), '456789')
  assert.equal(r1.headers.get('x-viewflux-healed'), 'po-token-refreshed')
  assert.equal(invalidations, 1, 'per-video cooldown must prevent parallel invalidation storm')
})

test('MediaProxy heals expired signed URL (403 after PO refresh) seamlessly via StreamRegistry', async (t) => {
  const registry = new StreamRegistry()
  const upstream = await startFaultServer((req, res, url) => {
    if (url.searchParams.get('sig') !== 'NEW') {
      res.writeHead(403)
      res.end('expired signed url')
      return
    }
    const payload = Buffer.from('ABCDEFGHIJKLMNOP')
    assert.equal(req.headers.range, 'bytes=2-7')
    res.writeHead(206, {
      'Content-Type': 'video/webm',
      'Content-Range': `bytes 2-7/${payload.length}`,
      'Content-Length': '6'
    })
    res.end(payload.subarray(2, 8))
  })
  t.after(() => upstream.close())

  let refreshCount = 0
  const proxy = new MediaProxy({
    getManifest: async () => null,
    streamRegistry: registry,
    getPoToken: async () => 'same-pot',
    invalidatePoToken: () => undefined,
    refreshStreamUrls: async (videoId) => {
      refreshCount++
      const fresh = `${upstream.baseUrl}/videoplayback?itag=248&sig=NEW&pot=same-pot`
      registry.registerUrls(videoId, [fresh], { clientUsed: 'VISIONOS' })
      return { ok: true, clientUsed: 'VISIONOS', itags: ['248'] }
    },
    allowedTestHost: '127.0.0.1'
  })
  const baseUrl = await proxy.start()
  t.after(() => proxy.stop())

  const stale = `${upstream.baseUrl}/videoplayback?itag=248&sig=OLD&pot=same-pot`
  const res = await fetch(`${baseUrl}/media?v=url1&u=${encodeURIComponent(stale)}`, {
    headers: { Range: 'bytes=2-7' }
  })
  assert.equal(res.status, 206)
  assert.equal(await res.text(), 'CDEFGH')
  assert.equal(res.headers.get('x-viewflux-healed'), 'url-refreshed')
  assert.equal(refreshCount, 1)
})

test('MediaProxy signals manifest-changed when fallback client omits requested itag', async (t) => {
  const registry = new StreamRegistry()
  const upstream = await startFaultServer((_req, res) => {
    res.writeHead(403)
    res.end('dead')
  })
  t.after(() => upstream.close())

  const proxy = new MediaProxy({
    getManifest: async () => null,
    streamRegistry: registry,
    refreshStreamUrls: async (videoId) => {
      registry.registerUrls(videoId, [`${upstream.baseUrl}/videoplayback?itag=18&sig=NEW`], {
        clientUsed: 'ANDROID_VR'
      })
      return { ok: true, clientUsed: 'ANDROID_VR', itags: ['18'] }
    },
    allowedTestHost: '127.0.0.1'
  })
  const baseUrl = await proxy.start()
  t.after(() => proxy.stop())

  const res = await fetch(
    `${baseUrl}/media?v=mc1&u=${encodeURIComponent(`${upstream.baseUrl}/videoplayback?itag=248&sig=OLD`)}`
  )
  assert.equal(res.status, 409)
  assert.equal(res.headers.get('x-viewflux-recovery'), 'manifest-changed')
})

test('MediaProxy triggers proactive background refresh when expire= is within 5 minutes', async (t) => {
  const registry = new StreamRegistry()
  const upstream = await startFaultServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': '2' })
    res.end('OK')
  })
  t.after(() => upstream.close())

  let proactiveCalls = 0
  const proxy = new MediaProxy({
    getManifest: async () => null,
    streamRegistry: registry,
    refreshStreamUrls: async (videoId) => {
      proactiveCalls++
      const future = Math.floor(Date.now() / 1000) + 6 * 3600
      registry.registerUrls(
        videoId,
        [`${upstream.baseUrl}/videoplayback?itag=248&expire=${future}&sig=FRESH`],
        { clientUsed: 'VISIONOS' }
      )
      return { ok: true, clientUsed: 'VISIONOS', itags: ['248'] }
    },
    allowedTestHost: '127.0.0.1'
  })
  const baseUrl = await proxy.start()
  t.after(() => proxy.stop())

  const soonExp = Math.floor(Date.now() / 1000) + 60
  const expiringUrl = `${upstream.baseUrl}/videoplayback?itag=248&expire=${soonExp}&sig=OLD`
  const res = await fetch(`${baseUrl}/media?v=pro1&u=${encodeURIComponent(expiringUrl)}`)
  assert.equal(res.status, 200)
  assert.equal(await res.text(), 'OK')

  await new Promise((r) => setTimeout(r, 40))
  assert.equal(proactiveCalls, 1)
  assert.equal(registry.resolveFreshUrl('pro1', expiringUrl).replaced, true)
})

test('MediaProxy handles 429 Retry-After, 503 burst, 416 range, and blocks disallowed redirects', async (t) => {
  let rlHits = 0
  let burstHits = 0
  const upstream = await startFaultServer((_req, res, url) => {
    if (url.pathname === '/rl') {
      rlHits++
      if (rlHits === 1) {
        res.writeHead(429, { 'Retry-After': '0' })
        res.end('slow down')
        return
      }
      res.writeHead(200, { 'Content-Length': '2' })
      res.end('RL')
      return
    }
    if (url.pathname === '/burst') {
      burstHits++
      if (burstHits <= 2) {
        res.writeHead(503)
        res.end('busy')
        return
      }
      res.writeHead(200, { 'Content-Length': '2' })
      res.end('UP')
      return
    }
    if (url.pathname === '/redir-bad') {
      res.writeHead(302, { Location: 'https://evil.example.com/pwn' })
      res.end()
      return
    }
    res.writeHead(200, { 'Content-Length': '4' })
    res.end('0123')
  })
  t.after(() => upstream.close())

  const proxy = new MediaProxy({
    getManifest: async () => null,
    allowedTestHost: '127.0.0.1',
    timeouts: { backoffBaseMs: 20, backoffMaxMs: 60 }
  })
  const baseUrl = await proxy.start()
  t.after(() => proxy.stop())

  const rlRes = await fetch(`${baseUrl}/media?u=${encodeURIComponent(`${upstream.baseUrl}/rl`)}`)
  assert.equal(rlRes.status, 200)
  assert.equal(await rlRes.text(), 'RL')
  assert.equal(rlHits, 2)

  const burstRes = await fetch(`${baseUrl}/media?u=${encodeURIComponent(`${upstream.baseUrl}/burst`)}`)
  assert.equal(burstRes.status, 200)
  assert.equal(await burstRes.text(), 'UP')
  assert.equal(burstHits, 3)

  const badRedir = await fetch(
    `${baseUrl}/media?u=${encodeURIComponent(`${upstream.baseUrl}/redir-bad`)}`
  )
  assert.equal(badRedir.status, 403)

  const range416 = await fetch(
    `${baseUrl}/media?u=${encodeURIComponent(`${upstream.baseUrl}/data`)}`,
    { headers: { Range: 'bytes=100-200' } }
  )
  assert.equal(range416.status, 416)
})

test('MediaProxy terminates retries cleanly on permanent 404 (no infinite loop)', async (t) => {
  let upstreamHits = 0
  let refreshHits = 0
  const upstream = await startFaultServer((_req, res) => {
    upstreamHits++
    res.writeHead(404)
    res.end('not found')
  })
  t.after(() => upstream.close())

  const proxy = new MediaProxy({
    getManifest: async () => null,
    refreshStreamUrls: async () => {
      refreshHits++
      return { ok: false, clientUsed: null, itags: [], error: 'gone' }
    },
    allowedTestHost: '127.0.0.1'
  })
  const baseUrl = await proxy.start()
  t.after(() => proxy.stop())

  const res = await fetch(
    `${baseUrl}/media?v=gone1&u=${encodeURIComponent(`${upstream.baseUrl}/videoplayback?itag=248`)}`
  )
  assert.equal(res.status, 404)
  assert.equal(upstreamHits, 1)
  assert.equal(refreshHits, 1)
})

test('recoveryPolicy fixes Category.TEXT vs MANIFEST, respects slow links & offline, and escalates cleanly', () => {
  // Real Shaka enum values: TEXT = 2 (ignored), MANIFEST = 4 (recovered, NOT swallowed!)
  assert.equal(
    classifyShakaError({ category: SHAKA_CATEGORY_TEXT, code: 1001, severity: 2 }, false).kind,
    'text_nonfatal'
  )
  assert.equal(
    classifyShakaError(
      { category: SHAKA_CATEGORY_MANIFEST, code: SHAKA_CODE_HLS_EMPTY_MEDIA_PLAYLIST, severity: 2 },
      true
    ).kind,
    'live_gap'
  )
  assert.equal(
    classifyShakaError({ category: SHAKA_CATEGORY_MANIFEST, code: 4001, severity: 2 }, false).kind,
    'transient_network'
  )
  assert.equal(
    classifyShakaError(
      { category: SHAKA_CATEGORY_NETWORK, code: SHAKA_CODE_BAD_HTTP_STATUS, data: ['u', 403], severity: 2 },
      false
    ).kind,
    'auth_or_expired'
  )

  // Buffer-aware tier selection: 25s buffered on transient failure -> silent Tier 2 (no teardown!)
  const transient = classifyShakaError({ category: SHAKA_CATEGORY_NETWORK, code: 1002, severity: 2 }, false)
  assert.equal(
    selectRecoveryTier({
      classified: transient,
      bufferedAheadSec: 25,
      isOnline: true,
      isPlaying: true,
      backgroundRetriesUsed: 0,
      reloadsUsed: 0
    }),
    'background_retry'
  )
  // Offline pauses recovery instead of burning retries.
  assert.equal(
    selectRecoveryTier({
      classified: transient,
      bufferedAheadSec: 0,
      isOnline: false,
      isPlaying: true,
      backgroundRetriesUsed: 0,
      reloadsUsed: 0
    }),
    'ignore'
  )
  // Low buffer escalates to manifest reload, then fallback/fail once exhausted.
  assert.equal(
    selectRecoveryTier({
      classified: transient,
      bufferedAheadSec: 1,
      isOnline: true,
      isPlaying: true,
      backgroundRetriesUsed: 0,
      reloadsUsed: 0
    }),
    'reload_manifest'
  )
  assert.equal(
    selectRecoveryTier({
      classified: transient,
      bufferedAheadSec: 1,
      isOnline: true,
      isPlaying: true,
      backgroundRetriesUsed: 3,
      reloadsUsed: 3
    }),
    'fallback_or_fail'
  )

  // Slow-but-active network (bytes 2s ago) does NOT trip playhead watchdog at 8s!
  assert.deepEqual(
    shouldTriggerPlayheadWatchdog({
      status: 'ready',
      paused: false,
      ended: false,
      seeking: false,
      hidden: false,
      scrubbing: false,
      isOnline: true,
      isRecovering: false,
      reloadsExhausted: false,
      elapsedSinceProgressMs: 8_000,
      elapsedSinceNetworkActivityMs: 2_000,
      elapsedSinceLastRecoveryMs: 60_000,
      cooldownMs: 6_000,
      isLive: false
    }),
    { trigger: false, slowNotice: true }
  )
  // Dead network (no bytes for 15s) DOES trip playhead watchdog at 13s.
  assert.equal(
    shouldTriggerPlayheadWatchdog({
      status: 'ready',
      paused: false,
      ended: false,
      seeking: false,
      hidden: false,
      scrubbing: false,
      isOnline: true,
      isRecovering: false,
      reloadsExhausted: false,
      elapsedSinceProgressMs: 13_000,
      elapsedSinceNetworkActivityMs: 15_000,
      elapsedSinceLastRecoveryMs: 60_000,
      cooldownMs: 6_000,
      isLive: false
    }).trigger,
    true
  )
  // Paused buffering never triggers stall watchdog.
  assert.equal(
    shouldTriggerStallWatchdog({
      kind: 'buffering',
      paused: true,
      ended: false,
      scrubbing: false,
      isOnline: true,
      isRecovering: false,
      elapsedMs: 60_000,
      elapsedSinceNetworkActivityMs: 60_000,
      isLive: false
    }),
    false
  )

  // RecoveryBudget caps attempts and resets cleanly.
  const budget = new RecoveryBudget(2, 2, 60_000)
  assert.equal(budget.recordReload(1000), 1)
  assert.equal(budget.recordReload(2000), 2)
  assert.equal(budget.canReload(3000), false)
  assert.equal(budget.canReload(70_000), true) // sliding window expires old events
  budget.reset()
  assert.equal(budget.getReloadCount(3000), 0)

  // Buffer-ahead & resume clamping.
  assert.equal(getBufferedAheadSeconds([[0, 10], [20, 40]], 5), 5)
  assert.equal(clampResumePosition(120, 120.2, false), 118.7)
  assert.equal(clampResumePosition(120, 0, true), -2)

  // Shaka HttpPluginUtils.makeResponse puts headers at data[3].
  assert.equal(
    classifyShakaError(
      {
        category: SHAKA_CATEGORY_NETWORK,
        code: SHAKA_CODE_BAD_HTTP_STATUS,
        data: ['u', 409, 'changed', { 'x-viewflux-recovery': 'manifest-changed' }],
        severity: 1
      },
      false
    ).kind,
    'manifest_changed'
  )
})

test('ExternalPoProvider validates URLs, trims tokens, and caches working endpoint', async (t) => {
  const { ExternalPoProvider } = await import('../src/main/youtube/pot/externalProvider')
  assert.equal(await new ExternalPoProvider('javascript:alert(1)').getPoToken('vid'), null)

  let calls = 0
  const srv = await startFaultServer((req, res, url) => {
    calls++
    if (url.pathname === '/token' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ poToken: '  tok-trimmed  ' }))
      return
    }
    res.writeHead(404)
    res.end()
  })
  t.after(() => srv.close())

  const provider = new ExternalPoProvider(`${srv.baseUrl}?ignored=1#hash`)
  assert.equal(await provider.getPoToken('abc'), 'tok-trimmed')
  const callsAfterFirst = calls
  assert.equal(await provider.getPoToken('def'), 'tok-trimmed')
  assert.equal(calls, callsAfterFirst + 1, 'cached preferred endpoint should hit in 1 request')
})

test('MediaProxy cancels pending 429 retry backoff immediately when client aborts', async (t) => {
  let upstreamHits = 0
  const upstream = await startFaultServer((_req, res) => {
    upstreamHits++
    res.writeHead(429, { 'Retry-After': '10' })
    res.end('rate limited')
  })
  t.after(() => upstream.close())

  const proxy = new MediaProxy({
    getManifest: async () => null,
    allowedTestHost: '127.0.0.1'
  })
  const baseUrl = await proxy.start()
  t.after(() => proxy.stop())

  const ac = new AbortController()
  const startedAt = Date.now()
  setTimeout(() => ac.abort(), 80)
  await assert.rejects(() =>
    fetch(`${baseUrl}/media?u=${encodeURIComponent(`${upstream.baseUrl}/slow-rl`)}`, {
      signal: ac.signal
    })
  )
  await new Promise((r) => setTimeout(r, 80))
  const elapsed = Date.now() - startedAt
  assert.ok(elapsed < 1_000, `expected immediate abort during backoff, took ${elapsed}ms`)
  assert.equal(upstreamHits, 1)
})

test('urlFingerprint ignores cpn/pot/_t so healthy DASH URLs never trigger spurious TRANSPARENT_HEAL swaps', async (t) => {
  const exp = Math.floor((Date.now() + 3600_000) / 1000)
  const rawUrl = `https://rr1.googlevideo.com/videoplayback?itag=399&expire=${exp}&sig=SAME`
  const dashUrl = `${rawUrl}&cpn=ABC123NONCE&pot=TOK1`

  assert.equal(urlFingerprint(rawUrl), urlFingerprint(dashUrl))
  assert.equal(
    urlFingerprint(`${dashUrl}&_t=111`),
    urlFingerprint(`${rawUrl}&cpn=OTHER999&pot=TOK2&_t=222`)
  )

  const registry = new StreamRegistry()
  // Same precedence as ManifestService: raw first, toDash URL second.
  registry.registerUrls('vid-cpn', [rawUrl, dashUrl], { clientUsed: 'VISIONOS' })
  const resolved = registry.resolveFreshUrl('vid-cpn', dashUrl)
  assert.equal(resolved.replaced, false)
  assert.equal(resolved.url, dashUrl)

  const receivedUrls: string[] = []
  const upstream = await startFaultServer((req, res) => {
    receivedUrls.push(req.url ?? '')
    res.writeHead(206, {
      'Content-Type': 'video/mp4',
      'Content-Range': 'bytes 0-3/4',
      'Content-Length': '4'
    })
    res.end('abcd')
  })
  t.after(() => upstream.close())

  const localRaw = `${upstream.baseUrl}/videoplayback?itag=399&expire=${exp}&sig=SAME`
  const localDash = `${localRaw}&cpn=KEEPME`
  const localRegistry = new StreamRegistry()
  localRegistry.registerUrls('vid-live', [localRaw, localDash], { clientUsed: 'VISIONOS' })

  const events: string[] = []
  const proxy = new MediaProxy({
    getManifest: async () => null,
    streamRegistry: localRegistry,
    allowedTestHost: '127.0.0.1',
    onDebugLog: (e) => events.push(e.action)
  })
  const baseUrl = await proxy.start()
  t.after(() => proxy.stop())

  const resp = await fetch(`${baseUrl}/media?v=vid-live&u=${encodeURIComponent(localDash)}`, {
    headers: { Range: 'bytes=0-3' }
  })
  assert.equal(resp.status, 206)
  assert.equal(resp.headers.get('x-viewflux-healed'), null)
  assert.ok(!events.includes('TRANSPARENT_HEAL'), 'should not emit spurious TRANSPARENT_HEAL')
  assert.ok(receivedUrls[0]?.includes('cpn=KEEPME'), `cpn must stay intact, got ${receivedUrls[0]}`)
})

test('MediaProxy avoids preferAlternateClient downgrade and marks both original and redirected URLs dead on 403', async (t) => {
  const exp = Math.floor((Date.now() + 3600_000) / 1000)
  let refreshOptsSeen: Record<string, unknown> | null = null
  const upstream = await startFaultServer((_req, res, url) => {
    if (url.pathname === '/orig') {
      res.writeHead(302, { Location: `${upstream.baseUrl}/edge?itag=248&expire=${exp}&sig=DEADEDGE` })
      res.end()
      return
    }
    if (url.pathname === '/edge') {
      res.writeHead(403)
      res.end('forbidden')
      return
    }
    if (url.pathname === '/fresh') {
      res.writeHead(206, {
        'Content-Type': 'video/mp4',
        'Content-Range': 'bytes 0-3/4',
        'Content-Length': '4'
      })
      res.end('WXYZ')
      return
    }
    res.writeHead(404)
    res.end()
  })
  t.after(() => upstream.close())

  const origUrl = `${upstream.baseUrl}/orig?itag=248&expire=${exp}&sig=DEADORIG`
  const edgeUrl = `${upstream.baseUrl}/edge?itag=248&expire=${exp}&sig=DEADEDGE`
  const freshUrl = `${upstream.baseUrl}/fresh?itag=248&expire=${exp + 3600}&sig=FRESH&cpn=NEW`
  const registry = new StreamRegistry()
  registry.registerUrls('vid-403', [origUrl], { clientUsed: 'VISIONOS' })

  const proxy = new MediaProxy({
    getManifest: async () => null,
    streamRegistry: registry,
    allowedTestHost: '127.0.0.1',
    refreshStreamUrls: async (_id, opts) => {
      refreshOptsSeen = (opts ?? {}) as Record<string, unknown>
      registry.registerUrls('vid-403', [freshUrl], { clientUsed: 'VISIONOS' })
      return { ok: true, clientUsed: 'VISIONOS', itags: ['248'] }
    }
  })
  const baseUrl = await proxy.start()
  t.after(() => proxy.stop())

  const resp = await fetch(`${baseUrl}/media?v=vid-403&u=${encodeURIComponent(origUrl)}`, {
    headers: { Range: 'bytes=0-3' }
  })
  assert.equal(resp.status, 206)
  assert.equal(await resp.text(), 'WXYZ')
  assert.equal(resp.headers.get('x-viewflux-healed'), 'url-refreshed')
  assert.ok(refreshOptsSeen, 'refreshStreamUrls should have been called')
  assert.equal(refreshOptsSeen!['preferAlternateClient'], undefined)
  assert.equal(registry.isUrlDead('vid-403', origUrl), true, 'original MPD URL must be marked dead')
  assert.equal(registry.isUrlDead('vid-403', edgeUrl), true, 'redirected edge URL must be marked dead')
})

test('MediaProxy skips coldstart PO tokens and attaches authentic botguard tokens once warmed', async (t) => {
  const seenPots: (string | null)[] = []
  const upstream = await startFaultServer((_req, res, url) => {
    seenPots.push(url.searchParams.get('pot'))
    res.writeHead(206, {
      'Content-Type': 'video/mp4',
      'Content-Range': 'bytes 0-1/2',
      'Content-Length': '2'
    })
    res.end('ok')
  })
  t.after(() => upstream.close())

  let source: 'coldstart' | 'botguard' = 'coldstart'
  const proxy = new MediaProxy({
    getManifest: async () => null,
    allowedTestHost: '127.0.0.1',
    getPoTokenInfo: async () => ({
      token: source === 'coldstart' ? 'FAKE_COLD' : 'REAL_BG',
      source
    })
  })
  const baseUrl = await proxy.start()
  t.after(() => proxy.stop())

  const mediaUrl = `${upstream.baseUrl}/videoplayback?itag=248&cpn=NONCE`
  await fetch(`${baseUrl}/media?v=vid-po&u=${encodeURIComponent(mediaUrl)}`, {
    headers: { Range: 'bytes=0-1' }
  })
  source = 'botguard'
  await fetch(`${baseUrl}/media?v=vid-po&u=${encodeURIComponent(mediaUrl)}`, {
    headers: { Range: 'bytes=0-1' }
  })
  assert.deepEqual(seenPots, [null, 'REAL_BG'])
})

test('ManifestService and VideoService parse cleanly under Node strip-only TypeScript', async () => {
  const { readFile } = await import('node:fs/promises')
  const { stripTypeScriptTypes } = await import('node:module')
  for (const rel of ['src/main/youtube/manifest.ts', 'src/main/youtube/video.ts']) {
    const source = await readFile(rel, 'utf8')
    const stripped = stripTypeScriptTypes(source, { mode: 'strip', sourceUrl: rel })
    assert.ok(stripped.length > 0, `${rel} should strip cleanly without parameter properties`)
  }
  const manifestSrc = await readFile('src/main/youtube/manifest.ts', 'utf8')
  assert.match(manifestSrc, /const CLIENT_PRIORITY = \[CLIENT\] as const/)
  assert.match(manifestSrc, /\[\.\.\.collectFormatUrls\(info\),\s*\.\.\.extractedUrls\]/)
})

test('StreamRegistry isolates distinct audio tracks sharing itag=140 via xtags', () => {
  const exp = Math.floor((Date.now() + 3600_000) / 1000)
  const normal = `https://rr1.googlevideo.com/videoplayback?itag=140&expire=${exp}&sig=NORM&lmt=1`
  const drc = `https://rr1.googlevideo.com/videoplayback?itag=140&xtags=drc%3D1&expire=${exp}&sig=DRC&lmt=2`
  const registry = new StreamRegistry()
  registry.registerUrls('vid-multi', [normal, drc], { clientUsed: 'VISIONOS' })
  assert.equal(registry.resolveFreshUrl('vid-multi', normal).replaced, false)
  assert.equal(registry.resolveFreshUrl('vid-multi', drc).replaced, false)
  assert.equal(registry.hasFormat('vid-multi', normal), true)
  assert.equal(registry.hasFormat('vid-multi', drc), true)
  assert.equal(registry.hasItag('vid-multi', '140'), true)
})

test('MediaProxy strips rejected pot= on 403, suppresses it for the video, and notifies onPoTokenRejected', async (t) => {
  const exp = Math.floor((Date.now() + 3600_000) / 1000)
  let rejectedVideo: string | null = null
  const seenPots: (string | null)[] = []
  const upstream = await startFaultServer((_req, res, url) => {
    const pot = url.searchParams.get('pot')
    seenPots.push(pot)
    if (pot) {
      res.writeHead(403)
      res.end('bad pot')
      return
    }
    res.writeHead(206, {
      'Content-Type': 'video/mp4',
      'Content-Range': 'bytes 0-1/2',
      'Content-Length': '2'
    })
    res.end('ok')
  })
  t.after(() => upstream.close())

  const registry = new StreamRegistry()
  const proxy = new MediaProxy({
    getManifest: async () => null,
    streamRegistry: registry,
    allowedTestHost: '127.0.0.1',
    getPoTokenInfo: async () => ({ token: 'BAD_BG_TOKEN', source: 'botguard' }),
    onPoTokenRejected: (vid) => { rejectedVideo = vid }
  })
  const baseUrl = await proxy.start()
  t.after(() => proxy.stop())

  const u = `${upstream.baseUrl}/videoplayback?itag=248&expire=${exp}&cpn=ABC`
  const r1 = await fetch(`${baseUrl}/media?v=vid-badpot&u=${encodeURIComponent(u)}`, {
    headers: { Range: 'bytes=0-1' }
  })
  assert.equal(r1.status, 206)
  assert.equal(r1.headers.get('x-viewflux-healed'), 'pot-stripped')
  assert.equal(rejectedVideo, 'vid-badpot')
  assert.equal(registry.isPoTokenSuppressed('vid-badpot'), true)

  // Second request must go straight through without pot= (zero extra 403 round-trip).
  const r2 = await fetch(`${baseUrl}/media?v=vid-badpot&u=${encodeURIComponent(u)}`, {
    headers: { Range: 'bytes=0-1' }
  })
  assert.equal(r2.status, 206)
  assert.equal(r2.headers.get('x-viewflux-healed'), null)
  assert.deepEqual(seenPots, ['BAD_BG_TOKEN', null, null])
})
