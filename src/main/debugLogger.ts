import type { BrowserWindow } from 'electron'
import type { PlaybackLogEntry } from '../shared/types'

const MAX_RING_BUFFER = 400
const MIN_FORWARD_INTERVAL_MS = 25
const SECRET_PARAM_RE = /([?&](?:pot|sig|lsig|signature|s|sparams|cookie|authorization|token)=)[^&\s"']+/gi

let targetWindow: BrowserWindow | null = null
let consoleActive = false
let entryCounter = 0
let lastForwardAt = 0
const ringBuffer: PlaybackLogEntry[] = []

function redactString(raw: string): string {
  return raw.replace(SECRET_PARAM_RE, '$1[redacted]')
}

function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 3) return value
  if (typeof value === 'string') return redactString(value)
  if (Array.isArray(value)) return value.map((v) => redactValue(v, depth + 1))
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const lower = k.toLowerCase()
      if (lower === 'cookie' || lower === 'authorization' || lower === 'token' || lower === 'pot') {
        out[k] = '[redacted]'
      } else {
        out[k] = redactValue(v, depth + 1)
      }
    }
    return out
  }
  return value
}

export function setDebugLoggerWindow(window: BrowserWindow | null): void {
  targetWindow = window
}

export function setDebugConsoleActive(active: boolean): PlaybackLogEntry[] {
  consoleActive = active
  return active ? [...ringBuffer] : []
}

export function getDebugLogSnapshot(): PlaybackLogEntry[] {
  return [...ringBuffer]
}

export function emitPlayerDebugLog(
  entry: Omit<PlaybackLogEntry, 'id' | 'timestamp' | 'isoTime'>
): void {
  const now = new Date()
  const isoTime =
    now.toTimeString().split(' ')[0] + '.' + String(now.getMilliseconds()).padStart(3, '0')
  entryCounter++

  const fullEntry: PlaybackLogEntry = {
    id: `main-${Date.now()}-${entryCounter}`,
    timestamp: now.getTime(),
    isoTime,
    ...entry,
    message: redactString(entry.message),
    rawError: entry.rawError ? redactString(entry.rawError) : undefined,
    data: entry.data ? (redactValue(entry.data) as Record<string, unknown>) : undefined
  }

  ringBuffer.push(fullEntry)
  if (ringBuffer.length > MAX_RING_BUFFER) {
    ringBuffer.splice(0, ringBuffer.length - MAX_RING_BUFFER)
  }

  if (process.env.NODE_ENV !== 'production') {
    const prefix = `[${fullEntry.isoTime}] [${fullEntry.subsystem}] ${fullEntry.action}:`
    if (fullEntry.level === 'error') {
      console.error(prefix, fullEntry.message, fullEntry.rawError ?? fullEntry.data ?? '')
    } else if (fullEntry.level === 'warn') {
      console.warn(prefix, fullEntry.message, fullEntry.data ?? '')
    }
  }

  // Forward over IPC only while a Debug Console subscriber is active, rate-limited.
  if (!consoleActive || !targetWindow || targetWindow.isDestroyed()) return
  const ts = now.getTime()
  if (fullEntry.level !== 'error' && fullEntry.level !== 'warn' && ts - lastForwardAt < MIN_FORWARD_INTERVAL_MS) {
    return
  }
  lastForwardAt = ts
  try {
    targetWindow.webContents.send('player:debug-log', fullEntry)
  } catch {
    /* window might be closing */
  }
}
