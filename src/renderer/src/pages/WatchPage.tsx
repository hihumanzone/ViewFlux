import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Player, type PlayerHandle } from '../components/Player'
import { AddToPlaylistDialog } from '../components/AddToPlaylistDialog'
import { WatchInfo } from '../components/watch/WatchInfo'
import { WatchQueueSidebar, type QueueItem } from '../components/watch/WatchQueueSidebar'
import { EmptyState, Loader, Spinner } from '../components/EmptyState'
import { Icon } from '../components/Icons'
import { goBack, navigate } from '../lib/router'
import { usePresenceValue } from '../lib/usePresence'
import {
  useFeedback,
  useHistoryActions,
  usePlaylists,
  useSettings
} from '../state/AppContext'
import { toPlaylistVideo } from '../lib/map'
import { useAsync } from '../lib/useAsync'
import { useChannelAvatar } from '../lib/useChannelAvatar'
import {
  getPlaylistSession,
  getPlaylistShuffledIds,
  peekPlaylistSession,
  setPlaylistCaptions,
  setPlaylistFullscreen,
  setPlaylistShuffledIds,
  setPlaylistSpeed,
  setPlaylistVolume,
  shuffleIds
} from '../lib/playlistSession'
import {
  sponsorCategoryLabel,
  type RydResult,
  type Settings,
  type SponsorSegment,
  type VideoDetails
} from '../../../shared/types'
import { useMiniPlayerBounds } from './watch/useMiniPlayerBounds'
import { useQueuePanelResize } from './watch/useQueuePanelResize'

const REMOTE_PREFIX = 'yt:'
const NO_SEGMENTS: SponsorSegment[] = []

export function WatchPage({
  videoId,
  listId,
  initialSeek,
  isMini = false,
  miniClosing = false,
  onClose,
  onExpand,
  onAdvanceVideo
}: {
  videoId: string
  listId: string | null
  initialSeek?: number | null
  isMini?: boolean
  miniClosing?: boolean
  onClose?: () => void
  onExpand?: () => void
  onAdvanceVideo?: (nextVideoId: string) => void
}): React.JSX.Element | null {
  const { settings, updateSettings } = useSettings()
  const { playlists } = usePlaylists()
  const { refreshHistory, updateHistoryPosition } = useHistoryActions()
  const { toast } = useFeedback()
  const playerRef = useRef<PlayerHandle>(null)
  const miniElRef = useRef<HTMLDivElement>(null)
  const watchContainerRef = useRef<HTMLDivElement>(null)
  const queueAsideRef = useRef<HTMLElement>(null)

  useEffect(() => {
    getPlaylistSession(listId)
  }, [listId])

  const playlistSession = peekPlaylistSession(listId)
  const effectiveSpeed = playlistSession?.speed ?? settings.preferredSpeed
  const effectiveVolume = playlistSession?.volume ?? settings.defaultVolume
  const effectiveCaptions = playlistSession?.captionsEnabled ?? settings.alwaysShowCaptions

  const enabledCategories = useMemo(
    () =>
      settings.sponsorBlockEnabled
        ? Object.entries(settings.sponsorCategories)
            .filter(([, on]) => on)
            .map(([id]) => id)
        : [],
    [settings.sponsorBlockEnabled, settings.sponsorCategories]
  )

  const { data: details = null, error, loading } = useAsync<VideoDetails>(
    () => window.api.getVideo(videoId),
    [videoId]
  )
  const isLive = details?.isLive ?? false
  const { data: segments = NO_SEGMENTS } = useAsync<SponsorSegment[]>(
    () => window.api.getSponsorSegments(videoId, enabledCategories),
    [videoId, enabledCategories],
    { enabled: enabledCategories.length > 0 && !isLive, keepPreviousData: true }
  )
  const { data: ryd = null } = useAsync<RydResult | null>(
    () => window.api.getDislikes(videoId),
    [videoId],
    { enabled: settings.showDislikes, keepPreviousData: true }
  )
  const {
    data: resume = initialSeek && initialSeek > 0 ? initialSeek : 0,
    loading: resumeLoading,
    setData: setResume
  } = useAsync<number>(
    async () => {
      if (initialSeek != null && initialSeek > 0) return initialSeek
      const history = await window.api.getHistory()
      const entry = history.find((e) => e.videoId === videoId)
      if (!entry) return 0
      const dur = entry.duration
      const isCompleted =
        (dur != null && dur > 0 && (entry.position >= dur - 5 || entry.position / dur >= 0.95)) ||
        entry.position <= 0.5
      return isCompleted ? 0 : entry.position
    },
    [videoId, initialSeek],
    { initialData: initialSeek && initialSeek > 0 ? initialSeek : 0 }
  )
  const ready = !resumeLoading

  const prevInitialSeekRef = useRef<number | null | undefined>(initialSeek)
  useEffect(() => {
    if (
      initialSeek != null &&
      initialSeek !== prevInitialSeekRef.current &&
      ready &&
      !details?.isLive
    ) {
      playerRef.current?.seekTo(initialSeek)
    }
    prevInitialSeekRef.current = initialSeek
  }, [initialSeek, ready, details?.isLive])

  useEffect(() => {
    if (miniClosing) playerRef.current?.pause()
  }, [miniClosing])

  const [addVideo, setAddVideo] = useState<ReturnType<typeof toPlaylistVideo> | null>(null)
  const addDialogPresence = usePresenceValue(addVideo, 200)

  const {
    miniBounds,
    dragMovedRef,
    handleMiniHeaderPointerDown,
    handleMiniResizePointerDown
  } = useMiniPlayerBounds(isMini, miniElRef)

  const {
    queueCollapsed,
    queueWidth,
    activeQueueDragRef,
    toggleQueue,
    handleQueueResizePointerDown
  } = useQueuePanelResize(watchContainerRef, queueAsideRef)

  const handleExpand = useCallback(() => {
    if (dragMovedRef.current) {
      dragMovedRef.current = false
      return
    }
    onExpand?.()
  }, [dragMovedRef, onExpand])

  useEffect(() => {
    const dur = details?.duration
    if (!dur || dur <= 0 || details?.isLive) return
    if (initialSeek != null && initialSeek > 0) {
      if (initialSeek >= dur - 1) setResume(0)
      return
    }
    setResume((prev) => {
      const position = prev ?? 0
      if (position >= dur - 5 || position / dur >= 0.95) return 0
      return position
    })
  }, [details?.duration, details?.isLive, initialSeek, setResume])

  const avatarChannelId = details && !details.authorThumbnail ? details.authorId : null
  const authorAvatar = useChannelAvatar(avatarChannelId, details?.authorThumbnail)

  const latestPositionRef = useRef(0)
  const recordedVideoRef = useRef<string | null>(null)
  useEffect(() => {
    latestPositionRef.current = resume
  }, [resume, videoId])

  useEffect(() => {
    if (!details || !ready || !settings.saveWatchHistory) return
    if (recordedVideoRef.current === details.videoId && !authorAvatar) return
    const pos = details.isLive ? 0 : Math.max(resume, latestPositionRef.current)
    recordedVideoRef.current = details.videoId
    void (async () => {
      try {
        await window.api.addHistory({
          videoId: details.videoId,
          title: details.title,
          author: details.author,
          thumbnail: details.thumbnails[0]?.url ?? '',
          duration: details.duration || null,
          position: pos,
          watchedAt: Date.now(),
          authorId: details.authorId,
          authorAvatar,
          viewCount: details.viewCount,
          published: details.relativeDate || details.publishDate,
          publishTimestamp: details.publishTimestamp,
          isPremiere: details.isPremiere,
          isStreamed: details.isStreamed,
          isLive: details.isLive
        })
        await refreshHistory()
      } catch (err) {
        console.warn('[watch] failed to record watch history', err)
      }
    })()
  }, [details, ready, resume, authorAvatar, refreshHistory, settings.saveWatchHistory])

  const remoteListId = listId?.startsWith(REMOTE_PREFIX) ? listId.slice(REMOTE_PREFIX.length) : null
  const localListId = listId && remoteListId === null ? listId : null
  const localQueue = useMemo(() => {
    if (!localListId) return null
    const found = playlists.find((p) => p.id === localListId)
    return found ? { name: found.name, id: found.id, items: found.videos } : null
  }, [localListId, playlists])
  const { data: remoteQueue } = useAsync<{ name: string; items: QueueItem[] }>(
    async () => {
      const playlist = await window.api.getRemotePlaylist(remoteListId as string)
      return {
        name: playlist.title,
        items: playlist.items.map((v) => ({
          videoId: v.videoId,
          title: v.title,
          author: v.author,
          thumbnail: v.thumbnail,
          duration: v.duration
        }))
      }
    },
    [remoteListId],
    { enabled: remoteListId !== null }
  )

  const baseQueue =
    remoteListId !== null
      ? remoteQueue
        ? { name: remoteQueue.name, id: listId as string, items: remoteQueue.items }
        : null
      : localQueue

  const [shuffledOrder, setShuffledOrder] = useState<string[] | null>(() =>
    getPlaylistShuffledIds(listId)
  )

  useEffect(() => {
    setShuffledOrder(getPlaylistShuffledIds(listId))
  }, [listId])

  const queue = useMemo(() => {
    if (!baseQueue) return null
    if (!shuffledOrder || shuffledOrder.length === 0) return baseQueue
    const byId = new Map<string, QueueItem>()
    for (const item of baseQueue.items) {
      if (!byId.has(item.videoId)) byId.set(item.videoId, item)
    }
    const ordered: QueueItem[] = []
    const seen = new Set<string>()
    for (const id of shuffledOrder) {
      const hit = byId.get(id)
      if (hit && !seen.has(id)) {
        seen.add(id)
        ordered.push(hit)
      }
    }
    for (const item of baseQueue.items) {
      if (!seen.has(item.videoId)) ordered.push(item)
    }
    return { ...baseQueue, items: ordered }
  }, [baseQueue, shuffledOrder])

  const toggleQueueShuffle = useCallback(() => {
    if (!baseQueue || !listId) return
    if (shuffledOrder) {
      setPlaylistShuffledIds(listId, null)
      setShuffledOrder(null)
    } else {
      const order = shuffleIds(baseQueue.items.map((v) => v.videoId), videoId)
      setPlaylistShuffledIds(listId, order)
      setShuffledOrder(order)
    }
  }, [baseQueue, listId, shuffledOrder, videoId])

  const queueIndex = queue ? queue.items.findIndex((v) => v.videoId === videoId) : -1
  const activeQueueItemRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const item = activeQueueItemRef.current
    const list = item?.closest<HTMLElement>('.queue')
    if (!item || !list) return
    const itemRect = item.getBoundingClientRect()
    const listRect = list.getBoundingClientRect()
    const isReduced = document.documentElement.dataset.reducedMotion === 'true'
    const scrollBehavior: ScrollBehavior = isReduced ? 'auto' : 'smooth'
    if (itemRect.top < listRect.top) {
      list.scrollBy({ top: itemRect.top - listRect.top - 8, behavior: scrollBehavior })
    } else if (itemRect.bottom > listRect.bottom) {
      list.scrollBy({ top: itemRect.bottom - listRect.bottom + 8, behavior: scrollBehavior })
    }
  }, [queueIndex])

  const navigateQueueTarget = useCallback(
    (targetId: string) => {
      if (!queue) return
      if (isMini && onAdvanceVideo) onAdvanceVideo(targetId)
      else navigate(`#/watch/${targetId}?list=${queue.id}`)
    },
    [queue, isMini, onAdvanceVideo]
  )

  const onEnded = useCallback(() => {
    if (settings.saveWatchHistory) {
      latestPositionRef.current = 0
      updateHistoryPosition(videoId, 0, details?.duration)
    }
    if (settings.autoplayPlaylists && queue && queueIndex >= 0) {
      const next = queue.items[queueIndex + 1]
      if (next) navigateQueueTarget(next.videoId)
    }
  }, [
    videoId,
    queue,
    queueIndex,
    details?.duration,
    settings.autoplayPlaylists,
    settings.saveWatchHistory,
    updateHistoryPosition,
    navigateQueueTarget
  ])

  const onTimeUpdate = useCallback(
    (position: number, duration: number) => {
      if (!settings.saveWatchHistory || isLive) return
      const isCompleted = duration > 0 && (position >= duration - 5 || position / duration >= 0.95)
      const recorded = isCompleted ? 0 : position
      latestPositionRef.current = recorded
      updateHistoryPosition(videoId, recorded, duration)
    },
    [videoId, isLive, settings.saveWatchHistory, updateHistoryPosition]
  )

  const onSkipped = useCallback(
    (segment: SponsorSegment) => {
      toast(`Skipped ${sponsorCategoryLabel(segment.category)}`, {
        actionLabel: 'Undo',
        onAction: () => playerRef.current?.unskip(segment)
      })
    },
    [toast]
  )

  const onMediaPrevious = useCallback(() => {
    if (queue && queueIndex > 0) {
      const prev = queue.items[queueIndex - 1]
      if (prev) {
        navigateQueueTarget(prev.videoId)
        return
      }
    }
    playerRef.current?.previousChapter()
  }, [queue, queueIndex, navigateQueueTarget])

  const onMediaNext = useCallback(() => {
    if (queue && queueIndex >= 0 && queueIndex < queue.items.length - 1) {
      const next = queue.items[queueIndex + 1]
      if (next) {
        navigateQueueTarget(next.videoId)
        return
      }
    }
    playerRef.current?.nextChapter()
  }, [queue, queueIndex, navigateQueueTarget])

  const playlistNavigation = useMemo(() => {
    if (!queue) return null
    return {
      hasPrevious: queueIndex > 0,
      hasNext: queueIndex >= 0 && queueIndex < queue.items.length - 1,
      onPrevious: () => {
        if (queueIndex > 0) {
          const prev = queue.items[queueIndex - 1]
          if (prev) navigateQueueTarget(prev.videoId)
        }
      },
      onNext: () => {
        if (queueIndex >= 0 && queueIndex < queue.items.length - 1) {
          const next = queue.items[queueIndex + 1]
          if (next) navigateQueueTarget(next.videoId)
        }
      }
    }
  }, [queue, queueIndex, navigateQueueTarget])

  const patchSettings = useCallback(
    (patch: Partial<Settings>) => {
      void updateSettings(patch)
    },
    [updateSettings]
  )

  useEffect(() => {
    const aside = queueAsideRef.current
    if (!aside) return
    const handleWheel = (event: WheelEvent): void => {
      if (event.deltaY === 0) return
      const list = aside.querySelector<HTMLElement>('.queue')
      if (!list) return
      if (event.target !== list && !list.contains(event.target as Node)) {
        const max = list.scrollHeight - list.clientHeight
        const next = Math.min(max, Math.max(0, list.scrollTop + event.deltaY))
        if (next !== list.scrollTop) {
          list.scrollTop = next
          event.preventDefault()
        }
      }
    }
    aside.addEventListener('wheel', handleWheel, { passive: false })
    return () => aside.removeEventListener('wheel', handleWheel)
  }, [queue, queueCollapsed])

  const playerMediaSession = useMemo(
    () =>
      details
        ? {
            title: details.title,
            artist: details.author,
            album: queue?.name,
            artwork: details.thumbnails[0]?.url,
            onNextTrack: onMediaNext,
            onPreviousTrack: onMediaPrevious
          }
        : undefined,
    [details, queue?.name, onMediaNext, onMediaPrevious]
  )

  const isUnavailable = Boolean(
    error || (!loading && (!details || !details.playable || !details.manifestUrl))
  )

  useEffect(() => {
    if (isMini && isUnavailable) onClose?.()
  }, [isMini, isUnavailable, onClose])

  if (isMini && isUnavailable) return null

  if (loading) {
    if (isMini) {
      return (
        <div className="watch watch--mini">
          <div className="watch__main watch__main--mini">
            <div className="watch__player watch__player--mini" data-state={miniClosing ? 'closing' : 'open'}>
              <div className="miniplayer__loading">
                {onClose && (
                  <div className="miniplayer__actions" style={{ position: 'absolute', top: 8, right: 8, zIndex: 10 }}>
                    <button
                      type="button"
                      className="miniplayer__action-btn miniplayer__action-btn--close"
                      aria-label="Close miniplayer"
                      title="Close miniplayer"
                      onClick={onClose}
                    >
                      <Icon name="close" size={17} />
                    </button>
                  </div>
                )}
                <Spinner />
                <span className="miniplayer__loading-text">Loading video…</span>
              </div>
            </div>
          </div>
        </div>
      )
    }
    return (
      <div className={`page${typeof document !== 'undefined' && document.fullscreenElement ? ' page--fullscreen' : ''}`}>
        <Loader label="Loading video…" />
      </div>
    )
  }

  if (error || !details) {
    if (isMini) {
      return (
        <div className="watch watch--mini">
          <div className="watch__main watch__main--mini">
            <div className="watch__player watch__player--mini" data-state={miniClosing ? 'closing' : 'open'}>
              <div className="miniplayer__error">
                <div className="miniplayer__actions" style={{ position: 'absolute', top: 8, right: 8, zIndex: 10 }}>
                  {onExpand && (
                    <button
                      type="button"
                      className="miniplayer__action-btn"
                      aria-label="Expand to full player"
                      title="Expand to full player"
                      onClick={onExpand}
                    >
                      <Icon name="openInFull" size={17} />
                    </button>
                  )}
                  {onClose && (
                    <button
                      type="button"
                      className="miniplayer__action-btn miniplayer__action-btn--close"
                      aria-label="Close miniplayer"
                      title="Close miniplayer"
                      onClick={onClose}
                    >
                      <Icon name="close" size={17} />
                    </button>
                  )}
                </div>
                <Icon name="close" size={20} />
                <span>Could not load video</span>
                {onClose && (
                  <button type="button" className="btn btn--text btn--sm" onClick={onClose}>
                    Close
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )
    }
    return (
      <div className="page">
        <EmptyState icon="close" title="Could not load video" message={error ?? 'Unknown error'} />
      </div>
    )
  }

  const positionText = queue
    ? queueIndex >= 0
      ? `${queueIndex + 1} / ${queue.items.length}`
      : `${queue.items.length}`
    : ''

  const effectiveQueueCollapsed = activeQueueDragRef.current
    ? activeQueueDragRef.current.collapsed
    : queueCollapsed
  const effectiveQueueWidth = activeQueueDragRef.current
    ? activeQueueDragRef.current.width
    : queueWidth

  return (
    <div
      ref={watchContainerRef}
      className={`watch${isMini ? ' watch--mini' : ''}${
        activeQueueDragRef.current
          ? ` watch--resizing${activeQueueDragRef.current.resizingActive ? ' watch--resizing-active' : ''}`
          : ''
      }${
        queue
          ? effectiveQueueCollapsed
            ? ' watch--queue-collapsed'
            : ' watch--has-queue'
          : ' watch--solo'
      }`}
      style={!isMini && queue ? ({ '--queue-w': `${effectiveQueueWidth}px` } as React.CSSProperties) : undefined}
    >
      <div className={`watch__main${isMini ? ' watch__main--mini' : ''}`}>
        <div
          ref={miniElRef}
          className={`watch__player${isMini ? ' watch__player--mini' : ''}`}
          data-state={miniClosing ? 'closing' : 'open'}
          style={
            isMini && miniBounds
              ? {
                  left: `${miniBounds.x}px`,
                  top: `${miniBounds.y}px`,
                  width: `${miniBounds.width}px`,
                  right: 'auto',
                  bottom: 'auto'
                }
              : undefined
          }
        >
          {details.playable && details.manifestUrl && ready ? (
            <Player
              key={videoId}
              ref={playerRef}
              videoId={videoId}
              manifestUrl={details.manifestUrl}
              isLive={details.isLive}
              poster={details.thumbnails[0]?.url}
              captions={details.captions}
              translationLanguages={details.translationLanguages}
              chapters={details.chapters}
              startPosition={details.isLive ? 0 : resume}
              autoplay
              segments={segments}
              autoSkip={settings.autoSkip}
              sponsorBlockEnabled={settings.sponsorBlockEnabled}
              alwaysShowCaptions={effectiveCaptions}
              subtitleStyle={settings.subtitleStyle}
              initialVolume={effectiveVolume}
              initialSpeed={effectiveSpeed}
              preferredQuality={settings.preferredQuality}
              preservePitch={settings.preservePitch}
              skipSilence={settings.skipSilence}
              defaultLoop={settings.loopByDefault}
              defaultAudioLanguage={details.defaultAudioLanguage ?? null}
              playlistNavigation={playlistNavigation}
              onPitchChange={(value) => patchSettings({ preservePitch: value })}
              onSkipSilenceChange={(value) => patchSettings({ skipSilence: value })}
              onSubtitleStyleChange={(subtitleStyle) => patchSettings({ subtitleStyle })}
              onSpeedChange={(speed) => {
                if (listId) setPlaylistSpeed(listId, speed)
              }}
              onVolumeChange={(volume) => {
                if (listId) setPlaylistVolume(listId, volume)
              }}
              onCaptionsToggle={(enabled) => {
                if (listId) setPlaylistCaptions(listId, enabled)
              }}
              onFullscreenChange={(isFs) => {
                if (listId) setPlaylistFullscreen(listId, isFs)
              }}
              onTimeUpdate={onTimeUpdate}
              onEnded={onEnded}
              onSkipped={onSkipped}
              mediaSession={playerMediaSession}
              isMini={isMini}
              onExpand={handleExpand}
              onClose={onClose}
              title={details.title}
              author={details.author}
              onMiniHeaderPointerDown={handleMiniHeaderPointerDown}
              onMiniResizePointerDown={handleMiniResizePointerDown}
            />
          ) : isMini ? (
            <div className="miniplayer__error">
              <div className="miniplayer__actions" style={{ position: 'absolute', top: 8, right: 8, zIndex: 10 }}>
                {handleExpand && (
                  <button
                    type="button"
                    className="miniplayer__action-btn"
                    aria-label="Expand to full player"
                    title="Expand to full player"
                    onClick={handleExpand}
                  >
                    <Icon name="openInFull" size={17} />
                  </button>
                )}
                {onClose && (
                  <button
                    type="button"
                    className="miniplayer__action-btn miniplayer__action-btn--close"
                    aria-label="Close miniplayer"
                    title="Close miniplayer"
                    onClick={onClose}
                  >
                    <Icon name="close" size={17} />
                  </button>
                )}
              </div>
              <Icon name="info" size={20} />
              <span>{details.isLive ? 'Live stream unavailable' : 'Video unavailable'}</span>
              {onClose && (
                <button type="button" className="btn btn--text btn--sm" onClick={onClose}>
                  Close
                </button>
              )}
            </div>
          ) : (
            <div className="player__error">
              <span className="player__error-icon">
                <Icon name={details.isLive ? 'close' : 'info'} size={26} />
              </span>
              <div>
                <p className="player__error-title">
                  {details.isLive ? 'Live stream is currently unavailable' : 'This video is unavailable'}
                </p>
                <p>{details.reason ?? 'It may be private, region-locked or age-restricted.'}</p>
              </div>
              <div className="player__error-actions">
                <button type="button" className="btn btn--tonal btn--sm" onClick={() => navigate('#/')}>
                  <Icon name="back" size={16} />
                  Back to home
                </button>
                {details.authorId && (
                  <button
                    type="button"
                    className="btn btn--tonal btn--sm"
                    onClick={() => navigate(`#/channel/${encodeURIComponent(details.authorId!)}`)}
                  >
                    <Icon name="person" size={16} />
                    Visit {details.author}
                  </button>
                )}
                <button type="button" className="btn btn--text btn--sm" onClick={goBack}>
                  <Icon name="back" size={16} />
                  Go back
                </button>
              </div>
            </div>
          )}
        </div>

        {!isMini && (
          <WatchInfo
            videoId={videoId}
            details={details}
            authorAvatar={authorAvatar}
            avatarLookupFailed={false}
            ryd={ryd}
            settings={settings}
            hasQueue={Boolean(queue)}
            queueCollapsed={queueCollapsed}
            playerRef={playerRef}
            onToggleQueue={toggleQueue}
            onSaveToPlaylist={setAddVideo}
          />
        )}
      </div>

      {!isMini && queue && (
        <WatchQueueSidebar
          queue={queue}
          activeVideoId={videoId}
          queueIndex={queueIndex}
          positionText={positionText}
          queueCollapsed={effectiveQueueCollapsed}
          autoplayPlaylists={settings.autoplayPlaylists}
          shuffled={Boolean(shuffledOrder)}
          queueAsideRef={queueAsideRef}
          activeQueueItemRef={activeQueueItemRef}
          onToggleAutoplay={() => patchSettings({ autoplayPlaylists: !settings.autoplayPlaylists })}
          onToggleShuffle={toggleQueueShuffle}
          onToggleCollapse={toggleQueue}
          onResizePointerDown={handleQueueResizePointerDown}
        />
      )}

      {!isMini && addDialogPresence.mounted && addDialogPresence.value && (
        <AddToPlaylistDialog
          video={addDialogPresence.value}
          open={addVideo != null}
          onClose={() => setAddVideo(null)}
        />
      )}
    </div>
  )
}
