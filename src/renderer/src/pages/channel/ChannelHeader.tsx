import { useEffect, useState } from 'react'
import { Icon, MusicBadge } from '../../components/Icons'
import { Menu, MenuItem } from '../../components/Menu'
import { useCopyLink, channelUrl } from '../../lib/copyLink'
import { useBrokenImage } from '../../lib/useBrokenImage'
import type { ChannelInfo } from '../../../../shared/types'

export interface ChannelHeaderProps {
  info: ChannelInfo | null
  canonicalId: string
  isSaved: boolean
  isFavorite: boolean
  onToggleFavorite: () => void
  onOpenBookmark: () => void
}

export function ChannelHeader({
  info,
  canonicalId,
  isSaved,
  isFavorite,
  onToggleFavorite,
  onOpenBookmark
}: ChannelHeaderProps): React.JSX.Element {
  const [optionsAnchor, setOptionsAnchor] = useState<HTMLElement | null>(null)
  const copyLink = useCopyLink()
  const [avatarFailed, setAvatarFailed] = useState(false)
  const [avatarAttempt, setAvatarAttempt] = useState(0)
  const { broken: bannerFailed, onError: onBannerError } = useBrokenImage(info?.banner)

  useEffect(() => {
    setAvatarFailed(false)
    setAvatarAttempt(0)
  }, [info?.avatar])

  return (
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
            <button
              type="button"
              className="icon-btn channel__options"
              aria-label="Channel options"
              aria-haspopup="menu"
              title="Channel options"
              onClick={(event) => {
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
                onClick={onToggleFavorite}
                title={isFavorite ? 'Remove from favorites' : 'Mark as favorite'}
                aria-label={isFavorite ? 'Remove from favorites' : 'Mark as favorite'}
              >
                <Icon name={isFavorite ? 'starFilled' : 'star'} size={18} />
              </button>
            )}
            <button
              type="button"
              className={`btn ${isSaved ? 'btn--filled' : 'btn--tonal'}`}
              onClick={onOpenBookmark}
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
  )
}
