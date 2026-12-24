/**
 * Pure HTTP retry, timeout, backoff, and Range-header policies for MediaProxy.
 *
 * Kept free of Electron / Node server dependencies so every branch can be
 * verified deterministically under unit and fault-injection tests.
 */

export const UPSTREAM_CONNECT_TIMEOUT_MS = 15_000
export const STREAM_IDLE_TIMEOUT_MS = 20_000
export const LIVE_IDLE_TIMEOUT_MS = 12_000
export const IDLE_CHECK_INTERVAL_MS = 2_000
export const MAX_TRANSIENT_ATTEMPTS = 3
export const MAX_RETRY_AFTER_MS = 10_000
export const MIN_RETRY_AFTER_MS = 500

export type UpstreamStatusClass =
  | 'ok'
  | 'auth_or_expired'
  | 'rate_limited'
  | 'transient'
  | 'not_found'
  | 'fatal'

/**
 * Classifies an upstream HTTP response so the proxy never wastes retries
 * hammering a dead signed URL (SmartTube lesson) while staying patient on
 * transient server errors and rate limits.
 */
export function classifyUpstreamStatus(status: number): UpstreamStatusClass {
  if (status >= 200 && status < 300) return 'ok'
  if (status === 403 || status === 410) return 'auth_or_expired'
  if (status === 429) return 'rate_limited'
  if (status === 404) return 'not_found'
  if (status === 408 || status === 500 || status === 502 || status === 503 || status === 504) {
    return 'transient'
  }
  return 'fatal'
}

/**
 * Parses an HTTP `Retry-After` header (delta seconds or HTTP-date) and clamps
 * it to a safe range so servers cannot stall recovery indefinitely.
 */
export function parseRetryAfterMs(
  header: string | null | undefined,
  maxMs: number = MAX_RETRY_AFTER_MS,
  now: number = Date.now()
): number | null {
  if (!header) return null
  const trimmed = header.trim()
  if (!trimmed) return null

  if (/^\d+$/.test(trimmed)) {
    const secs = Number.parseInt(trimmed, 10)
    if (!Number.isFinite(secs) || secs < 0) return null
    return Math.min(maxMs, Math.max(MIN_RETRY_AFTER_MS, secs * 1000))
  }

  const parsedDate = Date.parse(trimmed)
  if (Number.isNaN(parsedDate)) return null
  const delta = parsedDate - now
  if (delta <= 0) return MIN_RETRY_AFTER_MS
  return Math.min(maxMs, Math.max(MIN_RETRY_AFTER_MS, delta))
}

/**
 * Computes jittered exponential backoff delay in milliseconds.
 * Jitter avoids thundering-herd retries across parallel audio + video tracks.
 */
export function computeBackoffMs(
  attempt: number,
  baseMs = 400,
  maxMs = 6_000,
  jitter = 0.25,
  rng: () => number = Math.random
): number {
  const safeAttempt = Math.max(0, attempt)
  const exp = Math.min(maxMs, baseMs * 2 ** safeAttempt)
  if (jitter <= 0) return Math.round(exp)
  const factor = 1 + (rng() * 2 - 1) * jitter
  return Math.max(100, Math.round(Math.min(maxMs, exp * factor)))
}

/**
 * Abort-aware sleep that resolves `true` after `ms` or `false` immediately if
 * `signal` aborts, leaving no dangling timers or listeners.
 */
export function sleepAbortable(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false)
  if (ms <= 0) return Promise.resolve(true)
  return new Promise<boolean>((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      resolve(false)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve(true)
    }, ms)
    timer.unref?.()
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export type ParsedRange =
  | { kind: 'bounds'; start: number; end?: number }
  | { kind: 'suffix'; length: number }
  | { kind: 'invalid' }

/**
 * Parses single-range HTTP `Range` request headers (`bytes=start-end`,
 * `bytes=start-`, `bytes=-suffix`). Multi-range requests are treated as invalid
 * so we never fabricate corrupted single-range 206 headers.
 */
export function parseRangeRequest(rangeHeader: string | string[] | undefined): ParsedRange | null {
  if (typeof rangeHeader !== 'string') return null
  const trimmed = rangeHeader.trim()
  if (!trimmed) return null

  const bounds = /^bytes=(\d+)-(\d+)?$/i.exec(trimmed)
  if (bounds) {
    const start = Number.parseInt(bounds[1], 10)
    if (!Number.isFinite(start) || start < 0) return { kind: 'invalid' }
    if (bounds[2] === undefined) return { kind: 'bounds', start }
    const end = Number.parseInt(bounds[2], 10)
    if (!Number.isFinite(end) || end < start) return { kind: 'invalid' }
    return { kind: 'bounds', start, end }
  }

  const suffix = /^bytes=-(\d+)$/i.exec(trimmed)
  if (suffix) {
    const length = Number.parseInt(suffix[1], 10)
    if (!Number.isFinite(length) || length <= 0) return { kind: 'invalid' }
    return { kind: 'suffix', length }
  }

  return { kind: 'invalid' }
}

export interface ResolvedRange {
  start: number
  end: number
  contentLength: number
}

/**
 * Resolves a parsed range against an upstream `totalSize`, clamping `end` to
 * `totalSize - 1` and flagging unsatisfiable ranges for HTTP 416.
 */
export function resolveRangeSlice(
  parsed: ParsedRange,
  totalSize: number | undefined
): ResolvedRange | 'unsatisfiable' | 'unknown_total' {
  if (parsed.kind === 'invalid') return 'unsatisfiable'
  if (totalSize === undefined || !Number.isFinite(totalSize) || totalSize < 0) {
    return parsed.kind === 'bounds' ? 'unknown_total' : 'unsatisfiable'
  }
  if (totalSize === 0) return 'unsatisfiable'

  if (parsed.kind === 'suffix') {
    const len = Math.min(parsed.length, totalSize)
    const start = totalSize - len
    return { start, end: totalSize - 1, contentLength: len }
  }

  if (parsed.start >= totalSize) return 'unsatisfiable'
  const end = parsed.end !== undefined ? Math.min(parsed.end, totalSize - 1) : totalSize - 1
  if (end < parsed.start) return 'unsatisfiable'
  return { start: parsed.start, end, contentLength: end - parsed.start + 1 }
}

/**
 * Returns `true` for live manifest/segment paths where tighter idle detection
 * keeps the player closer to the live edge.
 */
export function isLiveStreamPath(url: URL): boolean {
  const path = url.pathname
  return (
    path.includes('/sq/') ||
    path.includes('/hls_playlist/') ||
    path.includes('/dash/id/') ||
    path.includes('/govp/') ||
    path.includes('/goap/') ||
    url.searchParams.get('live') === '1'
  )
}
