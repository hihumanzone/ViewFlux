import type { Innertube } from 'youtubei.js'
import type { CaptionTrack, Chapter, TranslationLanguage, VideoDetails } from '../../shared/types'
import { StreamRegistry } from '../streamRegistry'
import { CLIENT, getClient } from './client'
import {
  detectStreamFlags,
  extractVideoChapters,
  normalizeThumbs,
  parsePublishedTimestamp,
  pickThumbnail,
  text
} from './parsers'
import { pruneMap } from './tokens'
import { poTokenService } from './pot'
import type { CachedInfo, TextLike, ThumbLike } from './types'

const INFO_TTL_MS = 10 * 60 * 1000
const DEGRADED_INFO_TTL_MS = 30 * 1000

export class VideoService {
  private readonly streamRegistry: StreamRegistry
  private readonly infoCache = new Map<string, CachedInfo & { ttl: number }>()
  private readonly inFlightInfo = new Map<string, Promise<Awaited<ReturnType<Innertube['getInfo']>>>>()
  private readonly inFlightProgressive = new Map<string, Promise<string | null>>()
  private proxyBase = ''

  constructor(streamRegistry: StreamRegistry = new StreamRegistry()) {
    this.streamRegistry = streamRegistry
  }

  setProxyBase(base: string): void {
    this.proxyBase = base
  }

  async getInfo(videoId: string): Promise<Awaited<ReturnType<Innertube['getInfo']>>> {
    const cached = this.infoCache.get(videoId)
    if (cached && Date.now() - cached.fetchedAt < cached.ttl) {
      this.infoCache.delete(videoId)
      this.infoCache.set(videoId, cached)
      return cached.info
    }
    const pending = this.inFlightInfo.get(videoId)
    if (pending) return pending

    const promise = (async () => {
      const yt = await getClient()
      const poTokenInfo = await poTokenService.resolveTokenInfoForVideo(videoId)
      const poToken =
        poTokenInfo.source !== 'coldstart' ? (poTokenInfo.token ?? undefined) : undefined
      let info: Awaited<ReturnType<Innertube['getInfo']>>
      let degraded = false
      try {
        info = await yt.getInfo(videoId, { client: CLIENT, po_token: poToken })
      } catch {
        degraded = true
        info = (await yt.getBasicInfo(videoId, {
          client: CLIENT,
          po_token: poToken
        })) as unknown as Awaited<ReturnType<Innertube['getInfo']>>
      }
      const playable = info.playability_status?.status === 'OK' && Boolean(info.streaming_data)
      const ttl = degraded || !playable ? DEGRADED_INFO_TTL_MS : INFO_TTL_MS
      this.infoCache.set(videoId, { info, fetchedAt: Date.now(), ttl })
      pruneMap(this.infoCache, 50)
      return info
    })().finally(() => {
      this.inFlightInfo.delete(videoId)
    })

    this.inFlightInfo.set(videoId, promise)
    return promise
  }

  clearInfoCache(videoId: string): void {
    this.infoCache.delete(videoId)
  }

  /**
   * Returns a warm, playable `VISIONOS` VideoInfo cached by `getVideo` within TTL,
   * allowing `ManifestService` to build the DASH MPD without a second `player` round-trip.
   */
  getCachedBasicInfo(videoId: string): Awaited<ReturnType<Innertube['getInfo']>> | null {
    const cached = this.infoCache.get(videoId)
    if (!cached || Date.now() - cached.fetchedAt >= cached.ttl) return null
    const info = cached.info as Awaited<ReturnType<Innertube['getInfo']>> | undefined
    if (!info || info.playability_status?.status !== 'OK' || !info.streaming_data) return null
    return info
  }

  /**
   * Language of the video's original audio track, resolved exactly the way
   * NewPipe does: the player response marks one audio format via
   * `audioTrack.audioIsDefault`, and the `acont` xtag marks originals
   * (`Format.is_original`, excluding Stable-Volume/voice-boost variants).
   */
  defaultAudioLanguage(
    info: Awaited<ReturnType<VideoService['getInfo']>>
  ): string | null {
    const adaptive = info.streaming_data?.adaptive_formats as
      | {
          has_audio?: boolean
          language?: string | null
          audio_track?: { audio_is_default?: boolean }
          is_original?: boolean
          is_drc?: boolean
        }[]
      | undefined
    if (!adaptive) return null
    const audio = adaptive.filter((f) => f?.has_audio && f.language)
    if (audio.length === 0) return null
    const marked =
      audio.find((f) => f.audio_track?.audio_is_default && f.language) ??
      audio.find((f) => f.is_original && !f.is_drc && f.language)
    return (marked?.language ?? null) as string | null
  }

  private buildCaptions(
    raw: { base_url: string; language_code: string; name?: TextLike; kind?: string; is_translatable?: boolean }[] | undefined
  ): CaptionTrack[] {
    if (!raw) return []
    return raw.map((track) => ({
      languageCode: track.language_code,
      name: text(track.name) || track.language_code,
      kind: track.kind ?? null,
      isTranslatable: Boolean(track.is_translatable),
      isAutomatic: track.kind === 'asr',
      url: this.proxyBase
        ? `${this.proxyBase}/captions?lang=${encodeURIComponent(track.language_code)}&u=${encodeURIComponent(track.base_url)}`
        : ''
    }))
  }

  private buildTranslationLanguages(
    raw: { language_code: string; language_name?: TextLike }[] | undefined
  ): TranslationLanguage[] {
    if (!raw) return []
    return raw.map((item) => ({
      languageCode: item.language_code,
      name: text(item.language_name) || item.language_code
    }))
  }

  private extractChapters(
    info: Awaited<ReturnType<VideoService['getInfo']>>,
    duration: number,
    description: string
  ): Chapter[] {
    return extractVideoChapters(info, duration, description)
  }

  async getVideo(videoId: string): Promise<VideoDetails> {
    const info = await this.getInfo(videoId)
    const basic = info.basic_info
    const status = info.playability_status
    const playable = status?.status === 'OK' && Boolean(info.streaming_data)
    const thumbs = normalizeThumbs(basic.thumbnail)
    const duration = basic.duration ?? 0
    const description =
      text(info.secondary_info?.description) || basic.short_description || ''
    const authorThumb =
      pickThumbnail(
        (info.secondary_info as unknown as { owner?: { author?: { thumbnails?: ThumbLike[] } } })?.owner?.author?.thumbnails,
        176
      ) || null
    const chapters = this.extractChapters(info, duration, description)

    const publishDate = info.primary_info?.published ? text(info.primary_info.published) || null : null
    const relativeDate = info.primary_info?.relative_date ? text(info.primary_info.relative_date) || null : null
    const rawStart = (basic as { start_timestamp?: unknown }).start_timestamp
    const { isLive, isPremiere, isStreamed } = detectStreamFlags({
      isLive: Boolean(basic.is_live),
      isPremiere: Boolean((basic as { is_premiere?: unknown }).is_premiere),
      textCandidates: [publishDate, relativeDate],
      hasStartTimestamp: Boolean(rawStart)
    })
    const publishTimestamp = parsePublishedTimestamp(publishDate, rawStart)

    return {
      videoId: basic.id ?? videoId,
      title: basic.title ?? '',
      author: basic.channel?.name ?? basic.author ?? '',
      authorId: basic.channel?.id ?? basic.channel_id ?? null,
      authorThumbnail: authorThumb,
      duration,
      viewCount: basic.view_count ?? null,
      likeCount: basic.like_count ?? null,
      publishDate,
      relativeDate,
      publishTimestamp,
      description,
      thumbnails: thumbs,
      isLive,
      isPremiere,
      isStreamed,
      playable,
      reason: playable ? null : (status?.reason ?? 'This video is not available'),
      manifestUrl:
        playable && this.proxyBase
          ? `${this.proxyBase}/manifest?id=${encodeURIComponent(videoId)}`
          : null,
      defaultAudioLanguage: this.defaultAudioLanguage(info),
      captions: this.buildCaptions(info.captions?.caption_tracks),
      translationLanguages: this.buildTranslationLanguages(info.captions?.translation_languages),
      keywords: basic.keywords ?? [],
      chapters
    }
  }

  /**
   * Direct progressive (single-file, audio+video) stream URL through the proxy.
   */
  async getProgressiveUrl(videoId: string): Promise<string | null> {
    if (!this.proxyBase) return null
    const pending = this.inFlightProgressive.get(videoId)
    if (pending) return pending

    const task = (async () => {
      try {
        const poTokenInfo = await poTokenService.resolveTokenInfoForVideo(videoId)
        const poToken =
          poTokenInfo.source !== 'coldstart' ? (poTokenInfo.token ?? undefined) : undefined
        const info =
          this.getCachedBasicInfo(videoId) ??
          (await (await getClient()).getBasicInfo(videoId, { client: CLIENT, po_token: poToken }))
        if (info.playability_status?.status !== 'OK' || !info.streaming_data || !this.proxyBase) {
          return null
        }
        const muxed = (info.streaming_data.formats ?? []).filter(
          (f) => f?.has_video && f?.has_audio && f.url
        )
        if (muxed.length === 0) return null
        muxed.sort((a, b) => (b.height ?? 0) - (a.height ?? 0))
        const best = muxed[0]
        if (!best?.url) return null
        const u = new URL(best.url)
        if (poToken && !u.searchParams.has('pot')) {
          u.searchParams.set('pot', poToken)
        }
        const targetUrl = u.toString()
        this.streamRegistry.registerUrls(videoId, [targetUrl], { clientUsed: CLIENT })
        return `${this.proxyBase}/media?v=${encodeURIComponent(videoId)}&u=${encodeURIComponent(targetUrl)}`
      } catch {
        return null
      }
    })().finally(() => {
      this.inFlightProgressive.delete(videoId)
    })

    this.inFlightProgressive.set(videoId, task)
    return task
  }
}
