import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '../components/Icons'
import { InlineSearch } from '../components/InlineSearch'
import { SelectField, type SelectOption } from '../components/SelectField'
import { VideoCard } from '../components/VideoCard'
import { MasonryGrid } from '../components/MasonryGrid'
import { BookmarkChannelDialog } from '../components/BookmarkChannelDialog'
import { RandomChannelDialog } from '../components/RandomChannelDialog'
import { EmptyState } from '../components/EmptyState'
import { ListRow } from '../components/ListRow'
import { ChannelLine } from '../components/ChannelLine'
import { VideoOptions } from '../components/VideoOptions'
import { ViewModeToggle } from '../components/ViewModeToggle'
import { useViewMode } from '../lib/useViewMode'
import { useBrokenImage } from '../lib/useBrokenImage'
import { formatCount, formatVideoPublished, parseAgoDays } from '../lib/format'
import { enrichVideoWithHistory } from '../lib/enrich'
import { navigate } from '../lib/router'
import { useFeedback, useHistory, useSavedChannels } from '../state/AppContext'
import { activationProps } from '../lib/keyboard'
import { usePresence, usePresenceValue } from '../lib/usePresence'
import type { VideoSummary, SavedChannel } from '../../../shared/types'

const RECENCY_OPTIONS: { id: number; label: string }[] = [
  { id: 1, label: 'Past 24 hours' },
  { id: 2, label: 'Past 48 hours' },
  { id: 7, label: 'Past week' },
  { id: 14, label: 'Past 2 weeks' },
  { id: 30, label: 'Past month' },
  { id: 90, label: 'Past 3 months' },
  { id: 0, label: 'All recent' },
]

type SavedTab = 'feed' | 'channels'

const TABS: SavedTab[] = ['feed', 'channels']

function SavedChannelAvatar({
  title,
  avatar
}: {
  title: string
  avatar?: string | null
}): React.JSX.Element {
  const { broken, onError } = useBrokenImage(avatar)
  return (
    <div className="saved-channel__avatar" aria-hidden="true">
      {avatar && !broken ? (
        <img src={avatar} alt="" referrerPolicy="no-referrer" onError={onError} />
      ) : (
        <span className="saved-channel__initial">{title.slice(0, 1).toUpperCase()}</span>
      )}
    </div>
  )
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

  // Tab lives in the URL so it survives a reload and Back steps out of it,
  // matching how channel tabs behave. Anything unrecognised falls back to feed.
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

  // Feed state
  const [selectedFolderId, setSelectedFolderId] = useState<string | 'all'>('all')
  const [selectedLabel, setSelectedLabel] = useState<string | 'all'>('all')
  const [recencyDays, setRecencyDays] = useState<number>(7)
  const [feedSearchQuery, setFeedSearchQuery] = useState('')
  const [feedVideos, setFeedVideos] = useState<VideoSummary[]>([])
  const [feedLoading, setFeedLoading] = useState(false)
  /** Channels fetched so far / total, driven by the `channels:feed-progress` event. */
  const [feedProgress, setFeedProgress] = useState<{
    done: number
    total: number
  } | null>(null)
  const [feedError, setFeedError] = useState<string | null>(null)
  const [lastFetchedAt, setLastFetchedAt] = useState<number | null>(null)
  const feedReqRef = useRef(0)
  const feedCacheRef = useRef<{ key: string; videos: VideoSummary[]; fetchedAt: number } | null>(null)

  // Channels management state
  const [channelSearchQuery, setChannelSearchQuery] = useState('')
  const [selectedChannelsFolder, setSelectedChannelsFolder] = useState<string | 'all'>('all')
  const [editingChannel, setEditingChannel] = useState<SavedChannel | null>(null)
  const [editingFolderId, setEditingFolderId] = useState<string | null>(null)
  const [editFolderName, setEditFolderName] = useState('')
  const [newFolderName, setNewFolderName] = useState('')
  const [creatingFolder, setCreatingFolder] = useState(false)
  const [randomizeOpen, setRandomizeOpen] = useState(false)
  const editChannelPresence = usePresenceValue(editingChannel, 200)
  const randomizePresence = usePresence(randomizeOpen, 200)

  // Collect all unique labels
  const allLabels = useMemo(() => {
    const set = new Set<string>()
    for (const ch of savedChannels) {
      for (const l of ch.labels ?? []) set.add(l)
    }
    return Array.from(set).sort()
  }, [savedChannels])

  // Dropdown options for the feed filters
  const folderOptions = useMemo<SelectOption<string>[]>(
    () => [
      {
        value: 'all',
        label: `All Folders (${savedChannels.length})`,
        icon: 'folder',
      },
      ...channelFolders.map((f) => {
        const count = savedChannels.filter((c) => c.folderId === f.id).length
        return {
          value: f.id,
          label: `${f.name} (${count})`,
          icon: 'folder' as const,
        }
      }),
    ],
    [channelFolders, savedChannels],
  )

  const labelOptions = useMemo<SelectOption<string>[]>(
    () => [
      { value: 'all', label: 'All Labels', icon: 'label' },
      ...allLabels.map((l) => ({
        value: l,
        label: `#${l}`,
        icon: 'label' as const,
      })),
    ],
    [allLabels],
  )

  const recencyOptions = useMemo<SelectOption<number>[]>(
    () =>
      // A calendar reads as "uploaded within this date range"; the old stopwatch
      // looked like an elapsed-time measurement.
      RECENCY_OPTIONS.map((opt) => ({
        value: opt.id,
        label: opt.label,
        icon: 'calendar' as const,
      })),
    [],
  )

  // Filter channels according to scope for feed
  const feedChannelIds = useMemo(() => {
    let list = savedChannels
    if (selectedFolderId !== 'all') {
      list = list.filter((c) => c.folderId === selectedFolderId)
    }
    if (selectedLabel !== 'all') {
      list = list.filter((c) => (c.labels ?? []).includes(selectedLabel))
    }
    return list.map((c) => c.channelId)
  }, [savedChannels, selectedFolderId, selectedLabel])

  // Keyed solely by sorted unique channel ids so toggling favorite or changing recency
  // filters does NOT re-scrape YouTube!
  const feedScopeKey = useMemo(
    () => Array.from(new Set(feedChannelIds)).sort().join(','),
    [feedChannelIds]
  )

  const feedChannelIdsRef = useRef(feedChannelIds)
  feedChannelIdsRef.current = feedChannelIds

  // Fetch feed on demand (only hits YouTube when channel scope changes or user clicks Refresh)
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
    if (activeTab === 'feed') {
      void loadFeed(false)
    }
  }, [activeTab, loadFeed])

  const favoriteChannelIds = useMemo(() => {
    return new Set(savedChannels.filter((c) => c.isFavorite).map((c) => c.channelId))
  }, [savedChannels])

  const sortedFeedVideos = useMemo(() => {
    const now = Date.now()
    const cutoffMs = recencyDays > 0 ? recencyDays * 86400000 : null
    const q = feedSearchQuery.trim().toLowerCase()
    const tokens = q ? q.split(/\s+/).filter(Boolean) : []

    const filtered = feedVideos.filter((v) => {
      if (cutoffMs != null) {
        const ts = v.publishTimestamp ?? (now - (parseAgoDays(v.published) ?? 99999) * 86400000)
        if (now - ts > cutoffMs) return false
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
      if (aFav !== bFav) {
        return aFav ? -1 : 1
      }
      const aTime = a.publishTimestamp ?? 0
      const bTime = b.publishTimestamp ?? 0
      if (aTime !== bTime) {
        return bTime - aTime
      }
      return a.videoId.localeCompare(b.videoId)
    })
  }, [feedVideos, favoriteChannelIds, recencyDays, feedSearchQuery])

  // Channels tab filtering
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
          (c.labels ?? []).some((l) => l.toLowerCase().includes(q)),
      )
    }
    return [...list].sort((a, b) => {
      if (Boolean(a.isFavorite) !== Boolean(b.isFavorite)) {
        return a.isFavorite ? -1 : 1
      }
      return (a.title || '').localeCompare(b.title || '')
    })
  }, [savedChannels, selectedChannelsFolder, channelSearchQuery])

  const handleCreateFolder = async (): Promise<void> => {
    const name = newFolderName.trim()
    if (!name) return
    await createChannelFolder(name)
    setNewFolderName('')
    setCreatingFolder(false)
    toast(`Created folder “${name}”`)
  }

  const handleRenameFolder = async (id: string): Promise<void> => {
    const name = editFolderName.trim()
    if (!name) return
    await renameChannelFolder(id, name)
    setEditingFolderId(null)
    setEditFolderName('')
    toast(`Renamed folder to “${name}”`)
  }

  const handleDeleteFolder = async (id: string, name: string): Promise<void> => {
    const ok = await confirm(
      `Delete folder “${name}”? Channels in this folder will not be deleted.`,
      {
        confirmLabel: 'Delete folder',
        danger: true,
      },
    )
    if (!ok) return
    await deleteChannelFolder(id)
    if (selectedFolderId === id) setSelectedFolderId('all')
    if (selectedChannelsFolder === id) setSelectedChannelsFolder('all')
    toast(`Folder “${name}” deleted`)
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

      {/* Primary tabs */}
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

      {/* FEED TAB */}
      {activeTab === 'feed' && (
        <div key="tab-feed" className="animate-fade-up">
          {/*
            Controls Bar. The bar hugs its content (`width: fit-content`) and the
            filters sit next to Refresh — the old flex spacer pinned the button to
            the far edge and left a big empty gap across the card.
          */}
          <div className="filter-bar">
            {/* Folder filter */}
            <div className="filter-bar__field">
              <span className="filter-bar__label">Folder</span>
              <SelectField
                value={selectedFolderId}
                options={folderOptions}
                onSelect={setSelectedFolderId}
                ariaLabel="Filter by folder"
                align="start"
                size="sm"
              />
            </div>

            {/* Label filter */}
            {allLabels.length > 0 && (
              <div className="filter-bar__field">
                <span className="filter-bar__label">Label</span>
                <SelectField
                  value={selectedLabel}
                  options={labelOptions}
                  onSelect={setSelectedLabel}
                  ariaLabel="Filter by label"
                  align="start"
                  size="sm"
                />
              </div>
            )}

            {/* Recency filter */}
            <div className="filter-bar__field">
              <span className="filter-bar__label">Uploaded</span>
              <SelectField
                value={recencyDays}
                options={recencyOptions}
                onSelect={setRecencyDays}
                ariaLabel="Filter by upload date"
                align="start"
                size="sm"
              />
            </div>

            {/* View Mode Toggle and Refresh button */}
            <div className="filter-bar__end" style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
              <ViewModeToggle value={feedViewMode} onChange={setFeedViewMode} />
              <button
                type="button"
                className="btn btn--tonal btn--sm"
                disabled={feedLoading || feedChannelIds.length === 0}
                onClick={() => void loadFeed(true)}
                title="Refresh recent videos feed"
              >
                <Icon name="refresh" size={16} />
                {feedLoading ? 'Fetching...' : 'Refresh'}
              </button>
            </div>
          </div>

          {!feedLoading && !feedError && feedVideos.length > 0 && (
            <div className="toolbar-row" style={{ marginBottom: '12px' }}>
              <InlineSearch
                value={feedSearchQuery}
                onChange={setFeedSearchQuery}
                placeholder="Filter feed by title or channel..."
                ariaLabel="Filter recent videos feed"
              />
            </div>
          )}

          {/* Feed Content */}
          {savedChannels.length === 0 ? (
            <EmptyState
              iconSize={32}
              icon="bookmark"
              title="No saved channels yet"
              message="Bookmark channels to create your customized, distraction-free video feed."
              action={
                <button
                  type="button"
                  className="btn btn--filled empty__action"
                  onClick={() => navigate('#/search')}
                >
                  Explore Channels
                </button>
              }
            />
          ) : feedChannelIds.length === 0 ? (
            <EmptyState
              iconSize={32}
              icon="folder"
              title="No channels in this view"
              message="No saved channels match the selected folder or label filter."
            />
          ) : feedLoading ? (
            <div className="feed-progress">
              {/* Determinate: the main process reports how many channels have
                  come back so far, so the bar reflects real work done. */}
              <div
                className="progress"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={feedProgress?.total ?? feedChannelIds.length}
                aria-valuenow={feedProgress?.done ?? 0}
                aria-label="Fetching recent videos"
              >
                <span
                  className="progress__bar"
                  style={{
                    width: `${
                      feedProgress && feedProgress.total > 0
                        ? Math.round((feedProgress.done / feedProgress.total) * 100)
                        : 0
                    }%`,
                  }}
                />
              </div>
              <div className="feed-progress__label">
                {feedProgress
                  ? `Fetched ${feedProgress.done} of ${feedProgress.total} channels`
                  : `Starting fetch across ${feedChannelIds.length} channels…`}
              </div>
            </div>
          ) : feedError ? (
            <div className="notice notice--error">
              <Icon name="close" size={18} />
              <span>Failed to fetch recent videos: {feedError}</span>
              <button className="btn btn--sm btn--text" onClick={() => void loadFeed(true)}>
                Retry
              </button>
            </div>
          ) : sortedFeedVideos.length === 0 ? (
            <EmptyState
              iconSize={32}
              icon={feedSearchQuery ? 'search' : 'history'}
              title={feedSearchQuery ? 'No matching videos' : 'No videos found'}
              message={
                feedSearchQuery
                  ? `No recent uploads match “${feedSearchQuery}”.`
                  : 'None of the selected channels published videos in the selected time range. Try choosing a longer time frame like "Past month" or "All recent".'
              }
              action={
                feedSearchQuery ? (
                  <button type="button" className="btn btn--tonal empty__action" onClick={() => setFeedSearchQuery('')}>
                    Clear search
                  </button>
                ) : undefined
              }
            />
          ) : (
            <div key={`feed-${lastFetchedAt ?? 'init'}-${selectedFolderId}-${selectedLabel}`} className="animate-fade-up">
              <div className="feed-summary">
                Showing {sortedFeedVideos.length} recent uploads from {feedChannelIds.length} channels
                {lastFetchedAt ? ` · Updated ${new Date(lastFetchedAt).toLocaleTimeString()}` : ''}
              </div>
              {feedViewMode === 'list' ? (
                <ul key="feed-list" className="list animate-fade-up">
                  {sortedFeedVideos.map((video) => {
                    const enrichedVideo = enrichVideoWithHistory(video, historyMap)
                    return (
                      <ListRow
                        key={video.videoId}
                        to={`#/watch/${video.videoId}`}
                        videoId={video.videoId}
                        thumbnail={enrichedVideo.thumbnail}
                        title={enrichedVideo.title}
                        duration={enrichedVideo.duration}
                        isPremiere={enrichedVideo.isPremiere}
                        isLive={enrichedVideo.isLive}
                        actions={<VideoOptions video={enrichedVideo} label="Video options" />}
                      >
                        <ChannelLine
                          name={enrichedVideo.author}
                          channelId={enrichedVideo.authorId ?? null}
                          avatar={enrichedVideo.authorAvatar ?? null}
                        />
                        <div className="list-row__stats">
                          {[
                            enrichedVideo.viewCount != null ? `${formatCount(enrichedVideo.viewCount)} views` : null,
                            formatVideoPublished(enrichedVideo)
                          ].filter(Boolean).join(' · ')}
                        </div>
                      </ListRow>
                    )
                  })}
                </ul>
              ) : (
                <MasonryGrid key="feed-grid" className="animate-fade-up">
                  {sortedFeedVideos.map((video) => {
                    const enrichedVideo = enrichVideoWithHistory(video, historyMap)
                    return <VideoCard key={video.videoId} video={enrichedVideo} />
                  })}
                </MasonryGrid>
              )}
            </div>
          )}
        </div>
      )}

      {/* CHANNELS & FOLDERS TAB */}
      {activeTab === 'channels' && (
        <div key="tab-channels" className="stack animate-fade-up">
          {/* Folders. The heading and the cards share one row, so the label sits
              directly beside the strip instead of claiming a line of its own, and
              there is no full-width bordered shell to end in dead space. */}
          <div className="folder-section">
            <h2 className="section-head__title">
              <Icon name="folder" size={16} />
              Folders
            </h2>

            <div className="folder-row">
              <button
                type="button"
                className={`folder-card${selectedChannelsFolder === 'all' ? ' folder-card--active' : ''}`}
                aria-pressed={selectedChannelsFolder === 'all'}
                onClick={() => setSelectedChannelsFolder('all')}
              >
                <Icon name="queue" size={14} />
                <span className="folder-card__label">All Channels ({savedChannels.length})</span>
              </button>
              {channelFolders.map((f) => {
                const count = savedChannels.filter((c) => c.folderId === f.id).length
                const isSelected = selectedChannelsFolder === f.id
                return (
                  <div
                    className={`folder-card${isSelected ? ' folder-card--active' : ''}`}
                    key={f.id}
                  >
                    {editingFolderId === f.id ? (
                      <div className="folder-card__edit">
                        <input
                          type="text"
                          className="input input--sm"
                          autoFocus
                          value={editFolderName}
                          onChange={(e) => setEditFolderName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') void handleRenameFolder(f.id)
                            if (e.key === 'Escape') setEditingFolderId(null)
                          }}
                        />
                        <button
                          className="icon-btn icon-btn--sm"
                          title="Save name"
                          onClick={() => void handleRenameFolder(f.id)}
                        >
                          <Icon name="check" size={14} />
                        </button>
                        <button
                          className="icon-btn icon-btn--sm"
                          title="Cancel rename"
                          onClick={() => setEditingFolderId(null)}
                        >
                          <Icon name="close" size={14} />
                        </button>
                      </div>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="folder-card__select"
                          aria-pressed={isSelected}
                          onClick={() => setSelectedChannelsFolder(f.id)}
                        >
                          <Icon name="folder" size={14} />
                          {f.name} ({count})
                        </button>
                        {/* Actions live inside the card they belong to, laid out in
                          the flow, so they are never stranded in the row's gaps. */}
                        <span className="folder-card__actions">
                          <button
                            type="button"
                            className="icon-btn icon-btn--sm folder-card__action"
                            title="Rename folder"
                            aria-label={`Rename folder ${f.name}`}
                            onClick={() => {
                              setEditingFolderId(f.id)
                              setEditFolderName(f.name)
                            }}
                          >
                            <Icon name="edit" size={13} />
                          </button>
                          <button
                            type="button"
                            className="icon-btn icon-btn--sm folder-card__action folder-card__action--danger"
                            title="Delete folder"
                            aria-label={`Delete folder ${f.name}`}
                            onClick={() => void handleDeleteFolder(f.id, f.name)}
                          >
                            <Icon name="delete" size={13} />
                          </button>
                        </span>
                      </>
                    )}
                  </div>
                )
              })}

              {/* The create action trails the cards instead of sitting across an
                empty heading row, so the row never trails off into dead space. */}
              {!creatingFolder ? (
                <button
                  type="button"
                  className="btn btn--tonal btn--sm"
                  onClick={() => setCreatingFolder(true)}
                >
                  <Icon name="add" size={14} /> New Folder
                </button>
              ) : (
                <div className="folder-card__edit">
                  <input
                    type="text"
                    className="input input--sm"
                    placeholder="Folder name..."
                    autoFocus
                    value={newFolderName}
                    onChange={(e) => setNewFolderName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleCreateFolder()
                      if (e.key === 'Escape') setCreatingFolder(false)
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn--filled btn--sm"
                    onClick={() => void handleCreateFolder()}
                    disabled={!newFolderName.trim()}
                  >
                    Create
                  </button>
                  <button
                    type="button"
                    className="btn btn--text btn--sm"
                    onClick={() => {
                      setCreatingFolder(false)
                      setNewFolderName('')
                    }}
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Search bar inside channels tab */}
          <div className="toolbar-row">
            <InlineSearch
              value={channelSearchQuery}
              onChange={setChannelSearchQuery}
              placeholder="Search saved channels or labels..."
              ariaLabel="Search saved channels"
            />
            <ViewModeToggle value={channelsViewMode} onChange={setChannelsViewMode} />
            <div className="toolbar-row__count">
              {filteredChannels.length} {filteredChannels.length === 1 ? 'channel' : 'channels'}
            </div>
          </div>

          {/* Channels Grid / List */}
          {savedChannels.length === 0 ? (
            <EmptyState
              iconSize={32}
              icon="bookmark"
              title="No saved channels yet"
              message='When you visit a channel, click the "Bookmark channel" button to save and organize it here.'
            />
          ) : filteredChannels.length === 0 ? (
            <EmptyState
              iconSize={32}
              icon="search"
              title="No matching channels"
              message="No bookmarked channels match your search."
            />
          ) : (
            <div
              key={channelsViewMode}
              className={`saved-grid${channelsViewMode === 'list' ? ' saved-grid--list' : ''} animate-fade-up`}
            >
              {filteredChannels.map((channel) => {
                const folder = channelFolders.find((f) => f.id === channel.folderId)
                return (
                  <div
                    className="saved-channel"
                    key={channel.channelId}
                    title={`Open ${channel.title}`}
                    onClick={() => navigate(`#/channel/${channel.channelId}`)}
                    {...activationProps(() => navigate(`#/channel/${channel.channelId}`))}
                  >
                    <SavedChannelAvatar title={channel.title} avatar={channel.avatar} />

                    <div className="saved-channel__body">
                      <div className="saved-channel__name">
                        {channel.title}
                      </div>
                      {channel.handle && (
                        <div className="saved-channel__handle">{channel.handle}</div>
                      )}

                      <div className="saved-channel__tags">
                        {channel.isFavorite && (
                          <span className="tag tag--favorite" title="Favorite channel">
                            <Icon name="starFilled" size={12} />
                            Favorite
                          </span>
                        )}
                        {folder && (
                          <span className="tag tag--folder">
                            <Icon name="folder" size={12} />
                            {folder.name}
                          </span>
                        )}
                        {(channel.labels ?? []).map((l) => (
                          <span className="tag tag--label" key={l}>
                            <Icon name="label" size={12} />
                            {l}
                          </span>
                        ))}
                      </div>
                    </div>

                    <div className="saved-channel__actions">
                      <button
                        type="button"
                        className={`icon-btn icon-btn--sm${channel.isFavorite ? ' icon-btn--active' : ''}`}
                        title={channel.isFavorite ? 'Remove from favorites' : 'Mark as favorite'}
                        aria-label={channel.isFavorite ? 'Remove from favorites' : 'Mark as favorite'}
                        onClick={(e) => {
                          e.stopPropagation()
                          void toggleFavoriteChannel(channel.channelId)
                        }}
                      >
                        <Icon name={channel.isFavorite ? 'starFilled' : 'star'} size={16} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn icon-btn--sm"
                        title="Edit bookmark folder and labels"
                        aria-label={`Edit bookmark for ${channel.title}`}
                        onClick={(e) => {
                          // The card itself opens the channel, so keep this
                          // action from bubbling into a navigation.
                          e.stopPropagation()
                          setEditingChannel(channel)
                        }}
                      >
                        <Icon name="edit" size={16} />
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}

      {/* Bookmark edit dialog */}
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

      {/* Random channel dialog */}
      {randomizePresence.mounted && (
        <RandomChannelDialog open={randomizeOpen} onClose={() => setRandomizeOpen(false)} />
      )}
    </div>
  )
}
