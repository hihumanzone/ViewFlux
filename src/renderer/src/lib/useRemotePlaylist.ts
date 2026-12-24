import { useCallback, useEffect, useRef, useState } from 'react'
import type { RemotePlaylist, VideoSummary } from '../../../shared/types'

export interface RemotePlaylistState {
  playlist: RemotePlaylist | null
  items: VideoSummary[]
  loading: boolean
  loadingMore: boolean
  error: string | null
  loadMoreError: string | null
  hasMore: boolean
  loadMore: () => void
  reload: () => void
}

/**
 * Loads a public YouTube playlist and transparently appends further pages.
 * Shared by the remote playlist page and by saved YouTube playlists so both
 * stay in sync with YouTube instead of caching a stale copy.
 */
export function useRemotePlaylist(playlistId: string | null): RemotePlaylistState {
  const [playlist, setPlaylist] = useState<RemotePlaylist | null>(null)
  const [items, setItems] = useState<VideoSummary[]>([])
  const [continuation, setContinuation] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)
  const genRef = useRef(0)

  useEffect(() => {
    const gen = ++genRef.current
    setPlaylist(null)
    setItems([])
    setContinuation(null)
    setLoadingMore(false)
    setError(null)
    setLoadMoreError(null)
    if (!playlistId) {
      setLoading(false)
      return
    }
    setLoading(true)
    void window.api
      .getRemotePlaylist(playlistId)
      .then((result) => {
        if (genRef.current !== gen) return
        setPlaylist(result)
        setItems(result.items)
        setContinuation(result.continuation)
      })
      .catch((err: unknown) => {
        if (genRef.current === gen) {
          setError(err instanceof Error ? err.message : String(err))
        }
      })
      .finally(() => {
        if (genRef.current === gen) setLoading(false)
      })
  }, [playlistId, nonce])

  const loadMore = useCallback((): void => {
    if (!continuation || loadingMore) return
    const gen = genRef.current
    setLoadingMore(true)
    setLoadMoreError(null)
    void window.api
      .remotePlaylistMore(continuation)
      .then((next) => {
        if (genRef.current !== gen) return
        setItems((prev) => {
          const seen = new Set(prev.map((v) => v.videoId))
          return [...prev, ...next.items.filter((v) => !seen.has(v.videoId))]
        })
        setContinuation(next.continuation)
      })
      .catch((err: unknown) => {
        if (genRef.current === gen) {
          setLoadMoreError(err instanceof Error ? err.message : 'Failed to load more items')
        }
      })
      .finally(() => {
        if (genRef.current === gen) setLoadingMore(false)
      })
  }, [continuation, loadingMore])

  const reload = useCallback((): void => setNonce((n) => n + 1), [])

  return {
    playlist,
    items,
    loading,
    loadingMore,
    error,
    loadMoreError,
    hasMore: Boolean(continuation),
    loadMore,
    reload
  }
}
