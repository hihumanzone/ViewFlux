import { Icon } from '../Icons'
import { goBack } from '../../lib/router'

export interface PlayerErrorOverlayProps {
  isMini?: boolean
  state: 'open' | 'closing'
  errorTitle: string
  errorMsg: string
  errorCode?: number | null
  fullscreen: boolean
  onRetry: () => void
  onDismiss: () => void
  onToggleFullscreen: () => void
  onOpenDebugConsole: () => void
  onNextVideo?: () => void
  onAnimationEnd?: (event: React.AnimationEvent<HTMLDivElement>) => void
}

export function PlayerErrorOverlay({
  isMini = false,
  state,
  errorTitle,
  errorMsg,
  errorCode,
  fullscreen,
  onRetry,
  onDismiss,
  onToggleFullscreen,
  onOpenDebugConsole,
  onNextVideo,
  onAnimationEnd
}: PlayerErrorOverlayProps): React.JSX.Element {
  return (
    <div
      className="player__error"
      data-state={state}
      onAnimationEnd={onAnimationEnd}
      role="alert"
    >
      <button
        type="button"
        className="player__error-close"
        onClick={onDismiss}
        aria-label="Dismiss error"
        title="Dismiss error"
      >
        <Icon name="close" size={18} />
      </button>
      <span className="player__error-icon">
        <Icon name="info" size={isMini ? 22 : 28} />
      </span>
      <div>
        <p className="player__error-title">{errorTitle || 'Playback interrupted'}</p>
        {!isMini && <p>{errorMsg || 'Unable to play this video.'}</p>}
        {!isMini && errorCode != null && (
          <span className="player__error-code">Error code: {errorCode}</span>
        )}
      </div>
      <div className="player__error-actions">
        <button
          type="button"
          className="btn btn--filled btn--sm"
          onClick={onRetry}
          autoFocus={!isMini}
        >
          <Icon name="refresh" size={16} />
          Retry
        </button>
        {isMini && onNextVideo && (
          <button type="button" className="btn btn--tonal btn--sm" onClick={onNextVideo}>
            <Icon name="skipNext" size={16} />
            Next
          </button>
        )}
        {!isMini && fullscreen && (
          <button type="button" className="btn btn--tonal btn--sm" onClick={onToggleFullscreen}>
            <Icon name="fullscreenExit" size={16} />
            Exit fullscreen
          </button>
        )}
        {!isMini && (
          <>
            <button
              type="button"
              className="btn btn--tonal btn--sm"
              onClick={onOpenDebugConsole}
              title="Open technical playback debug console (D)"
            >
              <Icon name="terminal" size={16} />
              Debug log
            </button>
            <button type="button" className="btn btn--tonal btn--sm" onClick={onDismiss}>
              <Icon name="close" size={16} />
              Dismiss
            </button>
            <button type="button" className="btn btn--text btn--sm" onClick={goBack}>
              <Icon name="back" size={16} />
              Go back
            </button>
          </>
        )}
      </div>
    </div>
  )
}
