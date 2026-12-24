import shaka from 'shaka-player'
import { isAudioItagUrl } from '../../../../shared/media'
import { appendPlayerDebugLog } from './usePlayerDebugLogs'
import { normLang, sameLanguage, type AudioTrack, type PlayerProps, type VariantTrack } from './types'

/**
 * Live streaming overrides applied both pre-load (when hinted) and post-load
 * when Shaka discovers a dynamic MPD / HLS stream.
 */
export const buildLiveStreamingConfig = (): Record<string, unknown> => ({
  rebufferingGoal: 2,
  bufferingGoal: 12,
  bufferBehind: 15,
  safeSeekEndOffset: 2,
  returnToEndOfLiveWindowWhenOutside: true,
  stallThreshold: 3,
  stallEnabled: true,
  segmentPrefetchLimit: 2,
  retryParameters: {
    maxAttempts: 4,
    baseDelay: 500,
    backoffFactor: 2,
    fuzzFactor: 0.5,
    connectionTimeout: 8_000,
    stallTimeout: 8_000,
    timeout: 20_000
  }
})

export const LIVE_MANIFEST_CONFIG = {
  disableText: true,
  disableIFrames: true,
  disableThumbnails: true,
  hls: {
    sequenceMode: false,
    liveSegmentsDelay: 2,
    ignoreTextStreamFailures: true
  }
}

export function buildShakaPlayerConfig(
  forLive: boolean,
  preferredAudioLanguage: string | null | undefined,
  failureCallback?: (error: shaka.util.Error) => void
): shaka.extern.PlayerConfiguration {
  return {
    streaming: {
      rebufferingGoal: 2.5,
      bufferingGoal: 45,
      bufferBehind: 60,
      returnToEndOfLiveWindowWhenOutside: true,
      // Real Shaka 5 subtitle isolation (replaces broken category === 4 check).
      ignoreTextStreamFailures: true,
      gapDetectionThreshold: 0.5,
      gapJumpTimerTime: 0.25,
      segmentPrefetchLimit: 2,
      // Split timeouts (Shaka 5 / Media3 best practice):
      // - connectionTimeout: fail fast if TCP/HTTP never connects
      // - stallTimeout: only abort if 0 bytes arrive for 15s (live: 8s)
      // - timeout: generous total transfer ceiling so slow-but-moving segments finish cleanly!
      retryParameters: {
        maxAttempts: 4,
        baseDelay: 750,
        backoffFactor: 2,
        fuzzFactor: 0.5,
        connectionTimeout: 12_000,
        stallTimeout: 15_000,
        timeout: 45_000
      },
      stallEnabled: true,
      stallThreshold: 4,
      stallSkip: 0.1,
      ...(failureCallback ? { failureCallback } : {}),
      ...(forLive ? buildLiveStreamingConfig() : {})
    },
    manifest: {
      retryParameters: {
        maxAttempts: 4,
        baseDelay: 500,
        backoffFactor: 2,
        fuzzFactor: 0.5,
        connectionTimeout: 10_000,
        stallTimeout: 10_000,
        timeout: 30_000
      },
      hls: {
        ignoreTextStreamFailures: true
      },
      ...(forLive ? { raiseFatalErrorOnManifestUpdateRequestFailure: false } : {}),
      ...(forLive ? LIVE_MANIFEST_CONFIG : {})
    },
    abr: { enabled: true },
    preferredAudio: [
      {
        language: normLang(preferredAudioLanguage),
        role: '',
        label: '',
        channelCount: 0,
        spatialAudio: false
      }
    ]
  } as unknown as shaka.extern.PlayerConfiguration
}

export function createProxyRequestFilter(proxyBase: string): shaka.extern.RequestFilter {
  return (_type, request) => {
    if (!proxyBase) return
    request.uris = request.uris.map((uri) => {
      if (
        (uri.includes('.googlevideo.com') || uri.includes('.youtube.com')) &&
        !uri.startsWith(proxyBase)
      ) {
        const isSegment =
          uri.includes('/sq/') ||
          uri.includes('/file/seg.ts') ||
          uri.includes('/seg.ts') ||
          uri.includes('/govp/') ||
          uri.includes('/goap/')
        const isAudio = isAudioItagUrl(uri)
        const ext =
          uri.includes('.m3u8') && !isSegment
            ? '.m3u8'
            : isAudio
              ? '.aac'
              : uri.includes('.ts') || uri.includes('/seg.ts') || uri.includes('/sq/') || uri.includes('/govp/')
                ? '.ts'
                : ''
        const proxiedUri = `${proxyBase}/media${ext}?u=${encodeURIComponent(uri)}`
        appendPlayerDebugLog({
          level: 'DEBUG',
          subsystem: 'PROXY',
          action: 'REWRITE_URI',
          message: `Routing media request via local proxy (${ext || 'raw'})`,
          trigger: 'shaka.Player RequestFilter',
          nextStep: 'Dispatching HTTP request to local streaming proxy',
          data: { ext, originalUri: uri.slice(0, 120) }
        })
        return proxiedUri
      }
      return uri
    })
  }
}

export interface RangeResponseFilterCallbacks {
  onNetworkActivity?: () => void
}

function getHeader(headers: Record<string, string> | undefined, name: string): string | undefined {
  if (!headers) return undefined
  const lower = name.toLowerCase()
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return v
  }
  return undefined
}

export function createRangeResponseFilter(
  callbacks: RangeResponseFilterCallbacks = {}
): shaka.extern.ResponseFilter {
  return (type, response) => {
    // Note: Shaka's `HttpPluginUtils.makeResponse` throws `BAD_HTTP_STATUS` for
    // non-2xx responses (403/409/410/429/5xx) BEFORE running response filters.
    // Those are intercepted early on the `downloadfailed` player event instead.
    const healed = getHeader(response.headers, 'x-viewflux-healed')
    if (healed) {
      appendPlayerDebugLog({
        level: 'INFO',
        subsystem: 'PROXY',
        action: 'TRANSPARENT_HEAL',
        message: `MediaProxy healed request transparently (${healed}) — playback uninterrupted`,
        trigger: 'X-ViewFlux-Healed response header',
        nextStep: 'Continuing normal Shaka playback with zero buffer loss',
        data: { healed, status: response.status, uri: response.uri.slice(0, 140) }
      })
    }

    // Track real byte completions so the watchdogs stay patient on slow links.
    const data = response.data
    const currentLength =
      data instanceof ArrayBuffer
        ? data.byteLength
        : ArrayBuffer.isView(data)
          ? data.byteLength
          : 0
    if (
      currentLength > 0 &&
      response.status != null &&
      response.status >= 200 &&
      response.status < 300
    ) {
      callbacks.onNetworkActivity?.()
    }

    const rangeHeader =
      getHeader(response.originalRequest?.headers, 'range')
    if (!rangeHeader) return

    const bounds = /^bytes=(\d+)-(\d+)$/i.exec(rangeHeader.trim())
    if (!bounds) return
    const reqStart = Number.parseInt(bounds[1], 10)
    const reqEnd = Number.parseInt(bounds[2], 10)
    if (!Number.isFinite(reqStart) || !Number.isFinite(reqEnd) || reqEnd < reqStart) return

    const expectedLength = reqEnd - reqStart + 1
    if (currentLength === expectedLength) return

    // Valid EOF range responses return fewer bytes than requested; respect Content-Range if it reaches totalSize.
    const contentRange = getHeader(response.headers, 'content-range')
    let respStart = response.status === 200 ? 0 : reqStart
    if (contentRange) {
      const match = /bytes\s+(\d+)-(\d+)\/(\d+|\*)/i.exec(contentRange)
      if (match) {
        respStart = Number.parseInt(match[1], 10)
        const respEnd = Number.parseInt(match[2], 10)
        const respTotal = match[3] === '*' ? null : Number.parseInt(match[3], 10)
        const respExpected = respEnd - respStart + 1
        if (respTotal != null && respEnd + 1 >= respTotal && currentLength === respExpected) {
          return
        }
      }
    }

    // Only slice when we actually have the requested offset inside the buffer,
    // and copy out the requested range so we don't pin multi-MB ArrayBuffers.
    if (currentLength > expectedLength && reqStart >= respStart) {
      const offset = reqStart - respStart
      if (offset + expectedLength <= currentLength) {
        if (data instanceof ArrayBuffer) {
          response.data = data.slice(offset, offset + expectedLength)
          response.status = 206
          return
        }
        if (ArrayBuffer.isView(data)) {
          const view = new Uint8Array(data.buffer, data.byteOffset + offset, expectedLength)
          response.data = view.slice().buffer
          response.status = 206
          return
        }
      }
    }

    appendPlayerDebugLog({
      level: 'WARN',
      subsystem: 'MEDIA',
      action: 'RANGE_TRUNCATED',
      message: `Response payload truncated: received ${currentLength}B, expected ${expectedLength}B (Range: ${rangeHeader})`,
      trigger: 'shaka.Player ResponseFilter byte validation',
      nextStep: 'Throwing RECOVERABLE BAD_HTTP_STATUS to force segment retry',
      data: { currentLength, expectedLength, rangeHeader, uri: response.uri }
    })
    throw new shaka.util.Error(
      shaka.util.Error.Severity.RECOVERABLE,
      shaka.util.Error.Category.NETWORK,
      shaka.util.Error.Code.BAD_HTTP_STATUS,
      response.uri,
      response.status,
      '',
      response.headers,
      type,
      response.originalUri
    )
  }
}

export function audioTierOf(bps: number): 'Low' | 'Medium' | 'High' {
  if (bps < 96_000) return 'Low'
  if (bps < 192_000) return 'Medium'
  return 'High'
}

export function matchesAudioTier(track: VariantTrack, tier: string | null): boolean {
  if (tier == null) return true
  return audioTierOf(track.audioBandwidth ?? 0) === tier
}

export function audioCodeOf(track: AudioTrack): string {
  return (track.language ?? '').trim() || 'und'
}

/** Applies persisted / explicitly selected height, audio tier, and quality preference uniformly after load or recovery. */
export function applyTrackPreferences(
  player: shaka.Player,
  opts: {
    tracks: VariantTrack[]
    selectedHeight: number | null
    selectedAudioTier: string | null
    preferredQuality: PlayerProps['preferredQuality']
    pickVariant: (
      tracks: VariantTrack[],
      matches?: (t: VariantTrack) => boolean,
      rank?: (a: VariantTrack, b: VariantTrack) => number
    ) => VariantTrack | undefined
    onHeightApplied?: (height: number | null) => void
  }
): void {
  const {
    tracks,
    selectedHeight,
    selectedAudioTier,
    preferredQuality,
    pickVariant,
    onHeightApplied
  } = opts

  if (selectedHeight != null || selectedAudioTier != null) {
    const best = pickVariant(
      tracks,
      (t) =>
        (selectedHeight == null || t.height === selectedHeight) &&
        matchesAudioTier(t, selectedAudioTier)
    )
    if (best) {
      player.configure({ abr: { enabled: false } } as unknown as shaka.extern.PlayerConfiguration)
      player.selectVariantTrack(best, true)
      if (selectedHeight != null) onHeightApplied?.(best.height)
    }
    return
  }

  if (preferredQuality === 'max') {
    const best = pickVariant(
      tracks.filter((t) => t.height != null),
      undefined,
      (a, b) => (b.height ?? 0) - (a.height ?? 0) || b.bandwidth - a.bandwidth
    )
    if (best) {
      player.configure({ abr: { enabled: false } } as unknown as shaka.extern.PlayerConfiguration)
      player.selectVariantTrack(best, true)
      onHeightApplied?.(best.height)
    }
  } else if (preferredQuality !== 'auto') {
    const targetH = Number(preferredQuality)
    if (targetH > 0) {
      const best = pickVariant(tracks, (t) => t.height === targetH)
      if (best) {
        player.configure({ abr: { enabled: false } } as unknown as shaka.extern.PlayerConfiguration)
        player.selectVariantTrack(best, true)
        onHeightApplied?.(best.height)
      }
    }
  }
}

export function resolveOriginalTrack(audio: AudioTrack[], wanted: string | null): AudioTrack | undefined {
  if (audio.length === 0) return undefined
  const target = normLang(wanted)
  if (target) {
    const exact = audio.find((track) => normLang(audioCodeOf(track)) === target)
    if (exact) return exact
    const loose = audio.find((track) => sameLanguage(audioCodeOf(track), target))
    if (loose) return loose
  }
  return audio.find((track) => sameLanguage(audioCodeOf(track), 'en')) ?? audio[0]
}
