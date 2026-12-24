import type shaka from 'shaka-player'
import type {
  CaptionTrack,
  Chapter,
  Settings,
  SponsorSegment,
  TranslationLanguage
} from '../../../../shared/types'
import type { SubtitleStyle } from '../../../../shared/subtitles'

export type { CaptionTrack, Chapter, Settings, SponsorSegment, SubtitleStyle, TranslationLanguage }

export interface PlayerHandle {
  seekTo: (time: number) => void
  unskip: (segment: SponsorSegment) => void
  play: () => void
  pause: () => void
  seekBy: (delta: number) => void
  getCurrentTime: () => number
  /** Jump to the next chapter. */
  nextChapter: () => void
  /** Jump to the start of the current (or the previous) chapter. */
  previousChapter: () => void
}

/** Metadata surfaced to the OS media session (Windows SMTC flyout). */
export interface MediaSessionMeta {
  title: string
  artist: string
  album?: string
  artwork?: string | null
  /** Skips chapter navigation for the media keys and uses the queue instead. */
  onNextTrack?: () => void
  onPreviousTrack?: () => void
}

export interface PlaylistNavigation {
  hasPrevious: boolean
  hasNext: boolean
  onPrevious: () => void
  onNext: () => void
}

export interface PlayerProps {
  videoId: string
  manifestUrl: string
  /**
   * Hint from the main process (`basic_info.is_live`). It selects the Shaka
   * configuration *before* the manifest is parsed, because the manifest-level
   * live settings (presentation delay, `hls.sequenceMode`, `disableText`) are
   * only read during parsing and cannot be changed afterwards. Shaka's own
   * `player.isLive()` stays authoritative once the manifest is loaded.
   */
  isLive: boolean
  poster?: string
  captions: CaptionTrack[]
  translationLanguages?: TranslationLanguage[]
  chapters?: Chapter[]
  startPosition: number
  autoplay: boolean
  segments: SponsorSegment[]
  autoSkip: boolean
  sponsorBlockEnabled: boolean
  alwaysShowCaptions: boolean
  /** Caption size, colour and background. */
  subtitleStyle: SubtitleStyle
  initialVolume: number
  initialSpeed: number
  preferredQuality: Settings['preferredQuality']
  preservePitch: boolean
  skipSilence: boolean
  defaultLoop?: boolean
  /**
   * Language of the video's original audio track (main-process resolved from
   * the player response's `audioIsDefault`/`is_original` markers — the same
   * sources NewPipe uses). Used to pick the original dub by default.
   */
  defaultAudioLanguage: string | null
  onPitchChange: (value: boolean) => void
  onSkipSilenceChange: (value: boolean) => void
  onSubtitleStyleChange: (style: SubtitleStyle) => void
  onTimeUpdate: (position: number, duration: number) => void
  onEnded: () => void
  onSkipped: (segment: SponsorSegment) => void
  onSpeedChange?: (speed: number) => void
  onVolumeChange?: (volume: number) => void
  onCaptionsToggle?: (visible: boolean) => void
  onFullscreenChange?: (isFullscreen: boolean) => void
  /** Optional OS media-session metadata; omit to hide the Windows "now playing" card. */
  mediaSession?: MediaSessionMeta | null
  /** Optional playlist forward/back navigation controls when video is part of a playlist */
  playlistNavigation?: PlaylistNavigation | null
  /** True when player is rendered as a floating compact miniplayer */
  isMini?: boolean
  /** Handler invoked when user requests expanding from miniplayer to full player */
  onExpand?: () => void
  /** Handler invoked when user closes miniplayer */
  onClose?: () => void
  /** Video title for display in miniplayer overlay */
  title?: string
  /** Video creator/channel name for display in miniplayer overlay */
  author?: string
  /** Optional pointer-down handler for dragging the miniplayer window */
  onMiniHeaderPointerDown?: (event: React.PointerEvent<HTMLDivElement>) => void
  /** Optional pointer-down handler for resizing the miniplayer window */
  onMiniResizePointerDown?: (event: React.PointerEvent<HTMLDivElement>) => void
}

/**
 * The seekable (DVR) window of a live stream, in presentation time. Both ends
 * move: `start` advances as the window slides, `end` is the live edge minus the
 * presentation delay Shaka keeps us behind.
 */
export interface LiveWindow {
  start: number
  end: number
}

export interface PlayerErrorInfo {
  title: string
  message: string
  code?: number
}

/**
 * Maps raw playback or Shaka errors to user-friendly titles and explanations.
 */
export function formatPlayerError(err: unknown): PlayerErrorInfo {
  const errObj =
    err && typeof err === 'object'
      ? ((err as { detail?: unknown }).detail ?? (err as { error?: unknown }).error ?? err)
      : null

  const code = (errObj as { code?: number })?.code
  const data = (errObj as { data?: unknown })?.data
  const httpStatus =
    code === 1001 && Array.isArray(data) && typeof data[1] === 'number' && data[1] >= 100 && data[1] <= 599
      ? data[1]
      : undefined
  const rawMessage =
    (errObj as { message?: string })?.message ??
    (err instanceof Error ? err.message : typeof err === 'string' ? err : '')

  if (rawMessage.includes('recovery attempts') || rawMessage.includes('exhausted')) {
    return {
      title: 'Playback failed',
      message: rawMessage,
      code: typeof code === 'number' ? code : undefined
    }
  }

  if (rawMessage.includes('seek stall')) {
    return {
      title: 'Seek timed out',
      message:
        'Video playback could not resume at the requested timestamp. This can happen during temporary throttling or severe connection stalls.',
      code: typeof code === 'number' ? code : undefined
    }
  }

  if (rawMessage.startsWith('stall:') || rawMessage.includes('frozen at') || rawMessage.includes('buffering stall')) {
    return {
      title: 'Playback stalled',
      message: 'Video stopped advancing during playback. Automatic recovery attempts were unsuccessful.',
      code: typeof code === 'number' ? code : undefined
    }
  }

  if (httpStatus === 403 || httpStatus === 410) {
    return {
      title: 'Stream access expired',
      message: `The media server rejected this stream URL (HTTP ${httpStatus}). Refreshing with Retry usually resolves it.`,
      code: 1001
    }
  }

  if (httpStatus === 429) {
    return {
      title: 'Temporarily rate-limited',
      message: 'Too many stream requests were sent in a short time (HTTP 429). Wait a moment and click Retry.',
      code: 1001
    }
  }

  if (code === 1010) {
    return {
      title: 'Stream download failed',
      message: 'Repeated attempts to download the media stream failed. Please check your connection or try retrying.',
      code: 1010
    }
  }

  if (code === 1001) {
    return {
      title: 'Stream connection error',
      message: httpStatus
        ? `The media server returned HTTP ${httpStatus} while loading video segments. This is usually temporary.`
        : 'The media server returned an unexpected response while loading video segments. This is usually temporary.',
      code: 1001
    }
  }

  if (code === 1002) {
    return {
      title: 'Network error',
      message: 'Could not connect to the video stream server. Please check your internet connection.',
      code: 1002
    }
  }

  if (code === 1003) {
    return {
      title: 'Connection timed out',
      message: 'Loading the video stream timed out. Please try refreshing or retrying.',
      code: 1003
    }
  }

  if (code === 1011) {
    return {
      title: 'Live stream interrupted',
      message: 'A live broadcast segment expired or is no longer available.',
      code: 1011
    }
  }

  if (code === 3017) {
    return {
      title: 'Media buffer full',
      message: 'The player ran out of temporary media buffer space. Clicking Retry will rebuild the buffer cleanly.',
      code: 3017
    }
  }

  if (code != null && code >= 3014 && code <= 3019) {
    return {
      title: 'Playback decoding error',
      message: 'The media pipeline encountered an error while decoding video or audio segments.',
      code
    }
  }

  if (code === 4053) {
    return {
      title: 'Live stream starting',
      message: 'The live stream has not generated media segments yet.',
      code: 4053
    }
  }

  // Generic fallback: clean up any raw "Shaka Error X (CATEGORY.CODE)" text
  let message = rawMessage
  if (message.startsWith('Shaka Error')) {
    message = `The video player encountered a playback issue (${message}).`
  }
  if (!message || message.trim() === '') {
    message = 'An unexpected playback error occurred. Please try retrying.'
  }

  return {
    title: 'Playback interrupted',
    message,
    code: typeof code === 'number' ? code : undefined
  }
}

export type VariantTrack = ReturnType<shaka.Player['getVariantTracks']>[number]
export type TextTrack = ReturnType<shaka.Player['getTextTracks']>[number]
export type AudioTrack = ReturnType<shaka.Player['getAudioTracks']>[number]

export type MenuKind = 'quality' | 'captions' | 'audio' | 'settings' | 'more' | 'chapters'

export interface StreamStatsSnapshot {
  mode: 'DASH' | 'Progressive Fallback' | 'Unknown'
  resolution: string | null
  videoCodec: string | null
  audioCodec: string | null
  estimatedBandwidthKbps: number | null
  bufferedAheadSec: number
  droppedFrames: number
  decodedFrames: number
}

export interface OsdState {
  id: number
  icon?: string
  text: string
}

/* ---- Keyboard shortcut targeting helpers ----------------------------------- */

const SPACE_KEYS = new Set([' ', 'Spacebar', 'Space'])
export const isSpaceKey = (event: KeyboardEvent): boolean =>
  SPACE_KEYS.has(event.key) || event.code === 'Space'

const TYPING_TAGS = new Set(['TEXTAREA', 'SELECT'])
const ACTIVATABLE_TAGS = new Set(['BUTTON', 'A', 'SUMMARY'])

const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit'
])

/** True only for fields the user is actually typing into. */
export const isTypingTarget = (el: Element): boolean => {
  if (TYPING_TAGS.has(el.tagName)) return true
  if ((el as HTMLElement).isContentEditable) return true
  if (el.tagName !== 'INPUT') return false
  const type = (el as HTMLInputElement).type?.toLowerCase() ?? 'text'
  return !NON_TEXT_INPUT_TYPES.has(type)
}

/** Controls that the browser itself activates with Space. */
export const isActivatable = (el: Element): boolean =>
  ACTIVATABLE_TAGS.has(el.tagName) || el.getAttribute('role') === 'button'

export const clamp01 = (n: number): number => Math.min(1, Math.max(0, n))
export const clamp = (n: number, min: number, max: number): number => Math.min(max, Math.max(min, n))
export const clampVolume = (n: number): number => clamp(n, 0, 3)

export function audioCode(track: AudioTrack): string {
  return (track.language ?? '').trim() || 'und'
}

/** Canonical form of a language code, so codes from different sources line up. */
export const normLang = (s: string | null | undefined): string =>
  (s ?? '').trim().toLowerCase()

/** `en-US`, `en_us` and `en.GB` all collapse to `en` for a relaxed comparison. */
const primeLang = (s: string): string => s.split('-')[0].split('_')[0].split('.')[0]

/**
 * Whether two codes name the same language, tolerating case and region subtags.
 *
 * Track selection must compare on this rather than `===`. The menu's codes come
 * from the manifest (`en-US`, `pt-BR`) while the language actually playing is
 * read back from the player (`en-us`), so a strict compare renders a checkmark
 * on nothing at all even though the correct track is playing. Two empty codes
 * are treated as equal; an empty code never matches a real one.
 */
export const sameLanguage = (
  a: string | null | undefined,
  b: string | null | undefined
): boolean => {
  const x = normLang(a)
  const y = normLang(b)
  if (x === y) return true
  if (x === '' || y === '') return false
  return primeLang(x) === primeLang(y)
}
