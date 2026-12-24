import { useEffect, useState } from 'react'
import { PlayerDebugConsole } from './PlayerDebugConsole'
import { usePlayerDebugLogs } from './usePlayerDebugLogs'
import type { StreamStatsSnapshot } from './types'

export interface DebugConsoleBridgeProps {
  getStats: () => StreamStatsSnapshot
  closing?: boolean
  onAnimationEnd?: (event: React.AnimationEvent<HTMLDivElement>) => void
  onClose: () => void
}

/**
 * Owns the IPC log subscription and 1s stats polling strictly while the
 * Debug Console is mounted, keeping closed playback free of log overhead.
 */
export function DebugConsoleBridge({
  getStats,
  closing,
  onAnimationEnd,
  onClose
}: DebugConsoleBridgeProps): React.JSX.Element {
  const { logs, clearLogs } = usePlayerDebugLogs(true)
  const [stats, setStats] = useState<StreamStatsSnapshot>(() => getStats())

  useEffect(() => {
    setStats(getStats())
    const id = window.setInterval(() => {
      if (document.hidden) return
      setStats(getStats())
    }, 1000)
    return () => window.clearInterval(id)
  }, [getStats])

  return (
    <PlayerDebugConsole
      logs={logs}
      stats={stats}
      closing={closing}
      onAnimationEnd={onAnimationEnd}
      onClear={clearLogs}
      onClose={onClose}
    />
  )
}
