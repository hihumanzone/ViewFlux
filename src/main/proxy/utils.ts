import type { IncomingMessage, ServerResponse } from 'node:http'
import type { PlaybackLogEntry } from '../../shared/types'
import type {
  RefreshStreamOptions,
  RefreshStreamResult,
  StreamRegistry
} from '../streamRegistry'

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
  /** Optional provenance-aware PO token lookup so placeholder `coldstart` tokens aren't stuck on media URLs. */
  getPoTokenInfo?: (videoId: string) => Promise<{ token: string | null; source: string }>
  invalidatePoToken?: (videoId: string) => void
  /** Invoked when a `pot=` request returned 403/410 but stripping `pot=` succeeded with 200/206. */
  onPoTokenRejected?: (videoId: string) => void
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

export const PASSTHROUGH_HEADERS = [
  'content-type',
  'content-length',
  'content-range',
  'accept-ranges'
]

const ALLOWED_HOST_SUFFIXES = [
  'googlevideo.com',
  'youtube.com',
  'ytimg.com',
  'googleusercontent.com',
  'ggpht.com'
]

export function isGoogleVideoHost(target: URL): boolean {
  const host = target.hostname.toLowerCase()
  return host === 'googlevideo.com' || host.endsWith('.googlevideo.com')
}

export function isGoogleMediaHost(hostname: string): boolean {
  const host = hostname.toLowerCase()
  return (
    host === 'googlevideo.com' ||
    host.endsWith('.googlevideo.com') ||
    host === 'youtube.com' ||
    host.endsWith('.youtube.com')
  )
}

export function isYouTubeTimedTextUrl(target: URL): boolean {
  const host = target.hostname.toLowerCase()
  return (
    target.protocol === 'https:' &&
    (host === 'www.youtube.com' || host === 'youtube.com') &&
    target.pathname.startsWith('/api/timedtext')
  )
}

export function isAllowedUpstream(target: URL, allowedTestHost?: string): boolean {
  if (allowedTestHost && target.protocol === 'http:' && target.hostname === allowedTestHost) {
    return true
  }
  if (target.protocol !== 'https:') return false
  const host = target.hostname.toLowerCase()
  return ALLOWED_HOST_SUFFIXES.some(
    (suffix) => host === suffix || host.endsWith(`.${suffix}`)
  )
}

export function decodeXmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
}

export function encodeXmlEntities(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export function attachCloseCleanup(_req: IncomingMessage, res: ServerResponse, cleanup: () => void): void {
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

export function isAllowedProxyOrigin(origin: string | undefined): string | null {
  if (!origin) return null
  if (origin === 'null') return 'null'
  try {
    const parsed = new URL(origin)
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')
    ) {
      return parsed.origin
    }
  } catch {
    /* ignore malformed Origin */
  }
  return null
}

export function isValidLoopbackHost(hostHeader: string | undefined, expectedPort: number): boolean {
  if (!hostHeader) return true
  const normalized = hostHeader.trim().toLowerCase()
  return (
    normalized === `127.0.0.1:${expectedPort}` ||
    normalized === `localhost:${expectedPort}`
  )
}
