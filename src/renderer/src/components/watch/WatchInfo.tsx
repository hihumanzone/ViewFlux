import { memo, useEffect, useRef, useState, type RefObject } from 'react'
import { Icon } from '../Icons'
import type { PlayerHandle } from '../Player'
import { formatCount, formatRelative, formatTime } from '../../lib/format'
import { toPlaylistVideo } from '../../lib/map'
import { navigate } from '../../lib/router'
import { scrollPageToTop } from '../../lib/scroll'
import { useCopyLink, videoUrl } from '../../lib/copyLink'
import { resolveYouTubeUrl } from '../../lib/youtubeUrl'
import { useBrokenImage } from '../../lib/useBrokenImage'
import type { PlaylistVideo, RydResult, Settings, VideoDetails } from '../../../../shared/types'

function renderDescriptionWithTimestamps(
  descText: string,
  onSeek: (seconds: number) => void
): React.ReactNode[] {
  if (!descText) return []
  const tokenRegex = /(https?:\/\/[^\s<>"'()]+|www\.[^\s<>"'()]+|\b(?:(?:\d{1,2}):)?\d{1,2}:\d{2}\b)/g
  const parts: React.ReactNode[] = []
  let lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = tokenRegex.exec(descText)) !== null) {
    if (match.index > lastIndex) {
      parts.push(descText.substring(lastIndex, match.index))
    }
    const token = match[0]
    const matchIndex = match.index

    if (/^https?:\/\/|^www\./i.test(token)) {
      let cleanUrl = token
      let trailingPunct = ''
      const punctMatch = cleanUrl.match(/[.,;:!?)]+$/)
      if (punctMatch) {
        trailingPunct = punctMatch[0]
        cleanUrl = cleanUrl.slice(0, -trailingPunct.length)
      }
      const fullUrl = cleanUrl.startsWith('http') ? cleanUrl : `https://${cleanUrl}`
      const internalRoute = resolveYouTubeUrl(fullUrl)

      parts.push(
        <a
          key={`link-${matchIndex}`}
          href={fullUrl}
          className="watch__description-link"
          onClick={(e) => {
            e.preventDefault()
            e.stopPropagation()
            if (internalRoute) {
              navigate(internalRoute)
            } else {
              void window.api.openExternal(fullUrl)
            }
          }}
          title={internalRoute ? `Open in ViewFlux: ${fullUrl}` : `Open in browser: ${fullUrl}`}
        >
          {cleanUrl}
        </a>
      )
      if (trailingPunct) {
        parts.push(trailingPunct)
      }
    } else {
      const tsMatch = token.match(/\b(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\b/)
      if (tsMatch) {
        const hours = tsMatch[1] ? parseInt(tsMatch[1], 10) : 0
        const mins = parseInt(tsMatch[2], 10)
        const secs = parseInt(tsMatch[3], 10)
        const seconds = hours * 3600 + mins * 60 + secs

        parts.push(
          <button
            key={`ts-${matchIndex}`}
            type="button"
            className="watch__description-timestamp"
            onClick={(e) => {
              e.stopPropagation()
              onSeek(seconds)
              scrollPageToTop()
            }}
            title={`Jump to ${token}`}
          >
            {token}
          </button>
        )
      } else {
        parts.push(token)
      }
    }
    lastIndex = tokenRegex.lastIndex
  }

  if (lastIndex < descText.length) {
    parts.push(descText.substring(lastIndex))
  }

  return parts
}

export interface WatchInfoProps {
  videoId: string
  details: VideoDetails
  authorAvatar: string | null
  avatarLookupFailed: boolean
  ryd: RydResult | null
  settings: Settings
  hasQueue: boolean
  queueCollapsed: boolean
  playerRef: RefObject<PlayerHandle | null>
  onToggleQueue: () => void
  onSaveToPlaylist: (video: PlaylistVideo) => void
}

export const WatchInfo = memo(function WatchInfo({
  videoId,
  details,
  authorAvatar,
  avatarLookupFailed,
  ryd,
  settings,
  hasQueue,
  queueCollapsed,
  playerRef,
  onToggleQueue,
  onSaveToPlaylist
}: WatchInfoProps): React.JSX.Element {
  const copyLink = useCopyLink()
  const [descOpen, setDescOpen] = useState(false)
  const [expandable, setExpandable] = useState(false)
  const [fullDescHeight, setFullDescHeight] = useState<number>(0)
  const descRef = useRef<HTMLDivElement>(null)
  const { broken: avatarBroken, onError: onAvatarError } = useBrokenImage(authorAvatar)
  const avatarFailed = avatarLookupFailed || avatarBroken

  useEffect(() => {
    setDescOpen(false)
  }, [details.videoId])

  useEffect(() => {
    if (!details) return
    setDescOpen(false)
    let raf = 0
    let cancelled = false
    const measure = (): void => {
      const el = descRef.current
      if (!el || cancelled) return
      const cs = getComputedStyle(el)
      const fontSize = parseFloat(cs.fontSize) || 13.5
      let lineH = parseFloat(cs.lineHeight)
      if (!Number.isFinite(lineH)) lineH = fontSize * 1.6
      const prevMaxHeight = el.style.maxHeight
      el.style.maxHeight = 'none'
      const naturalHeight = el.scrollHeight
      el.style.maxHeight = prevMaxHeight
      setFullDescHeight(naturalHeight)
      setExpandable(naturalHeight > lineH * 4 + 8)
    }
    const schedule = (): void => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        raf = requestAnimationFrame(() => measure())
      })
    }
    schedule()
    window.addEventListener('resize', schedule)
    if (typeof document !== 'undefined' && 'fonts' in document) {
      void document.fonts.ready.then(() => {
        if (!cancelled) measure()
      })
    }
    return () => {
      cancelled = true
      cancelAnimationFrame(raf)
      window.removeEventListener('resize', schedule)
    }
  }, [details])

  const likes = ryd?.likes ?? details.likeCount
  const dislikes = ryd?.dislikes ?? null
  const hasChapters = Boolean(details.chapters && details.chapters.length > 0)

  const summaryStats = (() => {
    const parts: string[] = []
    if (details.viewCount != null) {
      parts.push(`${formatCount(details.viewCount)} views`)
    }
    const dateStr = details.publishDate
    let relStr = details.relativeDate
    if (!relStr && details.publishTimestamp) {
      relStr = formatRelative(details.publishTimestamp)
    }
    if (!relStr && dateStr) {
      const m = dateStr.match(/([A-Za-z]+ \d{1,2}, \d{4}|\d{4}-\d{2}-\d{2})/)
      if (m) {
        const parsed = Date.parse(m[1])
        if (!Number.isNaN(parsed)) relStr = formatRelative(parsed)
      }
    }
    if (dateStr && relStr) {
      if (dateStr.toLowerCase().includes(relStr.toLowerCase())) {
        parts.push(dateStr)
      } else {
        parts.push(`${dateStr} · ${relStr}`)
      }
    } else if (dateStr) {
      parts.push(dateStr)
    } else if (relStr) {
      parts.push(relStr)
    }
    return parts.join(' · ')
  })()

  return (
    <>
      <h1 className="watch__title">{details.title}</h1>

      <div className="watch__bar">
        <div className="watch__channel-group">
          <button
            type="button"
            className="watch__channel"
            title={`Open ${details.author}'s channel`}
            onClick={() => {
              if (details.authorId) {
                navigate(`#/channel/${details.authorId}`)
              } else if (details.author) {
                navigate(`#/search?q=${encodeURIComponent(details.author)}&f=channels`)
              }
            }}
          >
            {authorAvatar && !avatarFailed ? (
              <img
                className="watch__channel-avatar"
                src={authorAvatar}
                alt=""
                referrerPolicy="no-referrer"
                onError={onAvatarError}
              />
            ) : (
              <div className="watch__channel-avatar watch__channel-avatar--fallback">
                {details.author.slice(0, 1).toUpperCase()}
              </div>
            )}
            <div className="watch__channel-text">
              <div className="watch__channel-name">{details.author}</div>
              <div className="watch__channel-sub">
                {details.authorId ? 'Creator' : 'Channel'}
              </div>
            </div>
          </button>
        </div>

        <div className="watch__actions">
          <span className="chip chip--split" title="Likes / Dislikes">
            <span className="chip__part">
              <Icon name="like" size={18} />
              {likes != null ? formatCount(likes) : 'Like'}
            </span>
            {settings.showDislikes && (
              <>
                <span className="chip__divider" />
                <span className="chip__part">
                  <Icon name="dislike" size={18} />
                  {dislikes != null ? formatCount(dislikes) : '—'}
                </span>
              </>
            )}
          </span>
          <button
            type="button"
            className="chip"
            onClick={() =>
              onSaveToPlaylist(
                toPlaylistVideo({
                  videoId: details.videoId,
                  title: details.title,
                  author: details.author,
                  authorId: details.authorId,
                  authorAvatar: details.authorThumbnail,
                  viewCount: details.viewCount,
                  published: details.relativeDate || details.publishDate,
                  publishTimestamp: details.publishTimestamp,
                  isPremiere: details.isPremiere,
                  isStreamed: details.isStreamed,
                  isLive: details.isLive,
                  thumbnail: details.thumbnails[0]?.url ?? '',
                  duration: details.duration || null
                })
              )
            }
          >
            <Icon name="bookmark" size={18} />
            Save
          </button>
          <button
            type="button"
            className="chip"
            onClick={() => copyLink(videoUrl(details.videoId || videoId))}
          >
            <Icon name="link" size={18} />
            Copy link
          </button>
          {!details.isLive && (
            <button
              type="button"
              className="chip"
              title="Copy link starting at current playback time"
              onClick={() => {
                const sec = Math.floor(playerRef.current?.getCurrentTime() ?? 0)
                if (sec >= 1) {
                  copyLink(videoUrl(details.videoId || videoId, sec), `Copied link at ${formatTime(sec)}`)
                } else {
                  copyLink(videoUrl(details.videoId || videoId))
                }
              }}
            >
              <Icon name="clock" size={17} />
              At time
            </button>
          )}
          {hasQueue && (
            <button
              type="button"
              className={`chip watch__queue-toggle${!queueCollapsed ? ' chip--active' : ''}`}
              onClick={onToggleQueue}
              aria-label={queueCollapsed ? 'Expand playlist' : 'Collapse playlist'}
              title={queueCollapsed ? 'Expand playlist' : 'Collapse playlist'}
            >
              <Icon name="playlist" size={18} />
              <span>{queueCollapsed ? 'Expand playlist' : 'Collapse playlist'}</span>
            </button>
          )}
        </div>
      </div>

      {hasChapters && (
        <div className="watch__chapters">
          <div className="watch__chapters-header">
            <div className="watch__chapters-title">
              <Icon name="chapters" size={18} />
              <span>Chapters</span>
              <span className="watch__chapters-count">{details.chapters.length}</span>
            </div>
          </div>
          <div className="watch__chapters-carousel">
            {details.chapters.map((ch, idx) => (
              <button
                key={`${ch.start}-${idx}`}
                type="button"
                className="watch__chapter-card"
                onClick={() => {
                  playerRef.current?.seekTo(ch.start)
                  scrollPageToTop()
                }}
                title={`${ch.title} (${formatTime(ch.start)} - ${formatTime(ch.end)})`}
              >
                <div className="watch__chapter-card-thumb-wrap">
                  {ch.thumbnail ? (
                    <img
                      src={ch.thumbnail}
                      alt=""
                      className="watch__chapter-card-thumb"
                      loading="lazy"
                    />
                  ) : (
                    <div className="watch__chapter-card-thumb-fallback">
                      <Icon name="play" size={16} />
                    </div>
                  )}
                  <span className="watch__chapter-card-time">{formatTime(ch.start)}</span>
                </div>
                <div className="watch__chapter-card-meta">
                  <span className="watch__chapter-card-name">{ch.title}</span>
                  <span className="watch__chapter-card-dur">{formatTime(ch.end - ch.start)}</span>
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      <div
        className={[
          'watch__description',
          expandable && 'watch__description--expandable',
          descOpen && 'watch__description--open'
        ]
          .filter(Boolean)
          .join(' ')}
      >
        <span
          className="watch__description-text"
          ref={descRef}
          style={
            expandable && descOpen && fullDescHeight > 0
              ? { maxHeight: `${fullDescHeight}px` }
              : undefined
          }
        >
          <strong>{summaryStats}</strong>
          {'\n'}
          {details.description
            ? renderDescriptionWithTimestamps(details.description, (sec) =>
                playerRef.current?.seekTo(sec)
              )
            : 'No description.'}
        </span>
        {expandable && (
          <button
            type="button"
            className="watch__description-toggle"
            onClick={() => setDescOpen((prev) => !prev)}
          >
            {descOpen ? 'Show less' : 'Show more'}
          </button>
        )}
      </div>
    </>
  )
})
