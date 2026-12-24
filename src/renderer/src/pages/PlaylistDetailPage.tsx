import { useEffect, useState } from 'react'
import { EmptyState, Loader } from '../components/EmptyState'
import { navigate } from '../lib/router'
import { usePlaylists } from '../state/AppContext'
import type { Playlist } from '../../../shared/types'
import { LocalPlaylistView } from './playlists/LocalPlaylistView'
import { SavedYouTubePlaylistView } from './playlists/SavedYouTubePlaylistView'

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
    return <SavedYouTubePlaylistView playlist={playlist} />
  }

  return <LocalPlaylistView playlist={playlist} />
}
