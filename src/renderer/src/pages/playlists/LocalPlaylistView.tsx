import { useEffect, useMemo, useState } from 'react'
import { Icon } from '../../components/Icons'
import { InlineSearch } from '../../components/InlineSearch'
import { ChannelLine } from '../../components/ChannelLine'
import { EmptyState } from '../../components/EmptyState'
import { ListRow } from '../../components/ListRow'
import { VideoCard } from '../../components/VideoCard'
import { MasonryGrid } from '../../components/MasonryGrid'
import { ViewModeToggle } from '../../components/ViewModeToggle'
import { VideoOptions } from '../../components/VideoOptions'
import { useViewMode } from '../../lib/useViewMode'
import { navigate } from '../../lib/router'
import { formatCount, formatVideoPublished } from '../../lib/format'
import { enrichVideoWithHistory } from '../../lib/enrich'
import { setPlaylistShuffledIds, shuffleIds } from '../../lib/playlistSession'
import { useFeedback, useHistory, usePlaylists } from '../../state/AppContext'
import type { Playlist } from '../../../../shared/types'
import { downloadJsonFile, safePlaylistFilename } from './playlistExport'

export function RowStats({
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

export function LocalPlaylistView({ playlist }: { playlist: Playlist }): React.JSX.Element {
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
      downloadJsonFile(safePlaylistFilename(current.name), current)
      toast(`Exported “${current.name}”`)
    } catch {
      toast('Failed to export playlist')
    }
  }

  const removeItem = async (videoId: string): Promise<void> => {
    try {
      setCurrent(await window.api.removeFromPlaylist(current.id, videoId))
      await refreshPlaylists()
    } catch {
      toast('Could not remove video from playlist')
    }
  }

  const move = async (from: number, to: number): Promise<void> => {
    if (to < 0 || to >= current.videos.length) return
    try {
      setCurrent(await window.api.movePlaylistItem(current.id, from, to))
      await refreshPlaylists()
    } catch {
      toast('Could not reorder playlist')
    }
  }

  const removePlaylist = async (): Promise<void> => {
    const ok = await confirm(`Delete the playlist “${current.name}”?`, {
      confirmLabel: 'Delete',
      danger: true
    })
    if (!ok) return
    try {
      await window.api.deletePlaylist(current.id)
      await refreshPlaylists()
      toast('Playlist deleted')
      navigate('#/playlists')
    } catch {
      toast('Could not delete playlist')
    }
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
