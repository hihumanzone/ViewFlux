import { memo, useEffect, useMemo, useState, type RefObject } from 'react'
import { Icon } from '../Icons'
import { InlineSearch } from '../InlineSearch'
import { Collapsible } from '../Collapsible'
import { useVideoHistoryEntry } from '../../state/AppContext'
import { useBrokenImage } from '../../lib/useBrokenImage'
import { navigate } from '../../lib/router'

export interface QueueItem {
  videoId: string
  title: string
  author: string
  thumbnail: string
  duration: number | null
}

const QueueRow = memo(function QueueRow({
  video,
  queueId,
  displayNumber,
  isActive,
  activeQueueItemRef
}: {
  video: QueueItem
  queueId: string
  displayNumber: number
  isActive: boolean
  activeQueueItemRef: RefObject<HTMLButtonElement | null>
}): React.JSX.Element {
  const historyEntry = useVideoHistoryEntry(video.videoId)
  const { broken: thumbBroken, onError: onThumbError } = useBrokenImage(video.thumbnail)

  const histPct = (() => {
    if (!historyEntry || historyEntry.position <= 0) return 0
    const dur = historyEntry.duration || video.duration
    if (!dur || dur <= 0) return 0
    return Math.min(100, Math.max(0, (historyEntry.position / dur) * 100))
  })()

  return (
    <button
      ref={isActive ? activeQueueItemRef : undefined}
      type="button"
      className={`queue__item${isActive ? ' queue__item--active' : ''}`}
      onClick={() => navigate(`#/watch/${video.videoId}?list=${queueId}`)}
    >
      <div className="queue__thumb-wrap">
        {video.thumbnail && !thumbBroken ? (
          <img
            className="queue__thumb"
            src={video.thumbnail}
            alt=""
            loading="lazy"
            onError={onThumbError}
          />
        ) : (
          <div className="queue__thumb queue__thumb--fallback" aria-hidden="true">
            <Icon name="play" size={14} />
          </div>
        )}
        <span className="queue__index">{displayNumber}</span>
        {histPct > 0 && (
          <div className="video-card__progress">
            <i style={{ width: `${histPct}%` }} />
          </div>
        )}
      </div>
      <div>
        <div className="queue__title">{video.title}</div>
        <div className="queue__meta">{video.author}</div>
      </div>
    </button>
  )
})

export interface WatchQueueSidebarProps {
  queue: { name: string; id: string; items: QueueItem[] }
  activeVideoId: string
  queueIndex: number
  positionText: string
  queueCollapsed: boolean
  autoplayPlaylists: boolean
  shuffled: boolean
  queueAsideRef: RefObject<HTMLElement | null>
  activeQueueItemRef: RefObject<HTMLButtonElement | null>
  onToggleSearch?: () => void
  onToggleAutoplay: () => void
  onToggleShuffle: () => void
  onToggleCollapse: () => void
  onResizePointerDown: (e: React.PointerEvent<HTMLDivElement>) => void
}

export const WatchQueueSidebar = memo(function WatchQueueSidebar({
  queue,
  activeVideoId,
  queueIndex,
  positionText,
  queueCollapsed,
  autoplayPlaylists,
  shuffled,
  queueAsideRef,
  activeQueueItemRef,
  onToggleAutoplay,
  onToggleShuffle,
  onToggleCollapse,
  onResizePointerDown
}: WatchQueueSidebarProps): React.JSX.Element {
  const [showQueueSearch, setShowQueueSearch] = useState(false)
  const [queueSearchQuery, setQueueSearchQuery] = useState('')

  useEffect(() => {
    setQueueSearchQuery('')
    setShowQueueSearch(false)
  }, [queue.id])

  const displayedQueueItems = useMemo(() => {
    const q = queueSearchQuery.trim().toLowerCase()
    if (!q) return queue.items.map((item, originalIndex) => ({ item, originalIndex }))
    const tokens = q.split(/\s+/).filter(Boolean)
    return queue.items
      .map((item, originalIndex) => ({ item, originalIndex }))
      .filter(({ item }) => {
        const title = (item.title || '').toLowerCase()
        const author = (item.author || '').toLowerCase()
        return tokens.every((tok) => title.includes(tok) || author.includes(tok))
      })
  }, [queue.items, queueSearchQuery])

  return (
    <aside
      ref={queueAsideRef}
      className={`watch__side${queueCollapsed ? ' watch__side--collapsed' : ''}`}
      aria-hidden={queueCollapsed}
    >
      <div
        className="watch__side-resizer"
        onPointerDown={onResizePointerDown}
        title="Drag to resize playlist (drag below 200px to collapse)"
      />
      <div className="watch__side-head">
        <h2 className="watch__side-title" title={`${queue.name} · ${positionText}`}>
          <span className="watch__side-name">{queue.name}</span>
          <span className="watch__side-sep"> · </span>
          <span className="watch__side-pos">{positionText}</span>
        </h2>
        <div className="watch__side-actions">
          <button
            type="button"
            className={`icon-btn${showQueueSearch || queueSearchQuery ? ' icon-btn--active' : ''}`}
            title={showQueueSearch ? 'Hide search' : 'Search playlist videos'}
            aria-label="Search playlist videos"
            onClick={() => {
              setShowQueueSearch((v) => !v)
              if (showQueueSearch) setQueueSearchQuery('')
            }}
          >
            <Icon name="search" size={18} />
          </button>
          <button
            type="button"
            className={`icon-btn${shuffled ? ' icon-btn--active' : ''}`}
            title={shuffled ? 'Shuffle is on (click to restore order)' : 'Shuffle queue'}
            aria-label={shuffled ? 'Turn off shuffle' : 'Shuffle queue'}
            onClick={onToggleShuffle}
          >
            <Icon name="shuffle" size={18} />
          </button>
          <button
            type="button"
            className={`icon-btn${autoplayPlaylists ? ' icon-btn--active' : ''}`}
            title={autoplayPlaylists ? 'Autoplay is on' : 'Autoplay is off'}
            aria-label={autoplayPlaylists ? 'Autoplay is on' : 'Autoplay is off'}
            onClick={onToggleAutoplay}
          >
            <Icon name="autoplay" size={20} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="Collapse playlist"
            aria-label="Collapse playlist"
            onClick={onToggleCollapse}
          >
            <Icon name="close" size={18} />
          </button>
        </div>
      </div>

      <Collapsible open={showQueueSearch} durationMs={220}>
        <div
          className="watch__side-search"
          style={{ padding: '8px 12px', borderBottom: '1px solid var(--outline-variant)' }}
        >
          <InlineSearch
            value={queueSearchQuery}
            onChange={setQueueSearchQuery}
            placeholder="Search playlist..."
            ariaLabel="Search playlist"
          />
        </div>
      </Collapsible>

      <div className="queue">
        {displayedQueueItems.length === 0 && queueSearchQuery ? (
          <div
            style={{
              padding: '24px 16px',
              textAlign: 'center',
              color: 'var(--on-surface-variant)',
              fontSize: '13px'
            }}
          >
            No videos match “{queueSearchQuery}”
          </div>
        ) : (
          displayedQueueItems.map(({ item: video, originalIndex }) => (
            <QueueRow
              key={`${video.videoId}-${originalIndex}`}
              video={video}
              queueId={queue.id}
              displayNumber={originalIndex + 1}
              isActive={originalIndex === queueIndex && video.videoId === activeVideoId}
              activeQueueItemRef={activeQueueItemRef}
            />
          ))
        )}
      </div>
    </aside>
  )
})
