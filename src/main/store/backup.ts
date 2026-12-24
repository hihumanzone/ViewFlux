import type {
  AppData,
  DataImportPreview,
  DataImportResult,
  ImportMode
} from '../../shared/types'
import { adoptData, mergeAppData } from './collections'
import { SCHEMA_VERSION } from './defaults'

const MAX_BACKUP_BYTES = 20 * 1024 * 1024
const RECOGNIZED_DATA_KEYS = [
  'history',
  'playlists',
  'searchHistory',
  'settings',
  'savedChannels',
  'channelFolders'
] as const

export interface ParsedBackup {
  data: AppData
  schemaVersion: number | null
  stats: { playlists: number; savedChannels: number; history: number; folders: number }
}

export function serializeBackup(data: AppData): string {
  const payload = {
    app: 'ViewFlux',
    schemaVersion: SCHEMA_VERSION,
    exportedAt: Date.now(),
    data
  }
  return JSON.stringify(payload, null, 2)
}

export function parseAndValidateBackup(jsonContent: string): {
  ok: true
  parsed: ParsedBackup
} | {
  ok: false
  error: string
} {
  if (typeof jsonContent !== 'string' || !jsonContent.trim()) {
    return { ok: false, error: 'Backup file is empty.' }
  }
  if (Buffer.byteLength(jsonContent, 'utf8') > MAX_BACKUP_BYTES) {
    return { ok: false, error: 'Backup file exceeds the 20 MB limit.' }
  }

  let raw: unknown
  try {
    raw = JSON.parse(jsonContent)
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to parse JSON backup file'
    }
  }

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Invalid backup file: expected a JSON object.' }
  }

  const envelope = raw as Record<string, unknown>
  if (envelope.app !== undefined && envelope.app !== 'ViewFlux') {
    return { ok: false, error: 'This file is not a ViewFlux backup.' }
  }

  let schemaVersion: number | null = null
  if (envelope.schemaVersion !== undefined) {
    if (typeof envelope.schemaVersion !== 'number' || !Number.isInteger(envelope.schemaVersion)) {
      return { ok: false, error: 'Invalid backup schemaVersion.' }
    }
    if (envelope.schemaVersion > SCHEMA_VERSION) {
      return {
        ok: false,
        error: `Backup uses newer schema v${envelope.schemaVersion} (app supports up to v${SCHEMA_VERSION}).`
      }
    }
    schemaVersion = envelope.schemaVersion
  }

  const inner =
    envelope.data !== undefined
      ? envelope.data
      : envelope
  if (!inner || typeof inner !== 'object' || Array.isArray(inner)) {
    return { ok: false, error: 'Invalid backup file: data payload must be a JSON object.' }
  }

  const innerObj = inner as Record<string, unknown>
  const hasAnyKey = RECOGNIZED_DATA_KEYS.some((k) => k in innerObj)
  if (!hasAnyKey) {
    return {
      ok: false,
      error: 'Invalid backup file: no playlists, channels, history, or settings found.'
    }
  }

  const data = adoptData(innerObj as Partial<AppData>)
  return {
    ok: true,
    parsed: {
      data,
      schemaVersion,
      stats: {
        playlists: data.playlists.length,
        savedChannels: data.savedChannels.length,
        history: data.history.length,
        folders: data.channelFolders.length
      }
    }
  }
}

export function previewBackup(jsonContent: string): DataImportPreview {
  const result = parseAndValidateBackup(jsonContent)
  if (!result.ok) {
    return { valid: false, error: result.error }
  }
  return {
    valid: true,
    schemaVersion: result.parsed.schemaVersion,
    stats: result.parsed.stats
  }
}

export function applyBackupImport(
  existing: AppData,
  jsonContent: string,
  mode: ImportMode
): { result: DataImportResult; nextData?: AppData } {
  const validated = parseAndValidateBackup(jsonContent)
  if (!validated.ok) {
    return { result: { success: false, error: validated.error } }
  }

  const nextData =
    mode === 'merge' ? mergeAppData(existing, validated.parsed.data) : validated.parsed.data

  return {
    nextData,
    result: {
      success: true,
      stats: {
        playlists: nextData.playlists.length,
        savedChannels: nextData.savedChannels.length,
        history: nextData.history.length
      }
    }
  }
}
