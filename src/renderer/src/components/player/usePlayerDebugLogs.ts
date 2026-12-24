import { useCallback, useEffect, useState } from 'react'
import type { PlaybackLogEntry } from '../../../../shared/types'

const MAX_LOGS = 500
const logBuffer: PlaybackLogEntry[] = []
const listeners = new Set<(logs: PlaybackLogEntry[]) => void>()

let clientCounter = 0
let activeSubscribers = 0
let ipcUnsub: (() => void) | null = null

function notifyListeners(): void {
  const snapshot = [...logBuffer]
  for (const listener of listeners) {
    try {
      listener(snapshot)
    } catch {
      /* ignore */
    }
  }
}

function pushEntry(entry: PlaybackLogEntry): void {
  if (logBuffer.some((existing) => existing.id === entry.id)) return
  logBuffer.push(entry)
  if (logBuffer.length > MAX_LOGS) {
    logBuffer.splice(0, logBuffer.length - MAX_LOGS)
  }
}

function retainIpcSubscription(): void {
  activeSubscribers++
  if (activeSubscribers !== 1) return

  // Hydrate recent redacted main-process events from the ring buffer on open.
  void window.api
    .setDebugConsoleActive?.(true)
    .then((snapshot) => {
      if (activeSubscribers === 0 || !Array.isArray(snapshot) || snapshot.length === 0) return
      for (const item of snapshot) pushEntry(item)
      logBuffer.sort((a, b) => a.timestamp - b.timestamp)
      if (logBuffer.length > MAX_LOGS) logBuffer.splice(0, logBuffer.length - MAX_LOGS)
      notifyListeners()
    })
    .catch(() => undefined)

  ipcUnsub =
    window.api.onPlayerDebugLog?.((entry) => {
      pushEntry(entry)
      notifyListeners()
    }) ?? null
}

function releaseIpcSubscription(): void {
  activeSubscribers = Math.max(0, activeSubscribers - 1)
  if (activeSubscribers !== 0) return
  ipcUnsub?.()
  ipcUnsub = null
  void window.api.setDebugConsoleActive?.(false)?.catch(() => undefined)
}

export function appendPlayerDebugLog(
  entry: Omit<PlaybackLogEntry, 'id' | 'timestamp' | 'isoTime'>
): void {
  const now = new Date()
  const isoTime =
    now.toTimeString().split(' ')[0] + '.' + String(now.getMilliseconds()).padStart(3, '0')
  clientCounter++

  pushEntry({
    id: `rndr-${Date.now()}-${clientCounter}`,
    timestamp: now.getTime(),
    isoTime,
    ...entry
  })
  // Only push React updates when at least one Debug Console is actually open.
  if (listeners.size > 0) notifyListeners()
}

export function clearPlayerDebugLogs(): void {
  logBuffer.length = 0
  notifyListeners()
}

export function formatLogsForClipboard(logs: PlaybackLogEntry[]): string {
  if (logs.length === 0) return 'No playback debug logs recorded.'
  const header = [
    '# ViewFlux Playback Debug Log Trace',
    `Generated at: ${new Date().toISOString()}`,
    `Total Events: ${logs.length}`,
    '------------------------------------------------------------',
    ''
  ].join('\n')

  const lines = logs.map((log) => {
    const parts = [
      `[${log.isoTime}] [${log.level.toUpperCase()}] [${log.subsystem}] [${log.action}] ${log.message}`
    ]
    if (log.trigger) parts.push(`  Trigger:    ${log.trigger}`)
    if (log.nextStep) parts.push(`  Next Step:  ${log.nextStep}`)
    if (log.rawError) parts.push(`  Raw Error:  ${log.rawError}`)
    if (log.data && Object.keys(log.data).length > 0) {
      try {
        parts.push(`  Payload:    ${JSON.stringify(log.data)}`)
      } catch {
        /* ignore */
      }
    }
    return parts.join('\n')
  })

  return header + lines.join('\n\n')
}

export function usePlayerDebugLogs(active = true) {
  const [logs, setLogs] = useState<PlaybackLogEntry[]>(() => (active ? [...logBuffer] : []))

  useEffect(() => {
    if (!active) return
    setLogs([...logBuffer])
    const listener = (updated: PlaybackLogEntry[]): void => setLogs(updated)
    listeners.add(listener)
    retainIpcSubscription()
    return () => {
      listeners.delete(listener)
      releaseIpcSubscription()
    }
  }, [active])

  const log = useCallback(
    (
      level: PlaybackLogEntry['level'],
      subsystem: PlaybackLogEntry['subsystem'],
      action: string,
      message: string,
      extras?: {
        trigger?: string
        nextStep?: string
        rawError?: string
        data?: Record<string, unknown>
      }
    ) => {
      appendPlayerDebugLog({
        level,
        subsystem,
        action,
        message,
        trigger: extras?.trigger,
        nextStep: extras?.nextStep,
        rawError: extras?.rawError,
        data: extras?.data
      })
    },
    []
  )

  const clear = useCallback(() => {
    clearPlayerDebugLogs()
  }, [])

  return {
    logs,
    log,
    clear,
    clearLogs: clear,
    copyToClipboard: useCallback(() => formatLogsForClipboard(logs), [logs])
  }
}
