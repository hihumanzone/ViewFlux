import { useEffect, useState } from 'react'
import { Icon } from '../../Icons'
import { Menu } from '../../Menu'
import { SliderField } from '../../SliderField'
import { Switch } from '../../Switch'
import { PLAYBACK_SPEEDS as SPEEDS } from '../../../../../shared/media'
import { useCopyLink, videoUrl } from '../../../lib/copyLink'
import { formatTime } from '../../../lib/format'

export interface SettingsSheetProps {
  anchor: HTMLElement | null
  open: boolean
  onClose: () => void
  isLive: boolean
  rate: number
  onChangeRate: (rate: number) => void
  preservePitch: boolean
  onTogglePitch: () => void
  skipSilence: boolean
  onToggleSkipSilence: () => void
  loop: boolean
  onToggleLoop?: () => void
  sleepTimerMinutes?: number | null
  sleepTimerRemainingSec?: number | null
  onSetSleepTimer?: (minutes: number | null) => void
  showDebugConsole?: boolean
  onToggleDebugConsole?: () => void
  videoId?: string
  currentTime: number
}

export function SettingsSheet({
  anchor,
  open,
  onClose,
  isLive,
  rate,
  onChangeRate,
  preservePitch,
  onTogglePitch,
  skipSilence,
  onToggleSkipSilence,
  loop,
  onToggleLoop,
  sleepTimerMinutes,
  sleepTimerRemainingSec,
  onSetSleepTimer,
  showDebugConsole,
  onToggleDebugConsole,
  videoId,
  currentTime
}: SettingsSheetProps): React.JSX.Element {
  const copyLink = useCopyLink()
  const [draftSleepMin, setDraftSleepMin] = useState<number | null>(null)
  const safeRate = Number.isFinite(rate) && rate >= 0.25 ? rate : 1
  const sleepTimerSliderValue =
    draftSleepMin ??
    (sleepTimerRemainingSec != null && sleepTimerMinutes != null && sleepTimerMinutes > 0
      ? Math.max(1, Math.ceil(sleepTimerRemainingSec / 60))
      : sleepTimerMinutes != null && sleepTimerMinutes > 0
        ? sleepTimerMinutes
        : 30)
  const sleepPresets = isLive ? [15, 30, 45, 60] : [15, 30, 45, 60, -1]

  useEffect(() => {
    if (!open) setDraftSleepMin(null)
  }, [open])

  return (
    <Menu
      anchor={anchor}
      open={open}
      onClose={onClose}
      align="end"
      gap={14}
      prefer="above"
      className="sheet menu--playback-settings"
    >
      <div className="sheet__title">Playback settings</div>

      <div className="sheet__row sheet__row--stack">
        <div className="sheet__row-head">
          <span className="sheet__label">Speed</span>
          <span className="sheet__value">
            {safeRate === 1 ? 'Normal' : `${safeRate.toFixed(2)}×`}
          </span>
        </div>
        <div className="speed-chips">
          {SPEEDS.map((s) => (
            <button
              key={s}
              type="button"
              className={`speed-chips__chip${safeRate === s ? ' speed-chips__chip--active' : ''}`}
              onClick={() => onChangeRate(s)}
            >
              {s === 1 ? 'Normal' : `${s}×`}
            </button>
          ))}
        </div>
        <SliderField
          value={safeRate}
          min={0.25}
          max={5}
          step={0.05}
          precision={2}
          suffix="×"
          label="Playback speed"
          onChange={onChangeRate}
        />
      </div>

      <div className="sheet__row sheet__row--stack">
        <div className="sheet__row-head" style={{ alignItems: 'center' }}>
          <div>
            <span className="sheet__label">Sleep timer</span>
            <div
              className="sheet__value"
              style={{
                fontSize: '12px',
                fontWeight: 600,
                marginTop: '1px',
                color: sleepTimerMinutes == null ? 'var(--on-surface-variant)' : 'var(--primary)',
                opacity: sleepTimerMinutes == null ? 0.75 : 1
              }}
            >
              {sleepTimerMinutes == null
                ? 'Off'
                : sleepTimerMinutes === -1
                  ? `End of video${sleepTimerRemainingSec != null ? ` (${formatTime(sleepTimerRemainingSec)} remaining)` : ''}`
                  : sleepTimerRemainingSec != null
                    ? `${formatTime(sleepTimerRemainingSec)} remaining`
                    : `${sleepTimerMinutes}m`}
            </div>
          </div>
          <Switch
            on={sleepTimerMinutes != null}
            label="Sleep timer"
            onClick={() => onSetSleepTimer?.(sleepTimerMinutes != null ? null : 30)}
          />
        </div>
        <div style={{ marginTop: '4px', marginBottom: '4px' }}>
          <SliderField
            value={sleepTimerSliderValue}
            min={1}
            max={120}
            step={1}
            precision={0}
            suffix="m"
            label="Timer duration"
            onChange={(m) => setDraftSleepMin(m)}
            onCommit={(m) => {
              setDraftSleepMin(null)
              onSetSleepTimer?.(m)
            }}
          />
        </div>
        <div className="speed-chips sleep-chips">
          {sleepPresets.map((m) => (
            <button
              key={m}
              type="button"
              className={`speed-chips__chip${sleepTimerMinutes === m ? ' speed-chips__chip--active' : ''}`}
              onClick={() => onSetSleepTimer?.(m)}
            >
              {m === -1 ? 'End' : `${m}m`}
            </button>
          ))}
        </div>
      </div>

      <div className="sheet__row sheet__row--toggle">
        <div>
          <div className="sheet__label">Preserve pitch</div>
          <div className="sheet__hint">Keep audio pitch when changing speed.</div>
        </div>
        <Switch on={preservePitch} label="Preserve pitch" onClick={onTogglePitch} />
      </div>

      {!isLive && (
        <div className="sheet__row sheet__row--toggle">
          <div>
            <div className="sheet__label">Skip silence</div>
            <div className="sheet__hint">Fast-forward through silent passages.</div>
          </div>
          <Switch on={skipSilence} label="Skip silence" onClick={onToggleSkipSilence} />
        </div>
      )}

      {!isLive && onToggleLoop && (
        <div className="sheet__row sheet__row--toggle">
          <div>
            <div className="sheet__label">Loop video</div>
            <div className="sheet__hint">Replay automatically when finished.</div>
          </div>
          <Switch on={loop} label="Loop video" onClick={onToggleLoop} />
        </div>
      )}

      <div className="sheet__row sheet__row--toggle">
        <div>
          <div className="sheet__label">Debug log</div>
          <div className="sheet__hint">Show real-time technical playback log console (D).</div>
        </div>
        <Switch
          on={showDebugConsole ?? false}
          label="Debug log"
          onClick={() => {
            onToggleDebugConsole?.()
            onClose()
          }}
        />
      </div>

      {videoId && (
        <div className="sheet__row sheet__row--toggle">
          <div>
            <div className="sheet__label">
              {!isLive && currentTime >= 1 ? `Copy link at ${formatTime(currentTime)}` : 'Copy video link'}
            </div>
            <div className="sheet__hint">Copy shareable URL to your clipboard.</div>
          </div>
          <button
            type="button"
            className="btn btn--tonal btn--sm"
            onClick={() => {
              const timestamped = !isLive && currentTime >= 1 ? Math.floor(currentTime) : null
              copyLink(
                videoUrl(videoId, timestamped),
                timestamped != null
                  ? `Copied link at ${formatTime(timestamped)}`
                  : 'Link copied to clipboard'
              )
              onClose()
            }}
          >
            <Icon name="link" size={16} />
            Copy
          </button>
        </div>
      )}
    </Menu>
  )
}
