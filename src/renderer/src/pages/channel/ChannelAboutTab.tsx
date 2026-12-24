import { Icon } from '../../components/Icons'
import { EmptyState, Loader } from '../../components/EmptyState'
import { useOpenExternal } from '../../lib/copyLink'
import type { AboutInfo } from '../../../../shared/types'

export function ChannelAboutTab({
  about,
  aboutError
}: {
  about: AboutInfo | undefined
  aboutError: string | null
}): React.JSX.Element {
  const openExternal = useOpenExternal()

  if (!about) {
    return aboutError ? (
      <EmptyState
        icon="close"
        title="Could not load channel details"
        message={aboutError}
      />
    ) : (
      <Loader label="Loading channel details…" />
    )
  }

  return (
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
  )
}
