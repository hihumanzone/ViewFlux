import { app, BrowserWindow, ipcMain } from 'electron'
import { autoUpdater } from 'electron-updater'
import type { UpdaterStatus } from '../shared/types'

export interface AutoUpdaterOptions {
  onBeforeInstall?: () => Promise<void>
}

let status: UpdaterStatus = {
  state: 'idle',
  currentVersion: app.getVersion()
}

function broadcastStatus(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('updater:status', status)
    }
  }
}

function setStatus(patch: Partial<UpdaterStatus>): UpdaterStatus {
  status = {
    ...status,
    ...patch,
    currentVersion: app.getVersion()
  }
  broadcastStatus()
  return status
}

let inFlightGitHubCheck: Promise<UpdaterStatus> | null = null

/** Check GitHub releases API as a fallback, with unthrottled web redirect fallback on 403. */
function checkGitHubApi(): Promise<UpdaterStatus> {
  if (inFlightGitHubCheck) return inFlightGitHubCheck
  inFlightGitHubCheck = runCheckGitHubApi().finally(() => {
    inFlightGitHubCheck = null
  })
  return inFlightGitHubCheck
}

async function runCheckGitHubApi(): Promise<UpdaterStatus> {
  let tag = ''
  let releaseNotes: string | undefined
  let releaseDate: string | undefined
  let lastNetworkError: string | null = null

  try {
    const res = await fetch('https://api.github.com/repos/hihumanzone/ViewFlux/releases/latest', {
      headers: {
        'User-Agent': `ViewFlux/${app.getVersion()} (electron)`
      },
      signal: AbortSignal.timeout(8000)
    })
    if (res.ok) {
      const data = (await res.json()) as { tag_name?: string; body?: string; published_at?: string }
      tag = (data.tag_name ?? '').replace(/^v/, '')
      releaseNotes = data.body
      releaseDate = data.published_at
    } else if (res.status === 404) {
      return setStatus({ state: 'not-available', error: undefined })
    } else {
      lastNetworkError = `GitHub API returned HTTP ${res.status}`
    }
  } catch (err) {
    lastNetworkError = err instanceof Error ? err.message : String(err)
  }

  // If GitHub API rate-limited (status 403) or failed, query the public web redirect.
  if (!tag) {
    try {
      const redirectRes = await fetch('https://github.com/hihumanzone/ViewFlux/releases/latest', {
        method: 'HEAD',
        redirect: 'manual',
        signal: AbortSignal.timeout(8000)
      })
      const location = redirectRes.headers.get('location') || ''
      const match = location.match(/releases\/tag\/v?([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)/)
      if (match) {
        tag = match[1]
        lastNetworkError = null
      }
    } catch (err) {
      if (!lastNetworkError) {
        lastNetworkError = err instanceof Error ? err.message : String(err)
      }
    }
  }

  if (tag) {
    const current = app.getVersion()
    if (isNewerVersion(tag, current)) {
      return setStatus({
        state: 'available',
        availableVersion: tag,
        releaseNotes,
        releaseDate,
        error: undefined
      })
    }
    return setStatus({ state: 'not-available', error: undefined })
  }

  return setStatus({
    state: 'error',
    error: lastNetworkError ?? 'Could not reach release server'
  })
}

interface ParsedSemver {
  core: [number, number, number]
  prerelease: string[]
}

function parseSemver(raw: string): ParsedSemver {
  const cleaned = raw.trim().replace(/^v/i, '').split('+')[0] ?? ''
  const dashIdx = cleaned.indexOf('-')
  const coreStr = dashIdx >= 0 ? cleaned.slice(0, dashIdx) : cleaned
  const preStr = dashIdx >= 0 ? cleaned.slice(dashIdx + 1) : ''
  const coreParts = coreStr.split('.').map((p) => Number.parseInt(p, 10) || 0)
  return {
    core: [coreParts[0] ?? 0, coreParts[1] ?? 0, coreParts[2] ?? 0],
    prerelease: preStr ? preStr.split('.').filter(Boolean) : []
  }
}

export function isNewerVersion(latest: string, current: string): boolean {
  const l = parseSemver(latest)
  const c = parseSemver(current)
  for (let i = 0; i < 3; i++) {
    if (l.core[i] > c.core[i]) return true
    if (l.core[i] < c.core[i]) return false
  }
  // Same core version: stable > prerelease
  if (l.prerelease.length === 0 && c.prerelease.length > 0) return true
  if (l.prerelease.length > 0 && c.prerelease.length === 0) return false
  const len = Math.max(l.prerelease.length, c.prerelease.length)
  for (let i = 0; i < len; i++) {
    const lp = l.prerelease[i]
    const cp = c.prerelease[i]
    if (lp === undefined) return false
    if (cp === undefined) return true
    const lNum = /^\d+$/.test(lp)
    const cNum = /^\d+$/.test(cp)
    if (lNum && cNum) {
      const diff = Number(lp) - Number(cp)
      if (diff !== 0) return diff > 0
    } else if (lNum !== cNum) {
      // Numeric identifiers have lower precedence than non-numeric identifiers
      return !lNum
    } else if (lp !== cp) {
      return lp > cp
    }
  }
  return false
}

export function initAutoUpdater(options: AutoUpdaterOptions = {}): () => void {
  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.logger = app.isPackaged ? null : console

  const onChecking = (): void => {
    setStatus({ state: 'checking', error: undefined })
  }
  const onAvailable = (info: { version: string; releaseDate?: string; releaseNotes?: unknown }): void => {
    setStatus({
      state: 'available',
      availableVersion: info.version,
      releaseDate: info.releaseDate,
      releaseNotes: typeof info.releaseNotes === 'string' ? info.releaseNotes : undefined,
      error: undefined
    })
  }
  const onNotAvailable = (): void => {
    setStatus({ state: 'not-available', error: undefined })
  }
  const onProgress = (progressObj: {
    percent: number
    bytesPerSecond: number
    transferred: number
    total: number
  }): void => {
    const clampedPercent = Math.min(100, Math.max(0, Math.round(progressObj.percent || 0)))
    setStatus({
      state: 'downloading',
      progress: {
        percent: clampedPercent,
        bytesPerSecond: Math.max(0, Math.round(progressObj.bytesPerSecond || 0)),
        transferred: Math.max(0, progressObj.transferred || 0),
        total: Math.max(0, progressObj.total || 0)
      }
    })
  }
  const onDownloaded = (info: { version: string }): void => {
    setStatus({
      state: 'downloaded',
      availableVersion: info.version,
      error: undefined
    })
  }
  const onError = (err: Error | undefined): void => {
    const message = err?.message || 'Update failed'
    // Preserve download / install errors instead of overwriting them with a GitHub check.
    if (status.state === 'downloading' || status.state === 'available') {
      setStatus({ state: 'error', error: message })
      return
    }
    if (!app.isPackaged) {
      void checkGitHubApi()
      return
    }
    setStatus({ state: 'error', error: message })
  }

  autoUpdater.on('checking-for-update', onChecking)
  autoUpdater.on('update-available', onAvailable)
  autoUpdater.on('update-not-available', onNotAvailable)
  autoUpdater.on('download-progress', onProgress)
  autoUpdater.on('update-downloaded', onDownloaded)
  autoUpdater.on('error', onError)

  ipcMain.removeHandler('updater:check')
  ipcMain.handle('updater:check', async () => {
    if (!app.isPackaged) {
      return checkGitHubApi()
    }
    try {
      setStatus({ state: 'checking', error: undefined })
      await autoUpdater.checkForUpdates()
      return status
    } catch (err) {
      return setStatus({
        state: 'error',
        error: err instanceof Error ? err.message : String(err)
      })
    }
  })

  ipcMain.removeHandler('updater:install')
  ipcMain.handle('updater:install', async () => {
    if (status.state !== 'downloaded') return
    try {
      await options.onBeforeInstall?.()
    } catch {
      /* proceed with install even if cleanup warned */
    }
    autoUpdater.quitAndInstall()
  })

  ipcMain.removeHandler('updater:get-status')
  ipcMain.handle('updater:get-status', () => status)

  const initialTimer = setTimeout(() => {
    if (app.isPackaged) {
      void autoUpdater.checkForUpdates().catch(() => undefined)
    } else {
      void checkGitHubApi()
    }
  }, 6000)

  const timer = setInterval(() => {
    if (app.isPackaged) {
      void autoUpdater.checkForUpdates().catch(() => undefined)
    }
  }, 4 * 60 * 60 * 1000)

  return () => {
    clearTimeout(initialTimer)
    clearInterval(timer)
    autoUpdater.off('checking-for-update', onChecking)
    autoUpdater.off('update-available', onAvailable)
    autoUpdater.off('update-not-available', onNotAvailable)
    autoUpdater.off('download-progress', onProgress)
    autoUpdater.off('update-downloaded', onDownloaded)
    autoUpdater.off('error', onError)
    ipcMain.removeHandler('updater:check')
    ipcMain.removeHandler('updater:install')
    ipcMain.removeHandler('updater:get-status')
  }
}
