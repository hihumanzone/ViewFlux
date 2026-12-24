/**
 * Pure, deterministic playback recovery policy for Shaka Player.
 *
 * Keeps slow-connection patience rules, Shaka error classification, buffer-headroom
 * tier selection, and sliding-window circuit breaking free of React/DOM hooks so
 * every edge case can be unit tested directly.
 */

/** Shaka `Error.Category` constants (verified against shaka-player@5.2.12). */
export const SHAKA_CATEGORY_NETWORK = 1
export const SHAKA_CATEGORY_TEXT = 2
export const SHAKA_CATEGORY_MEDIA = 3
export const SHAKA_CATEGORY_MANIFEST = 4
export const SHAKA_CATEGORY_STREAMING = 5

/** Shaka `Error.Code` constants (verified against shaka-player@5.2.12). */
export const SHAKA_CODE_BAD_HTTP_STATUS = 1001
export const SHAKA_CODE_HTTP_ERROR = 1002
export const SHAKA_CODE_TIMEOUT = 1003
export const SHAKA_CODE_SEGMENT_MISSING = 1011
export const SHAKA_CODE_HLS_EMPTY_MEDIA_PLAYLIST = 4053
export const SHAKA_CODE_LOAD_INTERRUPTED = 7000

/** Custom sentinel attached by `createRangeResponseFilter` on proxy `X-ViewFlux-Recovery: manifest-changed`. */
export const MANIFEST_CHANGED_SENTINEL = 'viewflux:manifest-changed'

export const BACKGROUND_BUFFER_THRESHOLD_SEC = 3
export const PROACTIVE_PRELOAD_WARN_SEC = 10
export const SLOW_NOTICE_MS = 6_000

export const WATCHDOG_PLAYHEAD_NO_NETWORK_MS = 12_000
export const WATCHDOG_PLAYHEAD_HARD_MS = 28_000
export const WATCHDOG_BUFFERING_NO_NETWORK_MS = 18_000
export const WATCHDOG_BUFFERING_HARD_MS = 38_000
export const WATCHDOG_SEEK_NO_NETWORK_MS = 14_000
export const WATCHDOG_SEEK_HARD_MS = 30_000
export const WATCHDOG_NETWORK_ACTIVE_WINDOW_MS = 10_000

export type ClassifiedErrorKind =
  | 'load_interrupted'
  | 'text_nonfatal'
  | 'manifest_changed'
  | 'auth_or_expired'
  | 'rate_limited'
  | 'transient_network'
  | 'media_decode'
  | 'live_gap'
  | 'fatal'

export interface ClassifiedShakaError {
  kind: ClassifiedErrorKind
  code?: number
  httpStatus?: number
  category?: number
  severity: number
  recoverable: boolean
  /** True when we should NOT waste extra retries on the exact same URL. */
  skipBackgroundRetry: boolean
}

export function extractHttpStatusFromShakaError(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') return undefined
  const rec = err as { code?: unknown; data?: unknown }
  if (rec.code === SHAKA_CODE_BAD_HTTP_STATUS && Array.isArray(rec.data)) {
    const status = rec.data[1]
    if (typeof status === 'number' && Number.isFinite(status) && status >= 100 && status <= 599) {
      return status
    }
  }
  return undefined
}

function hasManifestChangedMarker(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const rec = err as { message?: unknown; data?: unknown }
  if (typeof rec.message === 'string' && rec.message.includes(MANIFEST_CHANGED_SENTINEL)) {
    return true
  }
  if (Array.isArray(rec.data)) {
    for (const item of rec.data) {
      if (typeof item === 'string' && item.includes(MANIFEST_CHANGED_SENTINEL)) return true
      // Shaka `HttpPluginUtils.makeResponse` places response headers at `data[3]`.
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        for (const [k, v] of Object.entries(item as Record<string, unknown>)) {
          if (k.toLowerCase() === 'x-viewflux-recovery' && v === 'manifest-changed') {
            return true
          }
        }
      }
    }
  }
  return false
}

const RECOVERABLE_MEDIA_CODES = new Set([3014, 3015, 3016, 3017, 3018, 3019])
const RECOVERABLE_NETWORK_CODES = new Set([
  SHAKA_CODE_BAD_HTTP_STATUS,
  SHAKA_CODE_HTTP_ERROR,
  SHAKA_CODE_TIMEOUT,
  1010
])

/**
 * Correctly classifies Shaka errors using the real enum values (`TEXT = 2`,
 * `MANIFEST = 4`), eliminating the previous bug where manifest errors were
 * swallowed as subtitle failures.
 */
export function classifyShakaError(err: unknown, isLive: boolean): ClassifiedShakaError {
  const rec = (err && typeof err === 'object' ? err : {}) as {
    code?: number
    category?: number
    severity?: number
    data?: unknown
  }
  const code = typeof rec.code === 'number' ? rec.code : undefined
  const category = typeof rec.category === 'number' ? rec.category : undefined
  const severity = typeof rec.severity === 'number' ? rec.severity : 2
  const httpStatus = extractHttpStatusFromShakaError(err)

  if (code === SHAKA_CODE_LOAD_INTERRUPTED) {
    return { kind: 'load_interrupted', code, category, severity, recoverable: false, skipBackgroundRetry: true }
  }

  // Shaka `Error.Category.TEXT === 2` (NOT 4 — 4 is MANIFEST!).
  if (category === SHAKA_CATEGORY_TEXT) {
    return { kind: 'text_nonfatal', code, httpStatus, category, severity, recoverable: false, skipBackgroundRetry: true }
  }

  if (hasManifestChangedMarker(err) || httpStatus === 409) {
    return { kind: 'manifest_changed', code, httpStatus, category, severity, recoverable: true, skipBackgroundRetry: true }
  }

  if (httpStatus === 403 || httpStatus === 410) {
    return { kind: 'auth_or_expired', code, httpStatus, category, severity, recoverable: true, skipBackgroundRetry: true }
  }

  if (httpStatus === 429) {
    return { kind: 'rate_limited', code, httpStatus, category, severity, recoverable: true, skipBackgroundRetry: false }
  }

  if (isLive && (code === SHAKA_CODE_SEGMENT_MISSING || code === SHAKA_CODE_HLS_EMPTY_MEDIA_PLAYLIST)) {
    return { kind: 'live_gap', code, httpStatus, category, severity, recoverable: true, skipBackgroundRetry: false }
  }

  if (code !== undefined && RECOVERABLE_MEDIA_CODES.has(code)) {
    return { kind: 'media_decode', code, httpStatus, category, severity, recoverable: true, skipBackgroundRetry: true }
  }

  if (
    code === undefined ||
    RECOVERABLE_NETWORK_CODES.has(code) ||
    category === SHAKA_CATEGORY_MANIFEST ||
    (httpStatus !== undefined && (httpStatus >= 500 || httpStatus === 408))
  ) {
    // A plain 404 on VOD after the proxy already tried 1 URL refresh is usually permanent.
    if (httpStatus === 404 && !isLive) {
      return { kind: 'fatal', code, httpStatus, category, severity, recoverable: false, skipBackgroundRetry: true }
    }
    return { kind: 'transient_network', code, httpStatus, category, severity, recoverable: true, skipBackgroundRetry: false }
  }

  return { kind: 'fatal', code, httpStatus, category, severity, recoverable: false, skipBackgroundRetry: true }
}

/**
 * Computes contiguous buffered seconds ahead of `currentTime`.
 */
export function getBufferedAheadSeconds(
  ranges: readonly [number, number][],
  currentTime: number
): number {
  let ahead = 0
  for (const [start, end] of ranges) {
    if (currentTime >= start - 0.25 && currentTime <= end) {
      ahead = Math.max(ahead, end - currentTime)
    }
  }
  return Math.max(0, ahead)
}

export type RecoveryTier = 'ignore' | 'background_retry' | 'reload_manifest' | 'fallback_or_fail'

export interface RecoveryDecisionInput {
  classified: ClassifiedShakaError
  bufferedAheadSec: number
  isOnline: boolean
  isPlaying: boolean
  backgroundRetriesUsed: number
  reloadsUsed: number
  maxBackgroundRetries?: number
  maxReloads?: number
}

/**
 * Selects the least-disruptive recovery tier:
 * - While offline: pause recovery (don't burn retry budget).
 * - While buffered ahead (> 3s) on a recoverable network failure: refresh URLs
 *   and call `player.retryStreaming()` in the background with ZERO buffer wipe!
 * - Only escalate to `player.load()` when background retries are exhausted,
 *   buffer is critically low, manifest changed, or decoding failed.
 */
export function selectRecoveryTier(input: RecoveryDecisionInput): RecoveryTier {
  const {
    classified,
    bufferedAheadSec,
    isOnline,
    backgroundRetriesUsed,
    reloadsUsed,
    maxBackgroundRetries = 3,
    maxReloads = 3
  } = input

  if (classified.kind === 'load_interrupted' || classified.kind === 'text_nonfatal') {
    return 'ignore'
  }
  if (!isOnline) {
    return 'ignore'
  }
  if (!classified.recoverable) {
    return 'fallback_or_fail'
  }

  const hasBufferHeadroom = bufferedAheadSec > BACKGROUND_BUFFER_THRESHOLD_SEC
  if (
    !classified.skipBackgroundRetry &&
    hasBufferHeadroom &&
    backgroundRetriesUsed < maxBackgroundRetries
  ) {
    return 'background_retry'
  }

  if (reloadsUsed < maxReloads) {
    return 'reload_manifest'
  }

  return 'fallback_or_fail'
}

export interface WatchdogSnapshot {
  status: 'loading' | 'ready' | 'error'
  paused: boolean
  ended: boolean
  seeking: boolean
  hidden: boolean
  scrubbing: boolean
  isOnline: boolean
  isRecovering: boolean
  reloadsExhausted: boolean
  elapsedSinceProgressMs: number
  elapsedSinceNetworkActivityMs: number
  elapsedSinceLastRecoveryMs: number
  cooldownMs: number
  isLive: boolean
}

/**
 * Determines whether the playhead watchdog should intervene.
 * Distinguishes slow-but-active downloads from truly frozen/dead connections.
 */
export function shouldTriggerPlayheadWatchdog(snap: WatchdogSnapshot): {
  trigger: boolean
  slowNotice: boolean
  reason?: string
} {
  if (snap.status !== 'ready') return { trigger: false, slowNotice: false }
  if (snap.paused || snap.ended || snap.hidden || snap.scrubbing) {
    return { trigger: false, slowNotice: false }
  }
  if (!snap.isOnline || snap.isRecovering || snap.reloadsExhausted) {
    return { trigger: false, slowNotice: false }
  }
  if (snap.elapsedSinceProgressMs < SLOW_NOTICE_MS) {
    return { trigger: false, slowNotice: false }
  }
  if (snap.elapsedSinceLastRecoveryMs < snap.cooldownMs) {
    return { trigger: false, slowNotice: true }
  }

  const networkActive = snap.elapsedSinceNetworkActivityMs < WATCHDOG_NETWORK_ACTIVE_WINDOW_MS
  const noNetLimit = snap.isLive ? 9_000 : WATCHDOG_PLAYHEAD_NO_NETWORK_MS
  const hardLimit = snap.isLive ? 20_000 : WATCHDOG_PLAYHEAD_HARD_MS

  if (!networkActive && snap.elapsedSinceProgressMs >= noNetLimit) {
    return {
      trigger: true,
      slowNotice: false,
      reason: `silent stall: no playback or network progress for ${(snap.elapsedSinceProgressMs / 1000).toFixed(0)}s`
    }
  }
  if (snap.elapsedSinceProgressMs >= hardLimit) {
    return {
      trigger: true,
      slowNotice: false,
      reason: `silent stall: frozen for ${(snap.elapsedSinceProgressMs / 1000).toFixed(0)}s even with slow network activity`
    }
  }
  return { trigger: false, slowNotice: true }
}

/**
 * Determines whether the buffering/seek watchdog should fire, staying patient
 * whenever bytes are actively arriving on a slow connection.
 */
export function shouldTriggerStallWatchdog(opts: {
  kind: 'buffering' | 'seek'
  paused: boolean
  ended: boolean
  scrubbing: boolean
  isOnline: boolean
  isRecovering: boolean
  elapsedMs: number
  elapsedSinceNetworkActivityMs: number
  isLive: boolean
}): boolean {
  if (opts.ended || opts.scrubbing || !opts.isOnline || opts.isRecovering) return false
  if (opts.kind === 'buffering' && opts.paused) return false
  const networkActive = opts.elapsedSinceNetworkActivityMs < WATCHDOG_NETWORK_ACTIVE_WINDOW_MS

  if (opts.kind === 'buffering') {
    const noNet = opts.isLive ? 12_000 : WATCHDOG_BUFFERING_NO_NETWORK_MS
    const hard = opts.isLive ? 24_000 : WATCHDOG_BUFFERING_HARD_MS
    return (!networkActive && opts.elapsedMs >= noNet) || opts.elapsedMs >= hard
  }

  // Seek stall: be extra patient when paused (user is scrubbing on a slow link).
  const pausedBonus = opts.paused ? 10_000 : 0
  const noNet = (opts.isLive ? 10_000 : WATCHDOG_SEEK_NO_NETWORK_MS) + pausedBonus
  const hard = (opts.isLive ? 22_000 : WATCHDOG_SEEK_HARD_MS) + pausedBonus
  return (!networkActive && opts.elapsedMs >= noNet) || opts.elapsedMs >= hard
}

/**
 * Bounded sliding-window retry budget guaranteeing playback recovery can never
 * spin forever, while naturally recovering capacity once playback stabilizes.
 */
export class RecoveryBudget {
  private backgroundEvents: number[] = []
  private reloadEvents: number[] = []
  private lastRecoveryAt = 0
  readonly maxBackgroundRetries: number
  readonly maxReloads: number
  private readonly windowMs: number

  constructor(maxBackgroundRetries = 3, maxReloads = 3, windowMs = 120_000) {
    this.maxBackgroundRetries = maxBackgroundRetries
    this.maxReloads = maxReloads
    this.windowMs = windowMs
  }

  private prune(now: number): void {
    this.backgroundEvents = this.backgroundEvents.filter((t) => now - t < this.windowMs)
    this.reloadEvents = this.reloadEvents.filter((t) => now - t < this.windowMs)
  }

  getBackgroundCount(now = Date.now()): number {
    this.prune(now)
    return this.backgroundEvents.length
  }

  getReloadCount(now = Date.now()): number {
    this.prune(now)
    return this.reloadEvents.length
  }

  getLastRecoveryAt(): number {
    return this.lastRecoveryAt
  }

  getCooldownMs(now = Date.now()): number {
    const count = this.getReloadCount(now)
    return Math.min(20_000, 6_000 + count * 3_500)
  }

  canBackgroundRetry(now = Date.now()): boolean {
    this.prune(now)
    return this.backgroundEvents.length < this.maxBackgroundRetries
  }

  canReload(now = Date.now()): boolean {
    this.prune(now)
    return this.reloadEvents.length < this.maxReloads
  }

  recordBackgroundRetry(now = Date.now()): number {
    this.prune(now)
    this.backgroundEvents.push(now)
    this.lastRecoveryAt = now
    return this.backgroundEvents.length
  }

  recordReload(now = Date.now()): number {
    this.prune(now)
    this.reloadEvents.push(now)
    this.lastRecoveryAt = now
    return this.reloadEvents.length
  }

  /** Called on confirmed sustained forward playback, manual Retry, or Dismiss. */
  reset(): void {
    this.backgroundEvents = []
    this.reloadEvents = []
    this.lastRecoveryAt = 0
  }
}

/**
 * Computes safe VOD resume target clamped away from EOF so recovered playback
 * never immediately ends on reload.
 */
export function clampResumePosition(resumeAt: number, duration: number, isLive: boolean): number | undefined {
  if (isLive) return -2
  if (!Number.isFinite(resumeAt) || resumeAt <= 0.5) return undefined
  if (Number.isFinite(duration) && duration > 0 && resumeAt >= duration - 1) {
    return Math.max(0, duration - 1.5)
  }
  return resumeAt
}
