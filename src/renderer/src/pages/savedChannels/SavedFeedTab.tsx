import { useEffect, useState } from 'react'
import { Icon } from '../../components/Icons'
import { InlineSearch } from '../../components/InlineSearch'
import { SelectField, type SelectOption } from '../../components/SelectField'
import { VideoCard } from '../../components/VideoCard'
import { MasonryGrid } from '../../components/MasonryGrid'
import { EmptyState } from '../../components/EmptyState'
import { ListRow } from '../../components/ListRow'
import { ChannelLine } from '../../components/ChannelLine'
import { VideoOptions } from '../../components/VideoOptions'
import { ViewModeToggle } from '../../components/ViewModeToggle'
import { formatCount, formatVideoPublished } from '../../lib/format'
import { enrichVideoWithHistory } from '../../lib/enrich'
import { navigate } from '../../lib/router'
import type { HistoryEntry, VideoSummary } from '../../../../shared/types'

export interface SavedFeedTabProps {
  savedChannelsCount: number
  feedChannelIds: string[]
  folderOptions: SelectOption<string>[]
  labelOptions: SelectOption<string>[]
  recencyOptions: SelectOption<number>[]
  allLabelsCount: number
  selectedFolderId: string | 'all'
  selectedLabel: string | 'all'
  recencyDays: number
  feedViewMode: 'grid' | 'list'
  feedSearchQuery: string
  feedLoading: boolean
  feedProgress: { done: number; total: number } | null
  feedError: string | null
  lastFetchedAt: number | null
  sortedFeedVideos: VideoSummary[]
  historyMap: ReadonlyMap<string, HistoryEntry>
  onSelectFolder: (v: string) => void
  onSelectLabel: (v: string) => void
  onSelectRecency: (v: number) => void
  onChangeViewMode: (v: 'grid' | 'list') => void
  onSearchChange: (v: string) => void
  onRefresh: () => void
}

export function SavedFeedTab(props: SavedFeedTabProps): React.JSX.Element {
  const {
    savedChannelsCount,
    feedChannelIds,
    folderOptions,
    labelOptions,
    recencyOptions,
    allLabelsCount,
    selectedFolderId,
    selectedLabel,
    recencyDays,
    feedViewMode,
    feedSearchQuery,
    feedLoading,
    feedProgress,
    feedError,
    lastFetchedAt,
    sortedFeedVideos,
    historyMap,
    onSelectFolder,
    onSelectLabel,
    onSelectRecency,
    onChangeViewMode,
    onSearchChange,
    onRefresh
  } = props

  const [hasFeedVideos, setHasFeedVideos] = useState(sortedFeedVideos.length > 0)
  useEffect(() => {
    if (sortedFeedVideos.length > 0 || feedSearchQuery) setHasFeedVideos(true)
    else if (feedChannelIds.length === 0) setHasFeedVideos(false)
  }, [sortedFeedVideos.length, feedSearchQuery, feedChannelIds.length])

  return (
    <div key="tab-feed" className="animate-fade-up">
      <div className="filter-bar">
        <div className="filter-bar__field">
          <span className="filter-bar__label">Folder</span>
          <SelectField
            value={selectedFolderId}
            options={folderOptions}
            onSelect={onSelectFolder}
            ariaLabel="Filter by folder"
            align="start"
            size="sm"
          />
        </div>

        {allLabelsCount > 0 && (
          <div className="filter-bar__field">
            <span className="filter-bar__label">Label</span>
            <SelectField
              value={selectedLabel}
              options={labelOptions}
              onSelect={onSelectLabel}
              ariaLabel="Filter by label"
              align="start"
              size="sm"
            />
          </div>
        )}

        <div className="filter-bar__field">
          <span className="filter-bar__label">Uploaded</span>
          <SelectField
            value={recencyDays}
            options={recencyOptions}
            onSelect={onSelectRecency}
            ariaLabel="Filter by upload date"
            align="start"
            size="sm"
          />
        </div>

        <div className="filter-bar__end" style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
          <ViewModeToggle value={feedViewMode} onChange={onChangeViewMode} />
          <button
            type="button"
            className="btn btn--tonal btn--sm"
            disabled={feedLoading || feedChannelIds.length === 0}
            onClick={onRefresh}
            title="Refresh recent videos feed"
          >
            <Icon name="refresh" size={16} />
            {feedLoading ? 'Fetching…' : 'Refresh'}
          </button>
        </div>
      </div>

      {!feedLoading && !feedError && (hasFeedVideos || feedSearchQuery) && (
        <div className="toolbar-row" style={{ marginBottom: '12px' }}>
          <InlineSearch
            value={feedSearchQuery}
            onChange={onSearchChange}
            placeholder="Filter feed by title or channel..."
            ariaLabel="Filter recent videos feed"
          />
        </div>
      )}

      {savedChannelsCount === 0 ? (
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
                }%`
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
          <button type="button" className="btn btn--sm btn--text" onClick={onRefresh}>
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
              <button type="button" className="btn btn--tonal empty__action" onClick={() => onSearchChange('')}>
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
              {sortedFeedVideos.map((video) => (
                <VideoCard key={video.videoId} video={enrichVideoWithHistory(video, historyMap)} />
              ))}
            </MasonryGrid>
          )}
        </div>
      )}
    </div>
  )
}
