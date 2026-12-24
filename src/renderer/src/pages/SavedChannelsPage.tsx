import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '../components/Icons'
import type { SelectOption } from '../components/SelectField'
import { BookmarkChannelDialog } from '../components/BookmarkChannelDialog'
import { RandomChannelDialog } from '../components/RandomChannelDialog'
import { useViewMode } from '../lib/useViewMode'
import { parseAgoDays } from '../lib/format'
import { navigate } from '../lib/router'
import { useFeedback, useHistory, useSavedChannels } from '../state/AppContext'
import { usePresence, usePresenceValue } from '../lib/usePresence'
import type { SavedChannel, VideoSummary } from '../../../shared/types'
import { SavedFeedTab } from './savedChannels/SavedFeedTab'
import { SavedChannelsTab } from './savedChannels/SavedChannelsTab'

const RECENCY_OPTIONS: { id: number; label: string }[] = [
  { id: 1, label: 'Past 24 hours' },
  { id: 2, label: 'Past 48 hours' },
  { id: 7, label: 'Past week' },
  { id: 14, label: 'Past 2 weeks' },
  { id: 30, label: 'Past month' },
  { id: 90, label: 'Past 3 months' },
  { id: 0, label: 'All recent' }
]

type SavedTab = 'feed' | 'channels'
const TABS: SavedTab[] = ['feed', 'channels']

function effectiveTimestamp(video: VideoSummary, now: number): number {
  if (video.publishTimestamp != null && Number.isFinite(video.publishTimestamp)) {
    return video.publishTimestamp
  }
  const days = parseAgoDays(video.published)
  return days != null ? now - days * 86_400_000 : 0
}

export function SavedChannelsPage({ initialTab }: { initialTab?: string | null }): React.JSX.Element {
  const {
    savedChannels,
    channelFolders,
    toggleFavoriteChannel,
    createChannelFolder,
    renameChannelFolder,
    deleteChannelFolder
  } = useSavedChannels()
  const { historyMap } = useHistory()
  const { confirm, toast } = useFeedback()

  const [feedViewMode, setFeedViewMode] = useViewMode('channels-feed')
  const [channelsViewMode, setChannelsViewMode] = useViewMode('channels-list')

  const [activeTab, setActiveTab] = useState<SavedTab>(
    TABS.includes(initialTab as SavedTab) ? (initialTab as SavedTab) : 'feed'
  )
  useEffect(() => {
    setActiveTab(TABS.includes(initialTab as SavedTab) ? (initialTab as SavedTab) : 'feed')
  }, [initialTab])
  const selectTab = useCallback((next: SavedTab) => {
    setActiveTab(next)
    navigate(`#/channels?tab=${next}`)
  }, [])

  const [selectedFolderId, setSelectedFolderId] = useState<string | 'all'>('all')
  const [selectedLabel, setSelectedLabel] = useState<string | 'all'>('all')
  const [recencyDays, setRecencyDays] = useState<number>(7)
  const [feedSearchQuery, setFeedSearchQuery] = useState('')
  const [feedVideos, setFeedVideos] = useState<VideoSummary[]>([])
  const [feedLoading, setFeedLoading] = useState(false)
  const [feedProgress, setFeedProgress] = useState<{ done: number; total: number } | null>(null)
  const [feedError, setFeedError] = useState<string | null>(null)
  const [lastFetchedAt, setLastFetchedAt] = useState<number | null>(null)
  const feedReqRef = useRef(0)
  const feedCacheRef = useRef<{ key: string; videos: VideoSummary[]; fetchedAt: number } | null>(null)

  const [channelSearchQuery, setChannelSearchQuery] = useState('')
  const [selectedChannelsFolder, setSelectedChannelsFolder] = useState<string | 'all'>('all')
  const [editingChannel, setEditingChannel] = useState<SavedChannel | null>(null)
  const [randomizeOpen, setRandomizeOpen] = useState(false)
  const editChannelPresence = usePresenceValue(editingChannel, 200)
  const randomizePresence = usePresence(randomizeOpen, 200)

  const allLabels = useMemo(() => {
    const set = new Set<string>()
    for (const ch of savedChannels) {
      for (const l of ch.labels ?? []) set.add(l)
    }
    return Array.from(set).sort()
  }, [savedChannels])

  const folderOptions = useMemo<SelectOption<string>[]>(
    () => [
      { value: 'all', label: `All Folders (${savedChannels.length})`, icon: 'folder' },
      ...channelFolders.map((f) => ({
        value: f.id,
        label: `${f.name} (${savedChannels.filter((c) => c.folderId === f.id).length})`,
        icon: 'folder' as const
      }))
    ],
    [channelFolders, savedChannels]
  )

  const labelOptions = useMemo<SelectOption<string>[]>(
    () => [
      { value: 'all', label: 'All Labels', icon: 'label' },
      ...allLabels.map((l) => ({ value: l, label: `#${l}`, icon: 'label' as const }))
    ],
    [allLabels]
  )

  const recencyOptions = useMemo<SelectOption<number>[]>(
    () => RECENCY_OPTIONS.map((opt) => ({ value: opt.id, label: opt.label, icon: 'calendar' as const })),
    []
  )

  const feedChannelIds = useMemo(() => {
    let list = savedChannels
    if (selectedFolderId !== 'all') list = list.filter((c) => c.folderId === selectedFolderId)
    if (selectedLabel !== 'all') list = list.filter((c) => (c.labels ?? []).includes(selectedLabel))
    return list.map((c) => c.channelId)
  }, [savedChannels, selectedFolderId, selectedLabel])

  const feedScopeKey = useMemo(
    () => Array.from(new Set(feedChannelIds)).sort().join(','),
    [feedChannelIds]
  )

  const feedChannelIdsRef = useRef(feedChannelIds)
  useLayoutEffect(() => {
    feedChannelIdsRef.current = feedChannelIds
  }, [feedChannelIds])

  const loadFeed = useCallback(
    async (force = false) => {
      const ids = feedChannelIdsRef.current
      if (ids.length === 0) {
        feedReqRef.current += 1
        setFeedVideos([])
        setFeedLoading(false)
        setFeedProgress(null)
        return
      }
      if (!force && feedCacheRef.current?.key === feedScopeKey) {
        setFeedVideos(feedCacheRef.current.videos)
        setLastFetchedAt(feedCacheRef.current.fetchedAt)
        setFeedLoading(false)
        setFeedError(null)
        return
      }

      const seq = ++feedReqRef.current
      setFeedLoading(true)
      setFeedError(null)
      const requestId = `feed-${seq}-${Date.now()}`
      const unsubscribe = window.api.onFeedProgress(requestId, (done, total) => {
        if (feedReqRef.current === seq) setFeedProgress({ done, total })
      })
      try {
        const videos = await window.api.getSavedChannelsFeed(ids, undefined, requestId)
        if (feedReqRef.current !== seq) return
        const fetchedAt = Date.now()
        feedCacheRef.current = { key: feedScopeKey, videos, fetchedAt }
        setFeedVideos(videos)
        setLastFetchedAt(fetchedAt)
      } catch (err: unknown) {
        if (feedReqRef.current === seq) {
          setFeedError(err instanceof Error ? err.message : String(err))
        }
      } finally {
        unsubscribe()
        if (feedReqRef.current === seq) {
          setFeedProgress(null)
          setFeedLoading(false)
        }
      }
    },
    [feedScopeKey]
  )

  useEffect(() => {
    if (activeTab === 'feed') void loadFeed(false)
  }, [activeTab, loadFeed])

  const favoriteChannelIds = useMemo(
    () => new Set(savedChannels.filter((c) => c.isFavorite).map((c) => c.channelId)),
    [savedChannels]
  )

  const sortedFeedVideos = useMemo(() => {
    const now = Date.now()
    const cutoffMs = recencyDays > 0 ? recencyDays * 86_400_000 : null
    const q = feedSearchQuery.trim().toLowerCase()
    const tokens = q ? q.split(/\s+/).filter(Boolean) : []

    const filtered = feedVideos.filter((v) => {
      if (cutoffMs != null) {
        const ts = effectiveTimestamp(v, now)
        if (ts === 0 || now - ts > cutoffMs) return false
      }
      if (tokens.length > 0) {
        const title = (v.title || '').toLowerCase()
        const author = (v.author || '').toLowerCase()
        if (!tokens.every((t) => title.includes(t) || author.includes(t))) return false
      }
      return true
    })

    return filtered.sort((a, b) => {
      const aFav = favoriteChannelIds.has(a.authorId ?? '')
      const bFav = favoriteChannelIds.has(b.authorId ?? '')
      if (aFav !== bFav) return aFav ? -1 : 1
      const aTime = effectiveTimestamp(a, now)
      const bTime = effectiveTimestamp(b, now)
      if (aTime !== bTime) return bTime - aTime
      return a.videoId.localeCompare(b.videoId)
    })
  }, [feedVideos, favoriteChannelIds, recencyDays, feedSearchQuery])

  const filteredChannels = useMemo(() => {
    let list = savedChannels
    if (selectedChannelsFolder !== 'all') {
      list = list.filter((c) => c.folderId === selectedChannelsFolder)
    }
    const q = channelSearchQuery.trim().toLowerCase()
    if (q) {
      list = list.filter(
        (c) =>
          (c.title || '').toLowerCase().includes(q) ||
          (c.handle && c.handle.toLowerCase().includes(q)) ||
          (c.labels ?? []).some((l) => l.toLowerCase().includes(q))
      )
    }
    return [...list].sort((a, b) => {
      if (Boolean(a.isFavorite) !== Boolean(b.isFavorite)) return a.isFavorite ? -1 : 1
      return (a.title || '').localeCompare(b.title || '')
    })
  }, [savedChannels, selectedChannelsFolder, channelSearchQuery])

  const handleCreateFolder = async (name: string): Promise<void> => {
    try {
      await createChannelFolder(name)
      toast(`Created folder “${name}”`)
    } catch {
      toast('Could not create folder')
    }
  }

  const handleRenameFolder = async (id: string, name: string): Promise<void> => {
    try {
      await renameChannelFolder(id, name)
      toast(`Renamed folder to “${name}”`)
    } catch {
      toast('Could not rename folder')
    }
  }

  const handleDeleteFolder = async (id: string, name: string): Promise<void> => {
    const ok = await confirm(
      `Delete folder “${name}”? Channels in this folder will not be deleted.`,
      { confirmLabel: 'Delete folder', danger: true }
    )
    if (!ok) return
    try {
      await deleteChannelFolder(id)
      if (selectedFolderId === id) setSelectedFolderId('all')
      if (selectedChannelsFolder === id) setSelectedChannelsFolder('all')
      toast(`Folder “${name}” deleted`)
    } catch {
      toast('Could not delete folder')
    }
  }

  return (
    <div className="page">
      <div className="page__header">
        <div>
          <h1 className="page__title">Saved Channels</h1>
          <p className="page__subtitle">
            Organize bookmarks in folders and browse on-demand recent uploads.
          </p>
        </div>
        <div className="page__actions">
          <button
            type="button"
            className="btn btn--filled"
            onClick={() => setRandomizeOpen(true)}
            disabled={savedChannels.length === 0}
            title={
              savedChannels.length === 0
                ? 'No saved channels to randomize'
                : 'Pick a random channel from your saved channels'
            }
          >
            <Icon name="shuffle" size={18} />
            Randomize
          </button>
        </div>
      </div>

      <div className="tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'feed'}
          className={`tab${activeTab === 'feed' ? ' tab--active' : ''}`}
          onClick={() => selectTab('feed')}
        >
          <Icon name="history" size={18} />
          Recent Videos Feed
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'channels'}
          className={`tab${activeTab === 'channels' ? ' tab--active' : ''}`}
          onClick={() => selectTab('channels')}
        >
          <Icon name="folder" size={18} />
          Channels & Folders ({savedChannels.length})
        </button>
      </div>

      {activeTab === 'feed' && (
        <SavedFeedTab
          savedChannelsCount={savedChannels.length}
          feedChannelIds={feedChannelIds}
          folderOptions={folderOptions}
          labelOptions={labelOptions}
          recencyOptions={recencyOptions}
          allLabelsCount={allLabels.length}
          selectedFolderId={selectedFolderId}
          selectedLabel={selectedLabel}
          recencyDays={recencyDays}
          feedViewMode={feedViewMode}
          feedSearchQuery={feedSearchQuery}
          feedLoading={feedLoading}
          feedProgress={feedProgress}
          feedError={feedError}
          lastFetchedAt={lastFetchedAt}
          sortedFeedVideos={sortedFeedVideos}
          historyMap={historyMap}
          onSelectFolder={setSelectedFolderId}
          onSelectLabel={setSelectedLabel}
          onSelectRecency={setRecencyDays}
          onChangeViewMode={setFeedViewMode}
          onSearchChange={setFeedSearchQuery}
          onRefresh={() => void loadFeed(true)}
        />
      )}

      {activeTab === 'channels' && (
        <SavedChannelsTab
          savedChannels={savedChannels}
          channelFolders={channelFolders}
          filteredChannels={filteredChannels}
          selectedChannelsFolder={selectedChannelsFolder}
          channelSearchQuery={channelSearchQuery}
          channelsViewMode={channelsViewMode}
          onSelectFolder={setSelectedChannelsFolder}
          onSearchChange={setChannelSearchQuery}
          onChangeViewMode={setChannelsViewMode}
          onCreateFolder={handleCreateFolder}
          onRenameFolder={handleRenameFolder}
          onDeleteFolder={handleDeleteFolder}
          onToggleFavorite={(id) => void toggleFavoriteChannel(id)}
          onEditChannel={setEditingChannel}
        />
      )}

      {editChannelPresence.mounted && editChannelPresence.value && (
        <BookmarkChannelDialog
          channelId={editChannelPresence.value.channelId}
          title={editChannelPresence.value.title}
          handle={editChannelPresence.value.handle}
          avatar={editChannelPresence.value.avatar}
          open={editingChannel != null}
          onClose={() => setEditingChannel(null)}
        />
      )}

      {randomizePresence.mounted && (
        <RandomChannelDialog open={randomizeOpen} onClose={() => setRandomizeOpen(false)} />
      )}
    </div>
  )
}
