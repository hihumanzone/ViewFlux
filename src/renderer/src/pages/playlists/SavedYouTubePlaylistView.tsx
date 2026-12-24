import { useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '../../components/Icons'
import { InlineSearch } from '../../components/InlineSearch'
import { ChannelLine } from '../../components/ChannelLine'
import { EmptyState, Loader } from '../../components/EmptyState'
import { ListRow } from '../../components/ListRow'
import { VideoCard } from '../../components/VideoCard'
import { MasonryGrid } from '../../components/MasonryGrid'
import { ViewModeToggle } from '../../components/ViewModeToggle'
import { Menu, MenuItem } from '../../components/Menu'
import { VideoOptions } from '../../components/VideoOptions'
import { useViewMode } from '../../lib/useViewMode'
import { navigate } from '../../lib/router'
import { formatVideoPublished } from '../../lib/format'
import { toPlaylistVideo } from '../../lib/map'
import { enrichVideoWithHistory } from '../../lib/enrich'
import { setPlaylistShuffledIds, shuffleIds } from '../../lib/playlistSession'
import { useCopyLink, playlistUrl } from '../../lib/copyLink'
import { useRemotePlaylist } from '../../lib/useRemotePlaylist'
import { useFeedback, useHistory, usePlaylists } from '../../state/AppContext'
import type { Playlist, VideoSummary } from '../../../../shared/types'
import { RowStats } from './LocalPlaylistView'
import { downloadJsonFile, safePlaylistFilename } from './playlistExport'

export function SavedYouTubePlaylistView({ playlist }: { playlist: Playlist }): React.JSX.Element {
  const { refreshPlaylists, touchYoutubePlaylist } = usePlaylists()
  const { historyMap } = useHistory()
  const { confirm, toast } = useFeedback()
  const copyLink = useCopyLink()
  const [viewMode, setViewMode] = useViewMode('playlist-detail')
  const { playlist: remote, items, loading, loadingMore, error, loadMoreError, loadMore, reload } =
    useRemotePlaylist(playlist.youtubeId ?? null)
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null)
  const [busy, setBusy] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const sentinelRef = useRef<HTMLDivElement>(null)
  const syncPendingRef = useRef(false)

  useEffect(() => {
    if (!syncPendingRef.current || loading) return
    syncPendingRef.current = false
    if (error) {
      toast('Could not sync with YouTube')
      return
    }
    if (remote) {
      touchYoutubePlaylist({
        ...playlist,
        name: remote.title,
        countText: remote.countText,
        thumbnail: remote.thumbnail
      })
      toast('Synced with YouTube')
    }
  }, [loading, error, remote, playlist, touchYoutubePlaylist, toast])

  useEffect(() => {
    const el = sentinelRef.current
    if (!el) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) loadMore()
      },
      { rootMargin: '600px' }
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [loadMore])

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return items
    const tokens = q.split(/\s+/).filter(Boolean)
    return items.filter((video) => {
      const title = (video.title || '').toLowerCase()
      const author = (video.author || '').toLowerCase()
      return tokens.every((tok) => title.includes(tok) || author.includes(tok))
    })
  }, [items, searchQuery])

  const playAll = (): void => {
    const first = filteredItems[0]
    const listId = `yt:${playlist.youtubeId}`
    if (first) {
      setPlaylistShuffledIds(listId, null)
      navigate(`#/watch/${first.videoId}?list=${listId}`)
    }
  }

  const shufflePlay = (): void => {
    if (filteredItems.length === 0) return
    const listId = `yt:${playlist.youtubeId}`
    const order = shuffleIds(filteredItems.map((v) => v.videoId))
    setPlaylistShuffledIds(listId, order)
    if (order[0]) navigate(`#/watch/${order[0]}?list=${listId}`)
  }

  const exportPlaylist = (): void => {
    setMenuAnchor(null)
    try {
      const title = remote?.title ?? playlist.name
      downloadJsonFile(safePlaylistFilename(title), {
        id: playlist.youtubeId,
        title,
        author: remote?.author ?? playlist.author,
        count: items.length,
        videos: items
      })
      toast(`Exported “${title}”`)
    } catch {
      toast('Failed to export playlist')
    }
  }

  const sync = (): void => {
    setMenuAnchor(null)
    syncPendingRef.current = true
    reload()
  }

  const saveCopy = async (): Promise<void> => {
    setMenuAnchor(null)
    if (items.length === 0 || busy) return
    setBusy(true)
    try {
      const created = await window.api.createPlaylistWithVideos(
        `${remote?.title ?? playlist.name} (copy)`,
        items.map((video) => toPlaylistVideo(enrichVideoWithHistory(video, historyMap)))
      )
      await refreshPlaylists()
      toast(`Saved ${items.length} videos as “${created.name}”`)
    } catch {
      toast('Could not save local copy')
    } finally {
      setBusy(false)
    }
  }

  const removeReference = async (): Promise<void> => {
    setMenuAnchor(null)
    const ok = await confirm(
      `Remove “${playlist.name}” from your playlists? The playlist stays on YouTube.`,
      { confirmLabel: 'Remove', danger: true }
    )
    if (!ok) return
    try {
      await window.api.deletePlaylist(playlist.id)
      await refreshPlaylists()
      navigate('#/playlists')
    } catch {
      toast('Could not remove playlist')
    }
  }

  const metaParts = [
    remote?.author ?? playlist.author,
    remote?.countText ?? playlist.countText,
    remote?.lastUpdated,
    'Synced with YouTube'
  ].filter(Boolean)

  return (
    <div className="page">
      <div className="page__header">
        <div>
          <h1 className="page__title">{remote?.title ?? playlist.name}</h1>
          <p className="page__subtitle">{metaParts.join(' · ')}</p>
        </div>
        <div className="page__actions">
          <button className="btn btn--filled" disabled={items.length === 0} onClick={playAll}>
            <Icon name="play_arrow" size={18} />
            Play all
          </button>
          <button
            className="btn btn--tonal"
            disabled={items.length === 0}
            onClick={shufflePlay}
            title="Shuffle playlist"
          >
            <Icon name="shuffle" size={18} />
            Shuffle
          </button>
          <ViewModeToggle value={viewMode} onChange={setViewMode} />
          <button className="icon-btn" aria-label="Playlist options" aria-haspopup="menu" onClick={(e) => setMenuAnchor(e.currentTarget)}>
            <Icon name="more" size={20} />
          </button>
        </div>
      </div>

      {items.length > 0 && (
        <div className="toolbar-row">
          <InlineSearch
            value={searchQuery}
            onChange={setSearchQuery}
            placeholder="Search playlist by title or keywords..."
            ariaLabel="Search playlist"
          />
          {searchQuery && (
            <div className="toolbar-row__count">
              {filteredItems.length} {filteredItems.length === 1 ? 'match' : 'matches'}
            </div>
          )}
        </div>
      )}

      <Menu anchor={menuAnchor} open={Boolean(menuAnchor)} onClose={() => setMenuAnchor(null)} align="end">
        {playlist.youtubeId && (
          <MenuItem
            icon="link"
            label="Copy link"
            hint="YouTube"
            onSelect={() => {
              setMenuAnchor(null)
              copyLink(playlistUrl(playlist.youtubeId!))
            }}
          />
        )}
        <MenuItem icon="refresh" label="Sync now" onSelect={sync} />
        <MenuItem icon="download" label="Export playlist (JSON)" onSelect={exportPlaylist} />
        <MenuItem
          icon="bookmark"
          label="Save a local copy"
          hint={items.length > 0 ? `${items.length}` : undefined}
          onSelect={() => void saveCopy()}
        />
        <MenuItem
          icon="delete"
          label="Remove from playlists"
          danger
          onSelect={() => void removeReference()}
        />
      </Menu>

      {error && (
        <EmptyState
          icon="close"
          title="Could not reach YouTube"
          message={error}
          action={
            <button type="button" className="btn btn--tonal" onClick={reload}>
              Try again
            </button>
          }
        />
      )}

      {!error && loading && <Loader label="Loading playlist from YouTube…" />}

      {!error && !loading && items.length === 0 && (
        <EmptyState icon="playlist" title="This playlist is empty" />
      )}

      {filteredItems.length === 0 && searchQuery && (
        <EmptyState
          icon="search"
          title="No matching videos"
          message={`No videos matching “${searchQuery}” were found in this playlist.`}
          action={
            <button className="btn btn--tonal" onClick={() => setSearchQuery('')}>
              Clear search
            </button>
          }
        />
      )}

      {filteredItems.length > 0 && (
        viewMode === 'grid' ? (
          <MasonryGrid key={`yt-synced-${playlist.id}`} className="animate-fade-up">
            {filteredItems.map((video: VideoSummary) => {
              const enrichedVideo = enrichVideoWithHistory(video, historyMap)
              return (
                <VideoCard
                  key={video.videoId}
                  video={enrichedVideo}
                  to={`#/watch/${video.videoId}?list=yt:${playlist.youtubeId}`}
                />
              )
            })}
          </MasonryGrid>
        ) : (
          <ul key={`yt-synced-${playlist.id}`} className="list animate-fade-up">
            {filteredItems.map((video: VideoSummary, index: number) => {
              const enrichedVideo = enrichVideoWithHistory(video, historyMap)
              return (
                <ListRow
                  key={`${video.videoId}-${index}`}
                  to={`#/watch/${video.videoId}?list=yt:${playlist.youtubeId}`}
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
                    channelId={enrichedVideo.authorId}
                    avatar={enrichedVideo.authorAvatar}
                  />
                  <RowStats
                    viewCount={enrichedVideo.viewCount}
                    published={formatVideoPublished(enrichedVideo)}
                  />
                </ListRow>
              )
            })}
          </ul>
        )
      )}

      {items.length > 0 && !searchQuery && <div ref={sentinelRef} />}
      {loadingMore && <Loader label="Loading more…" />}
      {!loadingMore && loadMoreError && (
        <div className="notice notice--error">
          <Icon name="close" size={18} />
          <span>{loadMoreError}</span>
          <button type="button" className="btn btn--sm btn--text" onClick={loadMore}>
            Retry
          </button>
        </div>
      )}
    </div>
  )
}
