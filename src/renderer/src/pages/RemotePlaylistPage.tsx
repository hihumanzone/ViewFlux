import { useEffect, useMemo, useRef, useState } from 'react'
import { VideoCard } from '../components/VideoCard'
import { MasonryGrid } from '../components/MasonryGrid'
import { EmptyState, Loader } from '../components/EmptyState'
import { Icon } from '../components/Icons'
import { InlineSearch } from '../components/InlineSearch'
import { ListRow } from '../components/ListRow'
import { ChannelLine } from '../components/ChannelLine'
import { VideoOptions } from '../components/VideoOptions'
import { ViewModeToggle } from '../components/ViewModeToggle'
import { useViewMode } from '../lib/useViewMode'
import { formatCount, formatVideoPublished } from '../lib/format'
import { navigate } from '../lib/router'
import { useRemotePlaylist } from '../lib/useRemotePlaylist'
import { useCopyLink, playlistUrl } from '../lib/copyLink'
import { toPlaylistVideo } from '../lib/map'
import { enrichVideoWithHistory } from '../lib/enrich'
import { setPlaylistShuffledIds, shuffleIds } from '../lib/playlistSession'
import { useFeedback, useHistory, usePlaylists } from '../state/AppContext'

/** A public YouTube playlist opened straight from search, without saving it. */
export function RemotePlaylistPage({ playlistId }: { playlistId: string }): React.JSX.Element {
  const { playlist, items, loading, loadingMore, error, loadMoreError, loadMore, reload } =
    useRemotePlaylist(playlistId)
  const {
    saveYoutubePlaylist,
    isYoutubePlaylistSaved,
    removeYoutubePlaylist,
    refreshPlaylists
  } = usePlaylists()
  const { historyMap } = useHistory()
  const { toast } = useFeedback()
  const copyLink = useCopyLink()
  const [viewMode, setViewMode] = useViewMode('remote-playlist')
  const [saving, setSaving] = useState(false)
  const [copying, setCopying] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')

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

  const sentinelRef = useRef<HTMLDivElement>(null)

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

  const save = async (): Promise<void> => {
    if (!playlist || saving) return
    setSaving(true)
    try {
      await saveYoutubePlaylist({
        youtubeId: playlist.id,
        name: playlist.title,
        author: playlist.author,
        countText: playlist.countText,
        thumbnail: playlist.thumbnail
      })
    } finally {
      setSaving(false)
    }
  }

  /** The header button is a toggle, so the saved state is visible in the UI. */
  const remove = async (): Promise<void> => {
    if (!playlist || saving) return
    setSaving(true)
    try {
      await removeYoutubePlaylist(playlist.id)
      await refreshPlaylists()
    } finally {
      setSaving(false)
    }
  }

  /**
   * Freeze the fetched videos into a local playlist on this device, so the
   * contents stay available if the YouTube playlist is later deleted.
   */
  const saveAsLocalCopy = async (): Promise<void> => {
    if (!playlist || copying || items.length === 0) return
    setCopying(true)
    try {
      await window.api.createPlaylistWithVideos(
        `${playlist.title} (copy)`,
        items.map((video) => toPlaylistVideo(enrichVideoWithHistory(video, historyMap)))
      )
      await refreshPlaylists()
      toast(`Saved “${playlist.title}” as a local copy`)
    } catch {
      toast('Could not save local copy')
    } finally {
      setCopying(false)
    }
  }

  if (error) {
    return (
      <div className="page">
        <EmptyState
          icon="close"
          title="Could not load playlist"
          message={error}
          action={
            <button type="button" className="btn btn--tonal" onClick={reload}>
              Try again
            </button>
          }
        />
      </div>
    )
  }

  if (loading || !playlist) {
    return (
      <div className="page">
        <Loader label="Loading playlist…" />
      </div>
    )
  }

  const playAll = (): void => {
    const first = filteredItems[0]
    const listId = `yt:${playlist.id}`
    if (first) {
      setPlaylistShuffledIds(listId, null)
      navigate(`#/watch/${first.videoId}?list=${listId}`)
    }
  }

  const shufflePlay = (): void => {
    if (filteredItems.length === 0) return
    const listId = `yt:${playlist.id}`
    const order = shuffleIds(filteredItems.map((v) => v.videoId))
    setPlaylistShuffledIds(listId, order)
    if (order[0]) navigate(`#/watch/${order[0]}?list=${listId}`)
  }

  const metaParts = [
    playlist.countText,
    playlist.views,
    playlist.lastUpdated
  ].filter(Boolean)

  return (
    <div className="page">
      <header className="ytpl-header">
        {playlist.thumbnail ? (
          <img
            className="ytpl-header__thumb"
            src={playlist.thumbnail}
            alt=""
            referrerPolicy="no-referrer"
          />
        ) : (
          <div className="ytpl-header__thumb ytpl-header__thumb--fallback">
            <Icon name="playlist" size={30} />
          </div>
        )}
        <div className="ytpl-header__body">
          <h1 className="ytpl-header__title">{playlist.title}</h1>
          {playlist.author && (
            <div className="ytpl-header__author">
              <ChannelLine
                name={playlist.author}
                channelId={playlist.authorId ?? null}
                avatar={playlist.authorAvatar ?? null}
              />
            </div>
          )}
          {metaParts.length > 0 && <p className="ytpl-header__meta">{metaParts.join(' · ')}</p>}
          {playlist.description && <p className="ytpl-header__desc">{playlist.description}</p>}
          <div className="ytpl-header__actions">
            <button className="btn btn--filled" disabled={items.length === 0} onClick={playAll}>
              <Icon name="play_arrow" size={18} />
              Play all
            </button>
            <button
              className="btn btn--tonal"
              disabled={filteredItems.length === 0}
              onClick={shufflePlay}
              title="Shuffle playlist"
            >
              <Icon name="shuffle" size={18} />
              Shuffle
            </button>
            {isYoutubePlaylistSaved(playlist.id) ? (
              <button
                className="btn btn--tonal"
                disabled={saving}
                onClick={() => void remove()}
              >
                <Icon name="bookmarkFilled" size={18} />
                Remove from playlist
              </button>
            ) : (
              <button className="btn btn--tonal" disabled={saving} onClick={() => void save()}>
                <Icon name="bookmark" size={18} />
                Save to playlist
              </button>
            )}
            <button
              className="btn btn--text"
              onClick={() => copyLink(playlistUrl(playlist.id))}
            >
              <Icon name="link" size={18} />
              Copy link
            </button>
            <button
              className="btn btn--text"
              disabled={copying || items.length === 0}
              onClick={() => void saveAsLocalCopy()}
            >
              <Icon name="download" size={18} />
              Save as local copy
            </button>
            <ViewModeToggle value={viewMode} onChange={setViewMode} className="ytpl-header__view-mode" />
          </div>
        </div>
      </header>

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

      {items.length === 0 ? (
        <EmptyState icon="playlist" title="This playlist is empty" />
      ) : filteredItems.length === 0 && searchQuery ? (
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
        <>
          <MasonryGrid key={playlist.id} className="animate-fade-up">
            {filteredItems.map((video, index) => {
              const enrichedVideo = enrichVideoWithHistory(video, historyMap)
              return (
                <VideoCard
                  key={`${video.videoId}-${index}`}
                  video={enrichedVideo}
                  to={`#/watch/${video.videoId}?list=yt:${playlist.id}`}
                />
              )
            })}
          </MasonryGrid>
          {!searchQuery && <div ref={sentinelRef} />}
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
        </>
      ) : (
        <>
          <ul key={playlist.id} className="list animate-fade-up">
            {filteredItems.map((video, index) => {
              const enrichedVideo = enrichVideoWithHistory(video, historyMap)
              return (
                <ListRow
                  key={`${video.videoId}-${index}`}
                  to={`#/watch/${video.videoId}?list=yt:${playlist.id}`}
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
                    artists={enrichedVideo.artists}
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
          {!searchQuery && <div ref={sentinelRef} />}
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
        </>
      )}
    </div>
  )
}
