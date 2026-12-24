import React, { useEffect, useMemo, useRef, useState } from 'react'
import type { LogSubsystem, PlaybackLogEntry } from '../../../../shared/types'
import { Icon } from '../Icons'
import { Collapsible } from '../Collapsible'
import { formatLogsForClipboard } from './usePlayerDebugLogs'
import type { StreamStatsSnapshot } from './types'

export interface PlayerDebugConsoleProps {
  logs: PlaybackLogEntry[]
  stats?: StreamStatsSnapshot | null
  closing?: boolean
  onAnimationEnd?: (event: React.AnimationEvent<HTMLDivElement>) => void
  onClear: () => void
  onClose: () => void
}

type FilterCategory = 'ALL' | 'ERRORS' | 'NETWORK' | 'RECOVERY' | 'SHAKA'

export function PlayerDebugConsole({
  logs,
  stats,
  closing = false,
  onAnimationEnd,
  onClear,
  onClose
}: PlayerDebugConsoleProps): React.JSX.Element {
  const [filter, setFilter] = useState<FilterCategory>('ALL')
  const [autoScroll, setAutoScroll] = useState(true)
  const [expandedLogIds, setExpandedLogIds] = useState<Set<string>>(new Set())
  const [copied, setCopied] = useState(false)
  const logContainerRef = useRef<HTMLDivElement | null>(null)
  const copyTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
    }
  }, [])

  const filteredLogs = useMemo(() => {
    switch (filter) {
      case 'ERRORS':
        return logs.filter(
          (l) => l.level.toLowerCase() === 'error' || l.level.toLowerCase() === 'warn' || l.rawError
        )
      case 'NETWORK':
        return logs.filter(
          (l) => l.subsystem === 'PROXY' || l.subsystem === 'MANIFEST' || l.subsystem === 'POTOKEN'
        )
      case 'RECOVERY':
        return logs.filter((l) => l.subsystem === 'RECOVERY' || l.subsystem === 'WATCHDOG')
      case 'SHAKA':
        return logs.filter((l) => l.subsystem === 'SHAKA' || l.subsystem === 'MEDIA')
      default:
        return logs
    }
  }, [logs, filter])

  // Auto-scroll to bottom when new logs arrive if auto-scroll is enabled
  useEffect(() => {
    if (!autoScroll || !logContainerRef.current) return
    logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight
  }, [filteredLogs, autoScroll])

  const toggleExpand = (id: string): void => {
    setExpandedLogIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const handleCopy = async (): Promise<void> => {
    const text = formatLogsForClipboard(filteredLogs)
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null
        setCopied(false)
      }, 2000)
    } catch (err) {
      console.error('Failed to copy logs to clipboard:', err)
    }
  }

  const safeStringify = (value: unknown): string => {
    try {
      return JSON.stringify(value, null, 2)
    } catch {
      return String(value)
    }
  }

  const formatTimestamp = (timestamp: number, isoTime: string): string => {
    if (!Number.isFinite(timestamp)) return (isoTime || '').slice(11, 23) || '--:--:--.---'
    const d = new Date(timestamp)
    if (Number.isNaN(d.getTime())) return (isoTime || '').slice(11, 23) || '--:--:--.---'
    const h = String(d.getHours()).padStart(2, '0')
    const m = String(d.getMinutes()).padStart(2, '0')
    const s = String(d.getSeconds()).padStart(2, '0')
    const ms = String(d.getMilliseconds()).padStart(3, '0')
    return `${h}:${m}:${s}.${ms}`
  }

  const getSubsystemClass = (subsystem: LogSubsystem): string => {
    switch (subsystem) {
      case 'SHAKA':
        return 'player__debug-subsystem--shaka'
      case 'PROXY':
        return 'player__debug-subsystem--proxy'
      case 'MANIFEST':
        return 'player__debug-subsystem--manifest'
      case 'WATCHDOG':
        return 'player__debug-subsystem--watchdog'
      case 'MEDIA':
        return 'player__debug-subsystem--media'
      case 'RECOVERY':
        return 'player__debug-subsystem--recovery'
      case 'POTOKEN':
        return 'player__debug-subsystem--potoken'
      default:
        return ''
    }
  }

  const getLevelBadgeClass = (level: string): string => {
    const l = level.toLowerCase()
    if (l === 'error') return 'player__debug-badge--error'
    if (l === 'warn') return 'player__debug-badge--warn'
    if (l === 'debug') return 'player__debug-badge--debug'
    return 'player__debug-badge--info'
  }

  return (
    <div
      className="player__debug-console"
      data-state={closing ? 'closing' : 'open'}
      role="region"
      aria-label="Player Technical Debug Console"
      onAnimationEnd={onAnimationEnd}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Header */}
      <div className="player__debug-header">
        <div className="player__debug-title-group">
          <span className="player__debug-live-dot" title="Live stream capture active" />
          <Icon name="terminal" size={16} className="player__debug-icon" />
          <span className="player__debug-title">PLAYBACK DEBUG CONSOLE</span>
          <span className="player__debug-counter">
            {filteredLogs.length} / {logs.length} events
          </span>
        </div>

        {/* Filter chips */}
        <div className="player__debug-filters">
          {(['ALL', 'ERRORS', 'NETWORK', 'RECOVERY', 'SHAKA'] as const).map((cat) => (
            <button
              key={cat}
              type="button"
              className={`player__debug-chip ${filter === cat ? 'player__debug-chip--active' : ''}`}
              aria-pressed={filter === cat}
              onClick={() => setFilter(cat)}
            >
              {cat}
            </button>
          ))}
        </div>

        {/* Actions */}
        <div className="player__debug-actions">
          <button
            type="button"
            className={`player__debug-btn ${autoScroll ? 'player__debug-btn--active' : ''}`}
            aria-pressed={autoScroll}
            onClick={() => setAutoScroll((v) => !v)}
            title={autoScroll ? 'Auto-scroll: ON' : 'Auto-scroll: PAUSED'}
          >
            {autoScroll ? 'Auto-scroll ON' : 'Auto-scroll OFF'}
          </button>
          <button
            type="button"
            className="player__debug-btn"
            onClick={handleCopy}
            title="Copy logs to clipboard"
          >
            <Icon name="copy" size={14} />
            {copied ? 'Copied!' : 'Copy'}
          </button>
          <button
            type="button"
            className="player__debug-btn"
            onClick={onClear}
            title="Clear in-memory debug logs"
          >
            <Icon name="delete" size={14} />
            Clear
          </button>
          <button
            type="button"
            className="player__debug-btn player__debug-btn--close"
            onClick={onClose}
            title="Close console (D)"
            aria-label="Close debug console"
          >
            <Icon name="close" size={16} />
          </button>
        </div>
      </div>

      {stats && (
        <div className="player__debug-stats" aria-label="Live stream health">
          <div className="player__debug-stat">
            <span className="player__debug-stat-label">Mode</span>
            <span className="player__debug-stat-val">{stats.mode}</span>
          </div>
          {stats.resolution && (
            <div className="player__debug-stat">
              <span className="player__debug-stat-label">Res</span>
              <span className="player__debug-stat-val">{stats.resolution}</span>
            </div>
          )}
          {(stats.videoCodec || stats.audioCodec) && (
            <div className="player__debug-stat">
              <span className="player__debug-stat-label">Codecs</span>
              <span className="player__debug-stat-val">
                {[stats.videoCodec, stats.audioCodec].filter(Boolean).join(' / ')}
              </span>
            </div>
          )}
          {stats.estimatedBandwidthKbps != null && (
            <div className="player__debug-stat">
              <span className="player__debug-stat-label">Bandwidth</span>
              <span className="player__debug-stat-val">
                {stats.estimatedBandwidthKbps >= 1000
                  ? `${(stats.estimatedBandwidthKbps / 1000).toFixed(1)} Mbps`
                  : `${stats.estimatedBandwidthKbps} kbps`}
              </span>
            </div>
          )}
          <div className="player__debug-stat">
            <span className="player__debug-stat-label">Buffer</span>
            <span className="player__debug-stat-val">{stats.bufferedAheadSec}s</span>
          </div>
          <div className="player__debug-stat">
            <span className="player__debug-stat-label">Dropped</span>
            <span className="player__debug-stat-val">
              {stats.droppedFrames} / {stats.decodedFrames}
            </span>
          </div>
        </div>
      )}

      {/* Log list */}
      <div className="player__debug-body" ref={logContainerRef}>
        {filteredLogs.length === 0 ? (
          <div className="player__debug-empty">
            <span className="player__debug-empty-text">No debug logs match the active filter.</span>
          </div>
        ) : (
          filteredLogs.map((entry) => {
            const isExpanded = expandedLogIds.has(entry.id)
            const hasDetails = Boolean(
              entry.trigger || entry.nextStep || entry.rawError || entry.data
            )
            const timeStr = formatTimestamp(entry.timestamp, entry.isoTime)

            return (
              <div
                key={entry.id}
                className={`player__debug-row ${hasDetails ? 'player__debug-row--clickable' : ''} ${
                  isExpanded ? 'player__debug-row--expanded' : ''
                }`}
                role={hasDetails ? 'button' : undefined}
                tabIndex={hasDetails ? 0 : undefined}
                aria-expanded={hasDetails ? isExpanded : undefined}
                onClick={() => hasDetails && toggleExpand(entry.id)}
                onKeyDown={(e) => {
                  if (!hasDetails) return
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    toggleExpand(entry.id)
                  }
                }}
              >
                <div className="player__debug-line">
                  <span className="player__debug-timestamp">{timeStr}</span>
                  <span className={`player__debug-badge ${getLevelBadgeClass(entry.level)}`}>
                    {entry.level.toUpperCase()}
                  </span>
                  <span
                    className={`player__debug-subsystem ${getSubsystemClass(entry.subsystem)}`}
                  >
                    [{entry.subsystem}]
                  </span>
                  <span className="player__debug-action">{entry.action}:</span>
                  <span className="player__debug-msg">{entry.message}</span>
                  {hasDetails && (
                    <span className="player__debug-expand-hint" title="Toggle technical details">
                      <Icon name={isExpanded ? 'up' : 'down'} size={12} />
                    </span>
                  )}
                </div>

                {/* Technical drill-down */}
                <Collapsible open={isExpanded} durationMs={220}>
                  <div
                    className="player__debug-details"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {entry.trigger && (
                      <div className="player__debug-field">
                        <span className="player__debug-label">TRIGGER:</span>
                        <span className="player__debug-val player__debug-val--trigger">
                          {entry.trigger}
                        </span>
                      </div>
                    )}
                    {entry.nextStep && (
                      <div className="player__debug-field">
                        <span className="player__debug-label">NEXT STEP:</span>
                        <span className="player__debug-val player__debug-val--next">
                          {entry.nextStep}
                        </span>
                      </div>
                    )}
                    {entry.rawError && (
                      <div className="player__debug-field player__debug-field--error">
                        <span className="player__debug-label">RAW ERROR:</span>
                        <pre className="player__debug-val player__debug-pre player__debug-val--error">
                          {entry.rawError}
                        </pre>
                      </div>
                    )}
                    {entry.data && isExpanded && (
                      <div className="player__debug-field">
                        <span className="player__debug-label">PAYLOAD DATA:</span>
                        <pre className="player__debug-val player__debug-pre">
                          {safeStringify(entry.data)}
                        </pre>
                      </div>
                    )}
                  </div>
                </Collapsible>
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}
