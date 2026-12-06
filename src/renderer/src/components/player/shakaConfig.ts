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
  bufferingGoal: 10,
  bufferBehind: 15,
  safeSeekEndOffset: 2,
  returnToEndOfLiveWindowWhenOutside: true,
  stallThreshold: 2,
  stallEnabled: true
})

export const LIVE_MANIFEST_CONFIG = {
  disableText: true,
  disableIFrames: true,
  disableThumbnails: true,
  hls: {
    sequenceMode: false,
    liveSegmentsDelay: 2
  }
}

export function buildShakaPlayerConfig(
  forLive: boolean,
  preferredAudioLanguage: string | null | undefined
): shaka.extern.PlayerConfiguration {
  return {
    streaming: {
      rebufferingGoal: 2,
      bufferingGoal: 30,
      bufferBehind: 60,
      returnToEndOfLiveWindowWhenOutside: true,
      retryParameters: {
        maxAttempts: 3,
        baseDelay: 500,
        backoffFactor: 2,
        fuzzFactor: 0.5,
        timeout: 8000
      },
      stallEnabled: true,
      stallThreshold: 3,
      stallSkip: 0.1,
      ...(forLive ? buildLiveStreamingConfig() : {})
    },
    manifest: {
      retryParameters: {
        maxAttempts: 4,
        baseDelay: 300,
        backoffFactor: 2,
        fuzzFactor: 0.5,
        timeout: 15000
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

export function createRangeResponseFilter(): shaka.extern.ResponseFilter {
  return (type, response) => {
    const rangeHeader =
      response.originalRequest?.headers?.['Range'] ||
      response.originalRequest?.headers?.['range']
    if (!rangeHeader) return

    const range = rangeHeader
      .replace('bytes=', '')
      .split('-')
      .filter(Boolean)
      .map((r) => parseInt(r, 10))
    if (range.length !== 2 || Number.isNaN(range[0]) || Number.isNaN(range[1])) return

    const expectedLength = range[1] - range[0] + 1
    const data = response.data
    const currentLength =
      data instanceof ArrayBuffer
        ? data.byteLength
        : ArrayBuffer.isView(data)
          ? data.byteLength
          : 0

    if (currentLength === expectedLength) return

    // Valid EOF range responses return fewer bytes than requested; respect Content-Range if it reaches totalSize
    const contentRange = response.headers?.['content-range'] || response.headers?.['Content-Range']
    if (contentRange) {
      const match = /bytes\s+(\d+)-(\d+)\/(\d+|\*)/i.exec(contentRange)
      if (match) {
        const respStart = parseInt(match[1], 10)
        const respEnd = parseInt(match[2], 10)
        const respTotal = match[3] === '*' ? null : parseInt(match[3], 10)
        const respExpected = respEnd - respStart + 1
        if (respTotal != null && respEnd + 1 >= respTotal && currentLength === respExpected) {
          return
        }
      }
    }

    if (currentLength > expectedLength) {
      if (data instanceof ArrayBuffer) {
        if (data.byteLength >= range[1] + 1) {
          response.data = data.slice(range[0], range[1] + 1)
          response.status = 206
          return
        }
        if (data.byteLength >= expectedLength) {
          response.data = data.slice(0, expectedLength)
          response.status = 206
          return
        }
      } else if (ArrayBuffer.isView(data)) {
        if (data.byteLength >= range[1] + 1) {
          response.data = new Uint8Array(data.buffer, data.byteOffset + range[0], expectedLength)
          response.status = 206
          return
        }
        if (data.byteLength >= expectedLength) {
          response.data = new Uint8Array(data.buffer, data.byteOffset, expectedLength)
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
      nextStep: 'Throwing shaka.util.Error(RECOVERABLE, NETWORK, BAD_HTTP_STATUS) to force segment retry',
      data: { currentLength, expectedLength, rangeHeader, uri: response.uri }
    })
    throw new shaka.util.Error(
      shaka.util.Error.Severity.RECOVERABLE,
      shaka.util.Error.Category.NETWORK,
      shaka.util.Error.Code.BAD_HTTP_STATUS,
      response.uri,
      response.status,
      response.headers,
      type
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
