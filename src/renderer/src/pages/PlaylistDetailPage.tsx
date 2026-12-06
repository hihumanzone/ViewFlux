import { useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '../components/Icons'
import { InlineSearch } from '../components/InlineSearch'
import { ChannelLine } from '../components/ChannelLine'
import { EmptyState, Loader } from '../components/EmptyState'
import { ListRow } from '../components/ListRow'
import { VideoCard } from '../components/VideoCard'
import { MasonryGrid } from '../components/MasonryGrid'
import { ViewModeToggle } from '../components/ViewModeToggle'
import { useViewMode } from '../lib/useViewMode'
import { Menu, MenuItem } from '../components/Menu'
import { VideoOptions } from '../components/VideoOptions'
import { navigate } from '../lib/router'
import { formatCount, formatVideoPublished } from '../lib/format'
import { toPlaylistVideo } from '../lib/map'
import { enrichVideoWithHistory } from '../lib/enrich'
import { setPlaylistShuffledIds, shuffleIds } from '../lib/playlistSession'
import { useCopyLink, playlistUrl } from '../lib/copyLink'
import { useRemotePlaylist } from '../lib/useRemotePlaylist'
import { useFeedback, useHistory, usePlaylists } from '../state/AppContext'
import type { Playlist, VideoSummary } from '../../../shared/types'

/** Views · age stats shown under the channel line of a playlist row. */
function RowStats({
  viewCount,
  published
}: {
  viewCount: number | null
  published: string | null
}): React.JSX.Element | null {
  const stats = [
    viewCount != null ? `${formatCount(viewCount)} views` : null,
    published
  ].filter(Boolean)
  if (stats.length === 0) return null
  return <div className="list-row__stats">{stats.join(' · ')}</div>
}

export function PlaylistDetailPage({ id }: { id: string }): React.JSX.Element {
  const { playlists } = usePlaylists()
  const [playlist, setPlaylist] = useState<Playlist | null | undefined>(undefined)

  useEffect(() => {
    setPlaylist(playlists.find((p) => p.id === id) ?? null)
  }, [playlists, id])

  if (playlist === undefined) {
    return (
      <div className="page">
        <Loader />
      </div>
    )
  }

  if (playlist === null) {
    return (
      <div className="page">
        <EmptyState
          icon="bookmark"
          title="Playlist not found"
          action={
            <button className="btn btn--tonal" onClick={() => navigate('#/playlists')}>
              Back to playlists
            </button>
          }
        />
      </div>
    )
  }

  if (playlist.kind === 'youtube' && playlist.youtubeId) {
    return <SavedYouTubePlaylist playlist={playlist} />
  }

  return <LocalPlaylist playlist={playlist} />
}

/** Bookmarks stored on this device: full reordering and removal. */
function LocalPlaylist({ playlist }: { playlist: Playlist }): React.JSX.Element {
  const { refreshPlaylists } = usePlaylists()
  const { historyMap } = useHistory()
  const { confirm, toast } = useFeedback()
  const [current, setCurrent] = useState(playlist)
  const [viewMode, setViewMode] = useViewMode('playlist-detail')
  const [searchQuery, setSearchQuery] = useState('')
  const [renaming, setRenaming] = useState(false)
  const [draftName, setDraftName] = useState(playlist.name)

  useEffect(() => {
    setCurrent(playlist)
    setDraftName(playlist.name)
    setRenaming(false)
  }, [playlist])

  const filteredVideos = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return current.videos
    const tokens = q.split(/\s+/).filter(Boolean)
    return current.videos.filter((video) => {
      const title = (video.title || '').toLowerCase()
      const author = (video.author || '').toLowerCase()
      return tokens.every((tok) => title.includes(tok) || author.includes(tok))
    })
  }, [current.videos, searchQuery])

  const playAll = (): void => {
    const first = filteredVideos[0]
    if (first) {
      setPlaylistShuffledIds(current.id, null)
      navigate(`#/watch/${first.videoId}?list=${current.id}`)
    }
  }

  const shufflePlay = (): void => {
    if (filteredVideos.length === 0) return
    const order = shuffleIds(filteredVideos.map((v) => v.videoId))
    setPlaylistShuffledIds(current.id, order)
    if (order[0]) navigate(`#/watch/${order[0]}?list=${current.id}`)
  }

  const commitRename = async (): Promise<void> => {
    const next = draftName.trim()
    setRenaming(false)
    if (!next || next === current.name) {
      setDraftName(current.name)
      return
    }
    try {
      await window.api.renamePlaylist(current.id, next)
      setCurrent((prev) => ({ ...prev, name: next }))
      await refreshPlaylists()
      toast(`Renamed playlist to “${next}”`)
    } catch {
      setDraftName(current.name)
      toast('Could not rename playlist')
    }
  }

  const exportPlaylist = (): void => {
    try {
      const data = JSON.stringify(current, null, 2)
      const blob = new Blob([data], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${current.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-playlist.json`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
      toast(`Exported “${current.name}”`)
    } catch {
      toast('Failed to export playlist')
    }
  }

  const removeItem = async (videoId: string): Promise<void> => {
    setCurrent(await window.api.removeFromPlaylist(current.id, videoId))
    await refreshPlaylists()
  }

  const move = async (from: number, to: number): Promise<void> => {
    if (to < 0 || to >= current.videos.length) return
    setCurrent(await window.api.movePlaylistItem(current.id, from, to))
    await refreshPlaylists()
  }

  const removePlaylist = async (): Promise<void> => {
    const ok = await confirm(`Delete the playlist “${current.name}”?`, {
      confirmLabel: 'Delete',
      danger: true
    })
    if (!ok) return
    await window.api.deletePlaylist(current.id)
    await refreshPlaylists()
    toast('Playlist deleted')
    navigate('#/playlists')
  }

  return (
    <div className="page">
      <div className="page__header">
        <div>
          {renaming ? (
            <form
              className="playlist-rename-form"
              onSubmit={(e) => {
                e.preventDefault()
                void commitRename()
              }}
            >
              <input
                className="input playlist-rename-form__input"
                aria-label="Playlist name"
                value={draftName}
                autoFocus
                onChange={(e) => setDraftName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation()
                    setDraftName(current.name)
                    setRenaming(false)
                  }
                }}
              />
              <button type="submit" className="btn btn--filled btn--sm" disabled={!draftName.trim()}>
                Save
              </button>
              <button
                type="button"
                className="btn btn--text btn--sm"
                onClick={() => {
                  setDraftName(current.name)
                  setRenaming(false)
                }}
              >
                Cancel
              </button>
            </form>
          ) : (
            <div className="playlist-title-row">
              <h1 className="page__title">{current.name}</h1>
              <button
                type="button"
                className="icon-btn icon-btn--sm"
                aria-label="Rename playlist"
                title="Rename playlist"
                onClick={() => {
                  setDraftName(current.name)
                  setRenaming(true)
                }}
              >
                <Icon name="edit" size={16} />
              </button>
            </div>
          )}
          <p className="page__subtitle">
            {current.videos.length} {current.videos.length === 1 ? 'video' : 'videos'} · local
            playlist
          </p>
        </div>
        <div className="page__actions">
          <button
            className="btn btn--filled"
            disabled={current.videos.length === 0}
            onClick={playAll}
          >
            <Icon name="play_arrow" size={18} />
            Play all
          </button>
          <button
            className="btn btn--tonal"
            disabled={current.videos.length === 0}
            onClick={shufflePlay}
            title="Shuffle playlist"
          >
            <Icon name="shuffle" size={18} />
            Shuffle
          </button>
          <ViewModeToggle value={viewMode} onChange={setViewMode} />
          <button
            className="icon-btn"
            aria-label="Export playlist"
            title="Export playlist"
            onClick={exportPlaylist}
          >
            <Icon name="download" size={18} />
          </button>
          <button
            className="icon-btn"
            aria-label="Delete playlist"
            title="Delete playlist"
            onClick={() => void removePlaylist()}
          >
            <Icon name="delete" size={20} />
          </button>
        </div>
      </div>

      {current.videos.length > 0 && (
        <div className="toolbar-row">
          <InlineSearch
            value={searchQuery}
            onChange={setSearchQuery}
            placeholder="Search playlist by title or keywords..."
            ariaLabel="Search playlist"
          />
          {searchQuery && (
            <div className="toolbar-row__count">
              {filteredVideos.length} {filteredVideos.length === 1 ? 'match' : 'matches'}
            </div>
          )}
        </div>
      )}

      {current.videos.length === 0 ? (
        <EmptyState
          icon="bookmark"
          title="This playlist is empty"
          message="Use the save option on any video to add it here."
        />
      ) : filteredVideos.length === 0 && searchQuery ? (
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
      ) : viewMode === 'grid' ? (
        <MasonryGrid key={current.id} className="animate-fade-up">
          {filteredVideos.map((video) => {
            const enrichedVideo = enrichVideoWithHistory(video, historyMap)
            return (
              <VideoCard
                key={video.videoId}
                video={enrichedVideo}
                to={`#/watch/${video.videoId}?list=${current.id}`}
              />
            )
          })}
        </MasonryGrid>
      ) : (
        <ul key={current.id} className="list animate-fade-up">
          {filteredVideos.map((video, index) => {
            const enrichedVideo = enrichVideoWithHistory(video, historyMap)
            return (
              <ListRow
                key={`${video.videoId}-${index}`}
                to={`#/watch/${video.videoId}?list=${current.id}`}
                videoId={video.videoId}
                thumbnail={enrichedVideo.thumbnail}
                title={enrichedVideo.title}
                duration={enrichedVideo.duration}
                isPremiere={enrichedVideo.isPremiere}
                isLive={enrichedVideo.isLive}
                actions={
                  <>
                    <VideoOptions video={enrichedVideo} label="Video options" />
                    {!searchQuery && (
                      <>
                        <button
                          className="icon-btn icon-btn--sm"
                          aria-label={`Move “${video.title}” up`}
                          disabled={index === 0}
                          onClick={() => void move(index, index - 1)}
                        >
                          <Icon name="up" size={18} />
                        </button>
                        <button
                          className="icon-btn icon-btn--sm"
                          aria-label={`Move “${video.title}” down`}
                          disabled={index === current.videos.length - 1}
                          onClick={() => void move(index, index + 1)}
                        >
                          <Icon name="down" size={18} />
                        </button>
                      </>
                    )}
                    <button
                      className="icon-btn icon-btn--sm"
                      aria-label={`Remove “${video.title}” from this playlist`}
                      onClick={() => void removeItem(video.videoId)}
                    >
                      <Icon name="close" size={18} />
                    </button>
                  </>
                }
              >
                <ChannelLine
                  name={enrichedVideo.author}
                  channelId={enrichedVideo.authorId ?? null}
                  avatar={enrichedVideo.authorAvatar ?? null}
                />
                <RowStats
                  viewCount={enrichedVideo.viewCount ?? null}
                  published={formatVideoPublished(enrichedVideo)}
                />
              </ListRow>
            )
          })}
        </ul>
      )}
    </div>
  )
}

/**
 * A saved reference to a real YouTube playlist. Contents are always fetched
 * live from YouTube, so the list never goes stale; only the reference itself
 * is stored locally (YouTube itself cannot be edited without signing in).
 */
function SavedYouTubePlaylist({ playlist }: { playlist: Playlist }): React.JSX.Element {
  const { refreshPlaylists, touchYoutubePlaylist } = usePlaylists()
  const { historyMap } = useHistory()
  const { confirm, toast } = useFeedback()
  const copyLink = useCopyLink()
  const [viewMode, setViewMode] = useViewMode('playlist-detail')
  const { playlist: remote, items, loading, loadingMore, error, loadMore, reload } =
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
      const data = JSON.stringify({
        id: playlist.youtubeId,
        title: remote?.title ?? playlist.name,
        author: remote?.author ?? playlist.author,
        count: items.length,
        videos: items
      }, null, 2)
      const blob = new Blob([data], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${(remote?.title ?? playlist.name).toLowerCase().replace(/[^a-z0-9]+/g, '-')}-playlist.json`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
      toast(`Exported “${remote?.title ?? playlist.name}”`)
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
    await window.api.deletePlaylist(playlist.id)
    await refreshPlaylists()
    navigate('#/playlists')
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
        <MenuItem
          icon="download"
          label="Export playlist (JSON)"
          onSelect={exportPlaylist}
        />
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
        <EmptyState icon="close" title="Could not reach YouTube" message={error} />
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
    </div>
  )
}
