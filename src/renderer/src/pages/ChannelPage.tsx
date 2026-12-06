import { useCallback, useEffect, useRef, useState } from 'react'
import { VideoCard } from '../components/VideoCard'
import { ListRow } from '../components/ListRow'
import { VideoOptions } from '../components/VideoOptions'
import { PlaylistCard } from '../components/ResultCards'
import { MasonryGrid } from '../components/MasonryGrid'
import { BookmarkChannelDialog } from '../components/BookmarkChannelDialog'
import { Icon, MusicBadge } from '../components/Icons'
import { Menu, MenuItem } from '../components/Menu'
import { EmptyState, Loader } from '../components/EmptyState'
import { ViewModeToggle } from '../components/ViewModeToggle'
import { useViewMode } from '../lib/useViewMode'
import { formatCount, formatVideoPublished } from '../lib/format'
import { enrichVideoWithHistory } from '../lib/enrich'
import { useHistory, useSavedChannels } from '../state/AppContext'
import { useCopyLink, useOpenExternal, channelUrl } from '../lib/copyLink'
import { useAsync } from '../lib/useAsync'
import { useBrokenImage } from '../lib/useBrokenImage'
import { usePresence } from '../lib/usePresence'
import { navigate } from '../lib/router'
import type {
  AboutInfo,
  ChannelInfo,
  ChannelSort,
  ChannelVideosPage,
  PlaylistSummary,
  VideoSummary
} from '../../../shared/types'

const KNOWN_TABS = ['videos', 'playlists', 'releases', 'live', 'about']
const FALLBACK_TABS = ['videos', 'playlists', 'about']

const SORTS: { id: ChannelSort; label: string }[] = [
  { id: 'newest', label: 'Newest' },
  { id: 'popular', label: 'Most popular' },
  { id: 'oldest', label: 'Oldest' }
]

interface VideosState {
  items: VideoSummary[]
  continuation: string | null
  loading: boolean
  fetched: boolean
}

interface PlaylistState {
  items: PlaylistSummary[]
  continuation: string | null
  loading: boolean
  fetched: boolean
}

const EMPTY_LIST: PlaylistState = { items: [], continuation: null, loading: false, fetched: false }

export function ChannelPage({
  channelId,
  initialTab
}: {
  channelId: string
  initialTab: string | null
}): React.JSX.Element {
  const { savedChannels, toggleFavoriteChannel } = useSavedChannels()
  const { historyMap } = useHistory()
  const [bookmarkModalOpen, setBookmarkModalOpen] = useState(false)
  const bookmarkPresence = usePresence(bookmarkModalOpen, 200)
  const [optionsAnchor, setOptionsAnchor] = useState<HTMLElement | null>(null)
  const copyLink = useCopyLink()
  const openExternal = useOpenExternal()
  const [viewMode, setViewMode] = useViewMode('channel-videos')

  // ---- Channel info ----------------------------------------------------------
  const { data: info = null, error, reload: reloadInfo } = useAsync<ChannelInfo>(
    () => window.api.getChannel(channelId),
    [channelId]
  )

  const canonicalId = info?.id || channelId
  const savedChannel = savedChannels.find(
    (c) => c.channelId === channelId || (info && c.channelId === info.id)
  )
  const isSaved = Boolean(savedChannel)
  const isFavorite = Boolean(savedChannel?.isFavorite)
  // InnerTube omits tabs a channel does not expose (no playlists, say); fall
  // back to the full set so the tab bar never renders empty.
  const normalizedTabs = (info?.tabs ?? [])
    .map((t) => t.toLowerCase())
    .filter((t) => KNOWN_TABS.includes(t))
    .sort((a, b) => KNOWN_TABS.indexOf(a) - KNOWN_TABS.indexOf(b))
  const tabs = normalizedTabs.length > 0 ? normalizedTabs : FALLBACK_TABS
  // The tab lives in the URL (`?tab=`) so it survives a reload, can be linked
  // to, and Back/Alt+Left steps out of it like any other navigation. The route
  // is the source of truth; this only mirrors it for synchronous reads.
  const [tab, setTab] = useState<string>(initialTab ?? 'videos')
  useEffect(() => {
    setTab(initialTab ?? 'videos')
  }, [initialTab])

  useEffect(() => {
    if (info && !initialTab) {
      if (tabs.length > 0 && !tabs.includes(tab)) {
        setTab(tabs[0])
      }
    }
  }, [info, initialTab, tabs, tab])

  const selectTab = useCallback(
    (next: string) => {
      setTab(next)
      navigate(`#/channel/${channelId}?tab=${next}`)
    },
    [channelId]
  )
  const [sort, setSort] = useState<ChannelSort>('newest')
  const [sortMenu, setSortMenu] = useState(false)
  const [sortAnchor, setSortAnchor] = useState<HTMLElement | null>(null)
  const [avatarFailed, setAvatarFailed] = useState(false)
  const [avatarAttempt, setAvatarAttempt] = useState(0)
  const { broken: bannerFailed, onError: onBannerError } = useBrokenImage(info?.banner)

  useEffect(() => {
    setAvatarFailed(false)
    setAvatarAttempt(0)
  }, [info?.avatar])

  const [videos, setVideos] = useState<VideosState>({
    items: [],
    continuation: null,
    loading: false,
    fetched: false
  })
  const [liveStreams, setLiveStreams] = useState<VideosState>({
    items: [],
    continuation: null,
    loading: false,
    fetched: false
  })
  // Paginated, so it keeps its own continuation rather than going through
  // useAsync — the hook models "fetch once per input", this is "fetch then
  // append".
  const [playlists, setPlaylists] = useState<PlaylistState>(EMPTY_LIST)
  const [releases, setReleases] = useState<PlaylistState>(EMPTY_LIST)

  const sentinelRef = useRef<HTMLDivElement>(null)
  const videoReqRef = useRef(0)
  const liveReqRef = useRef(0)
  const playlistsReqRef = useRef(0)
  const releasesReqRef = useRef(0)

  useEffect(() => {
    liveReqRef.current += 1
    playlistsReqRef.current += 1
    releasesReqRef.current += 1
    setLiveStreams({ items: [], continuation: null, loading: false, fetched: false })
    setPlaylists(EMPTY_LIST)
    setReleases(EMPTY_LIST)
  }, [channelId])

  // ---- Videos (per sort) -------------------------------------------------------
  useEffect(() => {
    if (tab !== 'videos') return
    if (info && !tabs.includes('videos')) return
    const id = ++videoReqRef.current
    setVideos((prev) => ({ ...prev, loading: true, items: [], continuation: null }))
    void window.api
      .getChannelVideos(channelId, sort)
      .then((page: ChannelVideosPage) => {
        if (videoReqRef.current !== id) return
        setVideos({
          items: page.items,
          continuation: page.continuation,
          loading: false,
          fetched: true
        })
      })
      .catch(() => {
        if (videoReqRef.current === id)
          setVideos({ items: [], continuation: null, loading: false, fetched: true })
      })
  }, [channelId, sort, tab])

  const loadMoreVideos = useCallback(async () => {
    if (!videos.continuation || videos.loading) return
    const id = videoReqRef.current
    setVideos((prev) => ({ ...prev, loading: true }))
    try {
      const page = await window.api.channelVideosMore(videos.continuation as string)
      if (videoReqRef.current !== id) return
      setVideos((prev) => {
        const seen = new Set(prev.items.map((v) => v.videoId))
        return {
          items: [...prev.items, ...page.items.filter((v) => !seen.has(v.videoId))],
          continuation: page.continuation,
          loading: false,
          fetched: true
        }
      })
    } catch {
      if (videoReqRef.current === id) {
        setVideos((prev) => ({ ...prev, continuation: null, loading: false }))
      }
    }
  }, [videos.continuation, videos.loading])

  // ---- Past live streams (lazy, cached) ----------------------------------------
  useEffect(() => {
    if (tab !== 'live' || liveStreams.fetched || liveStreams.loading) return
    const id = ++liveReqRef.current
    setLiveStreams((prev) => ({ ...prev, loading: true }))
    void window.api
      .getChannelLiveStreams(channelId)
      .then((page: ChannelVideosPage) => {
        if (liveReqRef.current !== id) return
        setLiveStreams({
          items: page.items,
          continuation: page.continuation,
          loading: false,
          fetched: true
        })
      })
      .catch(() => {
        if (liveReqRef.current === id)
          setLiveStreams({ items: [], continuation: null, loading: false, fetched: true })
      })
  }, [tab, channelId, liveStreams.fetched, liveStreams.loading])

  const loadMoreLiveStreams = useCallback(async () => {
    if (!liveStreams.continuation || liveStreams.loading) return
    const id = liveReqRef.current
    setLiveStreams((prev) => ({ ...prev, loading: true }))
    try {
      const page = await window.api.channelLiveStreamsMore(liveStreams.continuation as string)
      if (liveReqRef.current !== id) return
      setLiveStreams((prev) => {
        const seen = new Set(prev.items.map((v) => v.videoId))
        return {
          items: [...prev.items, ...page.items.filter((v) => !seen.has(v.videoId))],
          continuation: page.continuation,
          loading: false,
          fetched: true
        }
      })
    } catch {
      if (liveReqRef.current === id) {
        setLiveStreams((prev) => ({ ...prev, continuation: null, loading: false }))
      }
    }
  }, [liveStreams.continuation, liveStreams.loading])

  // ---- Playlists / releases (lazy, cached) --------------------------------------
  useEffect(() => {
    if (tab !== 'playlists' || playlists.fetched || playlists.loading) return
    const id = ++playlistsReqRef.current
    setPlaylists((prev) => ({ ...prev, loading: true }))
    void window.api
      .getChannelPlaylists(channelId)
      .then((page) => {
        if (playlistsReqRef.current === id) {
          setPlaylists({
            items: page.items,
            continuation: page.continuation,
            loading: false,
            fetched: true
          })
        }
      })
      .catch(() => {
        if (playlistsReqRef.current === id) {
          setPlaylists({ items: [], continuation: null, loading: false, fetched: true })
        }
      })
  }, [tab, channelId, playlists.fetched, playlists.loading])

  // Music channels list their albums on a "Releases" tab; only music channels
  // get the tab in the first place, so an empty response is a normal outcome.
  useEffect(() => {
    if (tab !== 'releases' || releases.fetched || releases.loading) return
    const id = ++releasesReqRef.current
    setReleases((prev) => ({ ...prev, loading: true }))
    void window.api
      .getChannelReleases(channelId)
      .then((page) => {
        if (releasesReqRef.current === id) {
          setReleases({
            items: page.items,
            continuation: page.continuation,
            loading: false,
            fetched: true
          })
        }
      })
      .catch(() => {
        if (releasesReqRef.current === id) {
          setReleases({ items: [], continuation: null, loading: false, fetched: true })
        }
      })
  }, [tab, channelId, releases.fetched, releases.loading])

  const loadMoreReleases = useCallback(async () => {
    if (!releases.continuation || releases.loading) return
    const id = releasesReqRef.current
    setReleases((prev) => ({ ...prev, loading: true }))
    try {
      const page = await window.api.channelReleasesMore(releases.continuation as string)
      if (releasesReqRef.current !== id) return
      setReleases((prev) => {
        const seen = new Set(prev.items.map((p) => p.id))
        return {
          items: [...prev.items, ...page.items.filter((p) => !seen.has(p.id))],
          continuation: page.continuation,
          loading: false,
          fetched: true
        }
      })
    } catch {
      if (releasesReqRef.current === id) {
        setReleases((prev) => ({ ...prev, continuation: null, loading: false }))
      }
    }
  }, [releases.continuation, releases.loading])

  // ---- About (lazy) ------------------------------------------------------------
  // Only requested when the tab is open. A failure renders as a channel with no
  // description, which is what a channel without one looks like anyway.
  const { data: about, error: aboutError } = useAsync<AboutInfo>(
    () => window.api.getChannelAbout(channelId),
    [channelId],
    { enabled: tab === 'about' }
  )

  // ---- Infinite scroll ---------------------------------------------------------
  useEffect(() => {
    const el = sentinelRef.current
    if (!el) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries[0]?.isIntersecting) return
        if (tab === 'videos') void loadMoreVideos()
        else if (tab === 'live') void loadMoreLiveStreams()
        else if (tab === 'releases') void loadMoreReleases()
      },
      { rootMargin: '600px' }
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [tab, loadMoreVideos, loadMoreLiveStreams, loadMoreReleases])

  if (error) {
    // Transient network failures are common here, so offer a retry rather than
    // making the user go back and re-enter the channel.
    return (
      <div className="page">
        <EmptyState
          icon="close"
          title="Could not load channel"
          message={error}
          action={
            <button type="button" className="btn btn--tonal" onClick={reloadInfo}>
              Try again
            </button>
          }
        />
      </div>
    )
  }

  return (
    <div className="channel">
      {/* ---- Banner + header ---- */}
      <header className="channel__hero">
        {info?.banner && !bannerFailed ? (
          <img
            className="channel__banner"
            src={info.banner}
            alt=""
            referrerPolicy="no-referrer"
            onError={onBannerError}
          />
        ) : (
          <div className="channel__banner channel__banner--fallback" />
        )}
        <div className="channel__head">
          {info?.avatar && !avatarFailed ? (
            <img
              key={avatarAttempt}
              className="channel__avatar"
              src={
                avatarAttempt > 0
                  ? `${info.avatar}${info.avatar.includes('?') ? '&' : '?'}r=${avatarAttempt}`
                  : info.avatar
              }
              alt=""
              referrerPolicy="no-referrer"
              onError={() => {
                // CDNs occasionally 403/hiccup; retry once before falling back.
                if (avatarAttempt < 1) setAvatarAttempt(avatarAttempt + 1)
                else setAvatarFailed(true)
              }}
            />
          ) : (
            <div className="channel__avatar channel__avatar--fallback">
              {info?.name.slice(0, 1).toUpperCase() ?? ''}
            </div>
          )}
          <div className="channel__head-text">
            <h1 className="channel__name">
              <span className="channel__name-text">{info?.name ?? '…'}</span>
              {info?.isMusic && <MusicBadge size={20} />}
            </h1>
            <div className="channel__meta">
              {info?.handle && <span>{info.handle}</span>}
              {info?.subscribers && <span>{info.subscribers}</span>}
              {info?.videoCount && <span>{info.videoCount}</span>}
            </div>
            {info?.description && <p className="channel__tagline">{info.description}</p>}
          </div>
          {info && (
            <div className="channel__head-actions">
              {/* Overflow trigger leads the action group, mirroring the layout
                  used on channel cards: overflow menu, then the primary action. */}
              <button
                type="button"
                className="icon-btn channel__options"
                aria-label="Channel options"
                aria-haspopup="menu"
                title="Channel options"
                onClick={(event) => {
                  // `currentTarget` is only readable while the event is being
                  // dispatched, so capture it before deferring the state update.
                  const trigger = event.currentTarget
                  setOptionsAnchor((anchor) => (anchor ? null : trigger))
                }}
              >
                <Icon name="more" size={18} />
              </button>
              {isSaved && (
                <button
                  type="button"
                  className={`icon-btn${isFavorite ? ' icon-btn--active' : ''}`}
                  onClick={() => void toggleFavoriteChannel(savedChannel?.channelId || canonicalId)}
                  title={isFavorite ? 'Remove from favorites' : 'Mark as favorite'}
                  aria-label={isFavorite ? 'Remove from favorites' : 'Mark as favorite'}
                >
                  <Icon name={isFavorite ? 'starFilled' : 'star'} size={18} />
                </button>
              )}
              <button
                type="button"
                className={`btn ${isSaved ? 'btn--filled' : 'btn--tonal'}`}
                onClick={() => setBookmarkModalOpen(true)}
                title={isSaved ? 'Edit channel bookmark' : 'Bookmark this channel'}
              >
                <Icon name={isSaved ? 'bookmarkFilled' : 'bookmark'} size={18} />
                <span>{isSaved ? 'Saved' : 'Bookmark channel'}</span>
              </button>
              <Menu
                anchor={optionsAnchor}
                open={optionsAnchor != null}
                onClose={() => setOptionsAnchor(null)}
                align="end"
              >
                <MenuItem
                  icon="link"
                  label="Copy link"
                  onSelect={() => {
                    setOptionsAnchor(null)
                    copyLink(
                      channelUrl(
                        info?.handle ? `@${info.handle.replace(/^@/, '')}` : canonicalId
                      )
                    )
                  }}
                />
              </Menu>
            </div>
          )}
        </div>
      </header>

      {/* ---- Tabs ---- */}
      <div className="channel__tabs" role="tablist">
        {tabs.map((name) => (
          <button
            key={name}
            role="tab"
            aria-selected={tab === name}
            className={`tab${tab === name ? ' tab--active' : ''}`}
            onClick={() => selectTab(name)}
          >
            {name === 'live' ? 'Live' : name.charAt(0).toUpperCase() + name.slice(1)}
          </button>
        ))}

        <div className="channel__tabs-spacer" />

        {tab === 'videos' && (
          <button
            className="chip channel__sort"
            onClick={(event) => {
              const element = event.currentTarget
              setSortMenu((prev) => {
                setSortAnchor(prev ? null : element)
                return !prev
              })
            }}
            aria-haspopup="menu"
            aria-expanded={sortMenu}
          >
            <Icon name="sort" size={16} />
            {SORTS.find((s) => s.id === sort)?.label}
          </button>
        )}

        {tab !== 'about' && (
          <ViewModeToggle value={viewMode} onChange={setViewMode} />
        )}
      </div>

      {/* ---- Videos tab ---- */}
      {tab === 'videos' && (
        <section key={`channel-videos-${sort}`} className="channel__section animate-fade-up">
          {videos.loading && videos.items.length === 0 && <Loader />}
          {!videos.loading && videos.items.length === 0 && (
            <div className="empty">
              <div className="empty__icon">
                <Icon name="play_arrow" size={30} />
              </div>
              <div className="empty__title">No videos</div>
            </div>
          )}
          {videos.items.length > 0 && (
            viewMode === 'grid' ? (
              <MasonryGrid key={`video-grid-${sort}`} className="animate-fade-up">
                {videos.items.map((video, index) => {
                  const enrichedVideo = enrichVideoWithHistory(video, historyMap)
                  return (
                    <VideoCard
                      key={`${video.videoId}-${index}`}
                      video={enrichedVideo}
                    />
                  )
                })}
              </MasonryGrid>
            ) : (
              <ul key={`video-list-${sort}`} className="list animate-fade-up">
                {videos.items.map((video, index) => {
                  const enrichedVideo = enrichVideoWithHistory(video, historyMap)
                  return (
                    <ListRow
                      key={`${video.videoId}-${index}`}
                      to={`#/watch/${video.videoId}`}
                      videoId={video.videoId}
                      thumbnail={enrichedVideo.thumbnail}
                      title={enrichedVideo.title}
                      duration={enrichedVideo.duration}
                      isPremiere={enrichedVideo.isPremiere}
                      isLive={enrichedVideo.isLive}
                      actions={<VideoOptions video={enrichedVideo} label="Video options" />}
                    >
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
            )
          )}
          <div ref={sentinelRef} />
          {videos.loading && videos.items.length > 0 && <Loader />}
        </section>
      )}

      {/* ---- Live tab ---- */}
      {tab === 'live' && (
        <section key="channel-live" className="channel__section animate-fade-up">
          {liveStreams.loading && liveStreams.items.length === 0 && <Loader />}
          {!liveStreams.loading && liveStreams.items.length === 0 && (
            <div className="empty">
              <div className="empty__icon">
                <Icon name="play_arrow" size={30} />
              </div>
              <div className="empty__title">No past live streams</div>
            </div>
          )}
          {liveStreams.items.length > 0 && (
            viewMode === 'grid' ? (
              <MasonryGrid className="animate-fade-up">
                {liveStreams.items.map((video, index) => {
                  const enrichedVideo = enrichVideoWithHistory(video, historyMap)
                  return (
                    <VideoCard
                      key={`${video.videoId}-${index}`}
                      video={enrichedVideo}
                    />
                  )
                })}
              </MasonryGrid>
            ) : (
              <ul className="list animate-fade-up">
                {liveStreams.items.map((video, index) => {
                  const enrichedVideo = enrichVideoWithHistory(video, historyMap)
                  return (
                    <ListRow
                      key={`${video.videoId}-${index}`}
                      to={`#/watch/${video.videoId}`}
                      videoId={video.videoId}
                      thumbnail={enrichedVideo.thumbnail}
                      title={enrichedVideo.title}
                      duration={enrichedVideo.duration}
                      isPremiere={enrichedVideo.isPremiere}
                      isLive={enrichedVideo.isLive}
                      actions={<VideoOptions video={enrichedVideo} label="Video options" />}
                    >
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
            )
          )}
          <div ref={sentinelRef} />
          {liveStreams.loading && liveStreams.items.length > 0 && <Loader />}
        </section>
      )}

      <Menu
        anchor={sortAnchor}
        open={sortMenu}
        onClose={() => {
          setSortMenu(false)
          setSortAnchor(null)
        }}
        align="end"
        title="Sort by"
        checkable
      >
        {SORTS.map((option) => (
          <MenuItem
            key={option.id}
            label={option.label}
            selected={sort === option.id}
            onSelect={() => {
              setSort(option.id)
              setSortMenu(false)
              setSortAnchor(null)
            }}
          />
        ))}
      </Menu>

      {/* ---- Releases tab ---- */}
      {tab === 'releases' && (
        <section key="channel-releases" className="channel__section animate-fade-up">
          {releases.loading && releases.items.length === 0 && <Loader />}
          {!releases.loading && releases.items.length === 0 && (
            <div className="empty">
              <div className="empty__icon">
                <Icon name="album" size={30} />
              </div>
              <div className="empty__title">No releases</div>
            </div>
          )}
          {releases.items.length > 0 && (
            viewMode === 'grid' ? (
              <MasonryGrid className="animate-fade-up">
                {releases.items.map((album, index) => (
                  <PlaylistCard key={`${album.id}-${index}`} playlist={album} />
                ))}
              </MasonryGrid>
            ) : (
              <ul className="list animate-fade-up">
                {releases.items.map((album, index) => (
                  <li key={`${album.id}-${index}`} style={{ listStyle: 'none' }}>
                    <PlaylistCard playlist={album} />
                  </li>
                ))}
              </ul>
            )
          )}
          <div ref={sentinelRef} />
          {releases.loading && releases.items.length > 0 && <Loader />}
        </section>
      )}

      {/* ---- Playlists tab ---- */}
      {tab === 'playlists' && (
        <section key="channel-playlists" className="channel__section animate-fade-up">
          {playlists.loading && playlists.items.length === 0 && <Loader />}
          {!playlists.loading && playlists.items.length === 0 && (
            <div className="empty">
              <div className="empty__icon">
                <Icon name="playlist" size={30} />
              </div>
              <div className="empty__title">No public playlists</div>
            </div>
          )}
          {playlists.items.length > 0 && (
            viewMode === 'grid' ? (
              <MasonryGrid className="animate-fade-up">
                {playlists.items.map((playlist, index) => (
                  <PlaylistCard key={`${playlist.id}-${index}`} playlist={playlist} />
                ))}
              </MasonryGrid>
            ) : (
              <ul className="list animate-fade-up">
                {playlists.items.map((playlist, index) => (
                  <li key={`${playlist.id}-${index}`} style={{ listStyle: 'none' }}>
                    <PlaylistCard playlist={playlist} />
                  </li>
                ))}
              </ul>
            )
          )}
        </section>
      )}

      {/* ---- About tab ---- */}
      {tab === 'about' && (
        <section key="channel-about" className="channel__section channel__section--about animate-fade-up">
          {!about ? (
            aboutError ? (
              <EmptyState
                icon="close"
                title="Could not load channel details"
                message={aboutError}
              />
            ) : (
              <Loader label="Loading channel details…" />
            )
          ) : (
            <div className="about animate-fade-up">
              {about.description && <p className="about__description">{about.description}</p>}
              <div className="about__stats">
                {about.subscriberCount && (
                  <div className="about__stat">
                    <Icon name="person" size={18} />
                    {about.subscriberCount}
                  </div>
                )}
                {about.viewCount && (
                  <div className="about__stat">
                    <Icon name="play_arrow" size={18} />
                    {about.viewCount}
                  </div>
                )}
                {about.videoCount && (
                  <div className="about__stat">
                    <Icon name="playlist" size={18} />
                    {about.videoCount}
                  </div>
                )}
                {about.joinedDate && (
                  <div className="about__stat">
                    <Icon name="calendar" size={18} />
                    {about.joinedDate}
                  </div>
                )}
                {about.country && (
                  <div className="about__stat">
                    <Icon name="globe" size={18} />
                    {about.country}
                  </div>
                )}
              </div>
              {about.links.length > 0 && (
                <div className="about__links">
                  {about.links.map((link, index) => (
                    <button
                      key={`${link.title}-${link.url}-${index}`}
                      type="button"
                      className="chip"
                      onClick={() => {
                        if (typeof link.url === 'string' && link.url) openExternal(link.url)
                      }}
                      title={typeof link.url === 'string' ? link.url : ''}
                    >
                      <Icon name="link" size={14} />
                      {link.title}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {bookmarkPresence.mounted && info && (
        <BookmarkChannelDialog
          channelId={savedChannel?.channelId || canonicalId}
          title={info.name}
          handle={info.handle}
          avatar={info.avatar}
          open={bookmarkModalOpen}
          onClose={() => setBookmarkModalOpen(false)}
        />
      )}
    </div>
  )
}
