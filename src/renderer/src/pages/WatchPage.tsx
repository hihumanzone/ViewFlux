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
import { readStoredWithLegacy, writeStored } from '../lib/storage'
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

const REMOTE_PREFIX = 'yt:'
const NO_SEGMENTS: SponsorSegment[] = []

interface MiniBounds {
  x: number
  y: number
  width: number
}

let memoryMiniBounds: MiniBounds | null = null
try {
  const saved =
    typeof localStorage !== 'undefined' ? localStorage.getItem('viewflux.miniplayer-bounds') : null
  if (saved) {
    const parsed = JSON.parse(saved)
    if (
      typeof parsed?.x === 'number' &&
      typeof parsed?.y === 'number' &&
      typeof parsed?.width === 'number'
    ) {
      memoryMiniBounds = parsed
    }
  }
} catch {
  // ignore
}

function saveMiniBounds(bounds: MiniBounds): void {
  memoryMiniBounds = bounds
  try {
    localStorage.setItem('viewflux.miniplayer-bounds', JSON.stringify(bounds))
  } catch {
    // ignore
  }
}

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
  const { settings, saveSettings } = useSettings()
  const { playlists } = usePlaylists()
  const { refreshHistory, updateHistoryPosition } = useHistoryActions()
  const { toast } = useFeedback()
  const playerRef = useRef<PlayerHandle>(null)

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
      if (initialSeek != null && initialSeek > 0) {
        return initialSeek
      }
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
    if (miniClosing) {
      playerRef.current?.pause()
    }
  }, [miniClosing])

  const [addVideo, setAddVideo] = useState<ReturnType<typeof toPlaylistVideo> | null>(null)
  const addDialogPresence = usePresenceValue(addVideo, 200)
  const [queueCollapsed, setQueueCollapsed] = useState(
    () => readStoredWithLegacy('viewflux.queue', 'libretube.queue') === 'collapsed'
  )
  const toggleQueue = useCallback((): void => {
    setQueueCollapsed((prev) => {
      const next = !prev
      writeStored('viewflux.queue', next ? 'collapsed' : 'expanded')
      return next
    })
  }, [])

  // Miniplayer draggable & resizable bounds state (listener mounts once when mini)
  const [miniBounds, setMiniBounds] = useState<MiniBounds | null>(() => memoryMiniBounds)
  const miniBoundsRef = useRef<MiniBounds | null>(miniBounds)
  miniBoundsRef.current = miniBounds
  const miniElRef = useRef<HTMLDivElement>(null)
  const watchContainerRef = useRef<HTMLDivElement>(null)

  const [queueWidth, setQueueWidth] = useState<number>(() => {
    const stored = readStoredWithLegacy('viewflux.queue-w', 'libretube.queue-w')
    const val = stored ? parseInt(stored, 10) : 380
    return Number.isFinite(val) ? Math.max(220, Math.min(560, val)) : 380
  })

  useEffect(() => {
    if (!isMini) return
    const clampPosition = (): void => {
      const current = miniBoundsRef.current
      if (!current) return
      const width = current.width || 380
      const height = width * (9 / 16)
      const margin = 16
      const minTop = 44
      const maxLeft = Math.max(margin, window.innerWidth - width - margin)
      const maxTop = Math.max(minTop, window.innerHeight - height - margin)

      const clamped: MiniBounds = {
        x: Math.min(Math.max(margin, current.x), maxLeft),
        y: Math.min(Math.max(minTop, current.y), maxTop),
        width: Math.min(current.width, window.innerWidth - margin * 2)
      }
      setMiniBounds(clamped)
      saveMiniBounds(clamped)
    }

    window.addEventListener('resize', clampPosition)
    window.addEventListener('orientationchange', clampPosition)
    return () => {
      window.removeEventListener('resize', clampPosition)
      window.removeEventListener('orientationchange', clampPosition)
    }
  }, [isMini])

  const dragMovedRef = useRef(false)

  const handleMiniHeaderPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const el = miniElRef.current
    if (!el) return

    const rect = el.getBoundingClientRect()
    const startX = e.clientX
    const startY = e.clientY
    const startLeft = rect.left
    const startTop = rect.top
    const width = rect.width
    const height = rect.height
    dragMovedRef.current = false
    let rafId = 0
    let latestBounds: MiniBounds | null = null

    const handlePointerMove = (moveEv: PointerEvent): void => {
      const dx = moveEv.clientX - startX
      const dy = moveEv.clientY - startY
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
        dragMovedRef.current = true
      }
      const margin = 16
      const minTop = 44
      const maxLeft = Math.max(margin, window.innerWidth - width - margin)
      const maxTop = Math.max(minTop, window.innerHeight - height - margin)

      latestBounds = {
        x: Math.min(Math.max(margin, startLeft + dx), maxLeft),
        y: Math.min(Math.max(minTop, startTop + dy), maxTop),
        width
      }
      if (!rafId) {
        rafId = requestAnimationFrame(() => {
          rafId = 0
          if (latestBounds) setMiniBounds(latestBounds)
        })
      }
    }

    const handlePointerUp = (): void => {
      if (rafId) cancelAnimationFrame(rafId)
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
      window.removeEventListener('pointercancel', handlePointerUp)
      if (latestBounds) {
        setMiniBounds(latestBounds)
        saveMiniBounds(latestBounds)
      }
      ;(document.activeElement as HTMLElement)?.blur()
    }

    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', handlePointerUp)
    window.addEventListener('pointercancel', handlePointerUp)
  }, [])

  const handleMiniResizePointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.stopPropagation()
    const el = miniElRef.current
    if (!el) return

    const rect = el.getBoundingClientRect()
    const startX = e.clientX
    const startWidth = rect.width
    const startRight = rect.right
    const startBottom = rect.bottom
    let rafId = 0
    let latestBounds: MiniBounds | null = null

    const handlePointerMove = (moveEv: PointerEvent): void => {
      const dx = moveEv.clientX - startX
      const minW = 280
      const maxW = Math.min(window.innerWidth - 32, 860)
      const targetW = Math.max(minW, Math.min(maxW, startWidth - dx))
      const targetH = targetW * (9 / 16)

      let newLeft = startRight - targetW
      let newTop = startBottom - targetH
      if (newLeft < 16) newLeft = 16
      if (newTop < 44) newTop = 44

      latestBounds = { x: newLeft, y: newTop, width: targetW }
      if (!rafId) {
        rafId = requestAnimationFrame(() => {
          rafId = 0
          if (latestBounds) setMiniBounds(latestBounds)
        })
      }
    }

    const handlePointerUp = (): void => {
      if (rafId) cancelAnimationFrame(rafId)
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
      window.removeEventListener('pointercancel', handlePointerUp)
      if (latestBounds) {
        setMiniBounds(latestBounds)
        saveMiniBounds(latestBounds)
      }
      ;(document.activeElement as HTMLElement)?.blur()
    }

    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', handlePointerUp)
    window.addEventListener('pointercancel', handlePointerUp)
  }, [])

  const queueAsideRef = useRef<HTMLElement>(null)
  const activeQueueDragRef = useRef<{
    collapsed: boolean
    width: number
    resizingActive: boolean
  } | null>(null)

  const handleQueueResizePointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()

    const aside = queueAsideRef.current
    const watchEl = watchContainerRef.current
    if (!aside || !watchEl) return

    const resizerEl = e.currentTarget
    try {
      resizerEl.setPointerCapture?.(e.pointerId)
    } catch {
      // ignore
    }

    const asideRect = aside.getBoundingClientRect()
    const asideRight = asideRect.right

    let isCollapsed = queueCollapsed
    let currentWidth = queueWidth
    let renderedWidth = isCollapsed ? 0 : asideRect.width || queueWidth
    let chasingReopen = false
    let rafId = 0
    let lastFrameTime = 0

    activeQueueDragRef.current = {
      collapsed: isCollapsed,
      width: renderedWidth,
      resizingActive: !isCollapsed
    }

    document.documentElement.dataset.resizing = 'true'
    watchEl.classList.add('watch--resizing')
    watchEl.classList.add('watch--resizing-active')

    const minW = 220
    const collapseThreshold = 200

    const stopLoop = (): void => {
      if (rafId) {
        cancelAnimationFrame(rafId)
        rafId = 0
      }
      chasingReopen = false
    }

    const applyExpandedWidth = (width: number): void => {
      const container = watchContainerRef.current
      const asideEl = queueAsideRef.current
      const rounded = Math.round(width * 10) / 10
      activeQueueDragRef.current = {
        collapsed: false,
        width: rounded,
        resizingActive: true
      }
      if (!container) return
      container.style.setProperty('--queue-w', `${rounded}px`)
      container.classList.add('watch--resizing-active')
      container.classList.remove('watch--queue-collapsed')
      container.classList.add('watch--has-queue')
      asideEl?.classList.remove('watch__side--collapsed')
    }

    const applyCollapsed = (): void => {
      const container = watchContainerRef.current
      const asideEl = queueAsideRef.current
      activeQueueDragRef.current = {
        collapsed: true,
        width: currentWidth,
        resizingActive: false
      }
      if (!container) return
      container.classList.remove('watch--resizing-active')
      container.classList.add('watch--queue-collapsed')
      container.classList.remove('watch--has-queue')
      asideEl?.classList.add('watch__side--collapsed')
    }

    const stepLoop = (now: number): void => {
      rafId = 0
      if (isCollapsed) return

      if (chasingReopen) {
        const dt = Math.min(48, Math.max(4, now - (lastFrameTime || now - 16)))
        lastFrameTime = now
        // Frame-rate independent chase toward live cursor target with zero CSS transition conflict.
        const alpha = 1 - Math.exp(-dt / 42)
        renderedWidth += (currentWidth - renderedWidth) * alpha
        if (Math.abs(currentWidth - renderedWidth) <= 0.75) {
          renderedWidth = currentWidth
          chasingReopen = false
        }
        applyExpandedWidth(renderedWidth)
        if (chasingReopen) {
          rafId = requestAnimationFrame(stepLoop)
        }
      } else {
        renderedWidth = currentWidth
        applyExpandedWidth(currentWidth)
      }
    }

    const scheduleFrame = (): void => {
      if (!rafId) {
        rafId = requestAnimationFrame(stepLoop)
      }
    }

    const handlePointerMove = (moveEv: PointerEvent): void => {
      const rawWidth = asideRight - moveEv.clientX
      const maxW = Math.min(560, Math.max(minW, window.innerWidth - 380))

      if (rawWidth < collapseThreshold) {
        if (!isCollapsed) {
          isCollapsed = true
          stopLoop()
          applyCollapsed()
        }
      } else {
        const targetW = Math.max(minW, Math.min(maxW, rawWidth))
        currentWidth = targetW

        if (isCollapsed) {
          const asideEl = queueAsideRef.current
          const liveW = asideEl ? asideEl.getBoundingClientRect().width : 0
          renderedWidth = Number.isFinite(liveW) && liveW > 0 ? liveW : 0
          isCollapsed = false
          chasingReopen = true
          lastFrameTime = performance.now()
          applyExpandedWidth(renderedWidth)
          scheduleFrame()
        } else {
          scheduleFrame()
        }
      }
    }

    const handlePointerUp = (upEv: PointerEvent): void => {
      stopLoop()
      activeQueueDragRef.current = null

      try {
        if (resizerEl.hasPointerCapture?.(upEv.pointerId)) {
          resizerEl.releasePointerCapture?.(upEv.pointerId)
        }
      } catch {
        // ignore
      }

      delete document.documentElement.dataset.resizing
      watchContainerRef.current?.classList.remove('watch--resizing')
      watchContainerRef.current?.classList.remove('watch--resizing-active')

      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
      window.removeEventListener('pointercancel', handlePointerUp)

      setQueueCollapsed(isCollapsed)
      writeStored('viewflux.queue', isCollapsed ? 'collapsed' : 'expanded')

      if (!isCollapsed) {
        setQueueWidth(currentWidth)
        writeStored('viewflux.queue-w', String(currentWidth))
        watchContainerRef.current?.style.setProperty('--queue-w', `${currentWidth}px`)
      }
    }

    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', handlePointerUp)
    window.addEventListener('pointercancel', handlePointerUp)
  }, [queueCollapsed, queueWidth])

  const handleExpand = useCallback(() => {
    if (dragMovedRef.current) {
      dragMovedRef.current = false
      return
    }
    onExpand?.()
  }, [onExpand])

  useEffect(() => {
    const dur = details?.duration
    if (!dur || dur <= 0) return
    if (initialSeek != null && initialSeek > 0) {
      if (initialSeek >= dur - 1) {
        setResume(0)
      }
      return
    }
    setResume((prev) => {
      const position = prev ?? 0
      if (position >= dur - 5 || position / dur >= 0.95) return 0
      return position
    })
  }, [details?.duration, initialSeek, setResume])

  // Channel avatar via batched microtask cache (no duplicate getChannel IPC)
  const avatarChannelId = details && !details.authorThumbnail ? details.authorId : null
  const authorAvatar = useChannelAvatar(avatarChannelId, details?.authorThumbnail)

  // Track active playback position so late history/avatar saves cannot clobber progress
  const latestPositionRef = useRef(0)
  const recordedVideoRef = useRef<string | null>(null)
  useEffect(() => {
    latestPositionRef.current = resume
  }, [resume, videoId])

  useEffect(() => {
    if (!details || !ready || !settings.saveWatchHistory) return
    if (recordedVideoRef.current === details.videoId && !authorAvatar) return
    const pos = Math.max(resume, latestPositionRef.current)
    recordedVideoRef.current = details.videoId
    void (async () => {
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
    })()
  }, [details, ready, resume, authorAvatar, refreshHistory, settings.saveWatchHistory])

  // ---- Queue: local playlist or YouTube playlist + optional Shuffle ----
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
      const order = shuffleIds(
        baseQueue.items.map((v) => v.videoId),
        videoId
      )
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
      if (isMini && onAdvanceVideo) {
        onAdvanceVideo(targetId)
      } else {
        navigate(`#/watch/${targetId}?list=${queue.id}`)
      }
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
      if (!settings.saveWatchHistory) return
      const isCompleted = duration > 0 && (position >= duration - 5 || position / duration >= 0.95)
      const recorded = isCompleted ? 0 : position
      latestPositionRef.current = recorded
      updateHistoryPosition(videoId, recorded, duration)
    },
    [videoId, settings.saveWatchHistory, updateHistoryPosition]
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
        if (queue && queueIndex > 0) {
          const prev = queue.items[queueIndex - 1]
          if (prev) navigateQueueTarget(prev.videoId)
        }
      },
      onNext: () => {
        if (queue && queueIndex >= 0 && queueIndex < queue.items.length - 1) {
          const next = queue.items[queueIndex + 1]
          if (next) navigateQueueTarget(next.videoId)
        }
      }
    }
  }, [queue, queueIndex, navigateQueueTarget])

  const updateSettings = useCallback(
    (patch: Partial<Settings>) => {
      void saveSettings({ ...settings, ...patch })
    },
    [settings, saveSettings]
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
    if (isMini && isUnavailable) {
      onClose?.()
    }
  }, [isMini, isUnavailable, onClose])

  if (isMini && isUnavailable) {
    return null
  }

  if (loading) {
    if (isMini) {
      return (
        <div className="watch watch--mini">
          <div className="watch__main watch__main--mini">
            <div className="watch__player watch__player--mini" data-state={miniClosing ? 'closing' : 'open'}>
              <div className="miniplayer__loading">
                {onClose && (
                  <div
                    className="miniplayer__actions"
                    style={{ position: 'absolute', top: 8, right: 8, zIndex: 10 }}
                  >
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
      <div
        className={`page${typeof document !== 'undefined' && document.fullscreenElement ? ' page--fullscreen' : ''}`}
      >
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
                <div
                  className="miniplayer__actions"
                  style={{ position: 'absolute', top: 8, right: 8, zIndex: 10 }}
                >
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
        <EmptyState
          icon="close"
          title="Could not load video"
          message={error ?? 'Unknown error'}
        />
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
              onPitchChange={(value) => updateSettings({ preservePitch: value })}
              onSkipSilenceChange={(value) => updateSettings({ skipSilence: value })}
              onSubtitleStyleChange={(subtitleStyle) => updateSettings({ subtitleStyle })}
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
              <div
                className="miniplayer__actions"
                style={{ position: 'absolute', top: 8, right: 8, zIndex: 10 }}
              >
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
                <button
                  type="button"
                  className="btn btn--tonal btn--sm"
                  onClick={() => navigate('#/')}
                >
                  <Icon name="back" size={16} />
                  Back to home
                </button>
                {details.authorId && (
                  <button
                    type="button"
                    className="btn btn--tonal btn--sm"
                    onClick={() => navigate(`#/channel/${details.authorId}`)}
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
          onToggleAutoplay={() => updateSettings({ autoplayPlaylists: !settings.autoplayPlaylists })}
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
