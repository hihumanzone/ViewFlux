import { app, BrowserWindow, ipcMain, nativeTheme, shell, session, Menu } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Store } from './store'
import { YoutubeService } from './youtube'
import { resetClient } from './youtube/client'
import { MediaProxy } from './proxy'
import { StreamRegistry } from './streamRegistry'
import { fetchDislikes, fetchSponsorSegments } from './services'
import { YOUTUBE_REQUEST_GLOBALS } from './http'
import { initAutoUpdater } from './updater'
import { emitPlayerDebugLog, setDebugLoggerWindow } from './debugLogger'
import { poTokenService } from './youtube/pot'
import {
  getWindowThemeColors,
  normalizeDarkTintId,
  normalizeThemeId,
  type DarkTintId,
  type ThemeId
} from '../shared/theme'
import type {
  ChannelSort,
  HistoryEntry,
  PlaylistSource,
  PlaylistVideo,
  SavedChannel,
  SearchFilter,
  Settings
} from '../shared/types'

// Configure application identity and isolate dev profile before lock & Store initialization
if (!app.isPackaged) {
  app.setName('ViewFlux Dev')
  app.setPath('userData', join(app.getPath('appData'), 'viewflux-dev'))
} else {
  app.setName('ViewFlux')
}

// Single-instance lock MUST be acquired before `ready` and before creating Store /
// MediaProxy so a losing process never touches userData or binds a port.
const gotSingleInstanceLock = app.requestSingleInstanceLock()
if (!gotSingleInstanceLock) {
  app.quit()
}

const store = gotSingleInstanceLock
  ? new Store({
      userDataDir: app.getPath('userData'),
      appDataDir: app.getPath('appData')
    })
  : (null as unknown as Store)
const streamRegistry = new StreamRegistry()
const youtube = new YoutubeService(streamRegistry)
const proxy = new MediaProxy({
  getManifest: (videoId, force) => youtube.getManifest(videoId, force),
  refreshStreamUrls: (videoId, opts) => youtube.refreshStreamUrls(videoId, opts),
  streamRegistry,
  getPoToken: (videoId) => poTokenService.getTokenForVideo(videoId),
  invalidatePoToken: (videoId) => poTokenService.invalidateToken(videoId),
  getVisitorData: () => poTokenService.getVisitorData(),
  getCookies: async () => {
    if (!session.defaultSession) return null
    const cookies = await session.defaultSession.cookies.get({ domain: '.youtube.com' })
    return cookies.length > 0 ? cookies.map((c) => `${c.name}=${c.value}`).join('; ') : null
  },
  onDebugLog: (entry) => emitPlayerDebugLog(entry)
})

let mainWindow: BrowserWindow | null = null
let cleanupUpdater: (() => void) | null = null
let isQuitting = false
let isInstallingUpdate = false

function isHttpUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string' || !raw) return false
  try {
    const parsed = new URL(raw)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

function isAllowedAppNavigation(targetUrl: string, devServerUrl: string | undefined, rendererRootDir: string): boolean {
  let target: URL
  try {
    target = new URL(targetUrl)
  } catch {
    return false
  }
  if (devServerUrl) {
    try {
      const dev = new URL(devServerUrl)
      if (target.origin === dev.origin && target.protocol === dev.protocol) {
        return true
      }
    } catch {
      /* ignore invalid dev URL */
    }
  }
  if (target.protocol === 'file:') {
    const rootUrl = pathToFileURL(rendererRootDir)
    const rootPrefix = rootUrl.href.endsWith('/') ? rootUrl.href : `${rootUrl.href}/`
    return target.href === rootUrl.href || target.href.startsWith(rootPrefix)
  }
  return false
}

const ALLOWED_PERMISSIONS = new Set(['fullscreen', 'clipboard-sanitized-write'])

/**
 * Resolves the application icon across development and packaged builds.
 * On Linux, passing this icon to BrowserWindow sets the _NET_WM_ICON property
 * on the X11 window as a direct fallback for environments or taskbars that do
 * not associate through the .desktop file.
 */
function getAppIcon(): string | undefined {
  const candidates = [
    join(__dirname, '../../build/icon.png'),
    join(__dirname, '../../../build/icon.png'),
    join(process.resourcesPath, 'build/icon.png'),
    join(process.resourcesPath, 'icon.png'),
    join(app.getAppPath(), 'build/icon.png')
  ]
  for (const p of candidates) {
    if (existsSync(p)) return p
  }
  return undefined
}

function setupAppMenu(): void {
  if (process.platform === 'darwin') {
    const template: Electron.MenuItemConstructorOptions[] = [
      { role: 'appMenu' },
      { role: 'fileMenu' },
      { role: 'editMenu' },
      { role: 'viewMenu' },
      { role: 'windowMenu' },
      {
        role: 'help',
        submenu: [
          {
            label: 'ViewFlux on GitHub',
            click: async () => {
              await shell.openExternal('https://github.com/hihumanzone/ViewFlux')
            }
          }
        ]
      }
    ]
    Menu.setApplicationMenu(Menu.buildFromTemplate(template))
  } else {
    Menu.setApplicationMenu(null)
  }
}

function applyNativeWindowTheme(theme: ThemeId, darkTint: DarkTintId): void {
  const colors = getWindowThemeColors(theme, darkTint, nativeTheme.shouldUseDarkColors)
  if (nativeTheme.themeSource !== colors.themeSource) {
    nativeTheme.themeSource = colors.themeSource
  }
  if (!mainWindow || mainWindow.isDestroyed()) return
  try {
    mainWindow.setBackgroundColor(colors.backgroundColor)
  } catch {
    /* ignore */
  }
  if (process.platform === 'win32' && typeof mainWindow.setTitleBarOverlay === 'function') {
    try {
      mainWindow.setTitleBarOverlay({
        color: colors.overlayColor,
        symbolColor: colors.symbolColor,
        height: 43
      })
    } catch {
      /* ignore when WCO is unavailable */
    }
  }
}

function createWindow(): void {
  const isMac = process.platform === 'darwin'
  const currentSettings = store.getSettings()
  const themeColors = getWindowThemeColors(
    currentSettings.theme,
    currentSettings.darkTint,
    nativeTheme.shouldUseDarkColors
  )
  nativeTheme.themeSource = themeColors.themeSource

  mainWindow = new BrowserWindow({
    title: 'ViewFlux',
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 600,
    show: false,
    backgroundColor: themeColors.backgroundColor,
    autoHideMenuBar: !isMac,
    icon: getAppIcon(),
    ...(isMac
      ? {
          titleBarStyle: 'hidden' as const,
          trafficLightPosition: { x: 16, y: 12 }
        }
      : process.platform === 'win32'
        ? {
            titleBarStyle: 'hidden' as const,
            titleBarOverlay: {
              color: themeColors.overlayColor,
              symbolColor: themeColors.symbolColor,
              height: 43
            }
          }
        : {
            titleBarStyle: 'hidden' as const
          }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  setDebugLoggerWindow(mainWindow)

  mainWindow.on('maximize', () => {
    store.setWindowMaximized(true)
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('window:maximized-change', true)
    }
  })

  mainWindow.on('unmaximize', () => {
    store.setWindowMaximized(false)
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('window:maximized-change', false)
    }
  })

  mainWindow.on('ready-to-show', () => {
    if (store.getWindowMaximized()) {
      mainWindow?.maximize()
    }
    mainWindow?.show()
  })

  // If ready-to-show never fires (e.g. renderer fails first paint after a
  // bad cache), the window would stay hidden forever and the app looks like
  // "it doesn't open". Force-show on successful load as a fallback.
  mainWindow.webContents.on('did-finish-load', () => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
      if (store.getWindowMaximized()) {
        mainWindow.maximize()
      }
      mainWindow.show()
    }
  })

  mainWindow.on('closed', () => {
    setDebugLoggerWindow(null)
    mainWindow = null
    if (process.platform !== 'darwin') {
      poTokenService.destroy()
      app.quit()
    }
  })

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isHttpUrl(url)) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  const rendererRootDir = join(__dirname, '../renderer')
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (isAllowedAppNavigation(url, process.env['ELECTRON_RENDERER_URL'], rendererRootDir)) return
    event.preventDefault()
    if (isHttpUrl(url)) {
      void shell.openExternal(url)
    }
  })

  mainWindow.webContents.on('context-menu', (_event, params) => {
    const { isEditable, selectionText, editFlags } = params
    const hasSelection = selectionText.trim().length > 0

    if (!isEditable && !hasSelection) return

    const template: Electron.MenuItemConstructorOptions[] = isEditable
      ? [
          { role: 'cut', enabled: editFlags.canCut },
          { role: 'copy', enabled: editFlags.canCopy },
          { role: 'paste', enabled: editFlags.canPaste },
          { role: 'delete', enabled: editFlags.canDelete },
          { type: 'separator' },
          { role: 'selectAll', enabled: editFlags.canSelectAll }
        ]
      : [{ role: 'copy', enabled: editFlags.canCopy }]

    Menu.buildFromTemplate(template).popup({ window: mainWindow ?? undefined })
  })

  let lastConsoleMsg = ''
  let lastConsoleTime = 0
  let repeatCount = 0

  mainWindow.webContents.on('console-message', (event, ...args) => {
    const msg = typeof event?.message === 'string' ? event.message : String(args[1] ?? '')
    const now = Date.now()
    if (msg === lastConsoleMsg && now - lastConsoleTime < 5000) {
      repeatCount++
      return
    }
    if (repeatCount > 0) {
      console.log(`[RENDERER] (previous message repeated ${repeatCount} times)`)
      repeatCount = 0
    }
    lastConsoleMsg = msg
    lastConsoleTime = now
    console.log(`[RENDERER] ${msg}`)
  })

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    void mainWindow.loadURL(devUrl)
  } else {
    const hash = process.env['INITIAL_HASH']
    void mainWindow.loadFile(
      join(__dirname, '../renderer/index.html'),
      hash ? { hash } : undefined
    )
  }
}

function registerIpc(): void {
  ipcMain.handle('window:minimize', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize()
  })
  ipcMain.handle('window:toggle-maximize', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return false
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize()
      return false
    } else {
      mainWindow.maximize()
      return true
    }
  })
  ipcMain.handle('window:close', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close()
  })
  ipcMain.handle('window:is-maximized', () => {
    return mainWindow && !mainWindow.isDestroyed() ? mainWindow.isMaximized() : false
  })
  ipcMain.handle('window:set-theme', (_e, theme: ThemeId, darkTint: DarkTintId) => {
    applyNativeWindowTheme(normalizeThemeId(theme), normalizeDarkTintId(darkTint))
  })

  ipcMain.handle('search', (_e, query: string, filter: SearchFilter) =>
    youtube.search(query, filter)
  )
  ipcMain.handle('search:more', (_e, token: string) => youtube.searchMore(token))
  ipcMain.handle('suggestions', (_e, query: string) => youtube.suggestions(query))
  ipcMain.handle('video:get', (_e, videoId: string) => youtube.getVideo(videoId))
  ipcMain.handle('manifest:refresh', async (_e, videoId: string) => {
    const xml = await youtube.getManifest(videoId, true)
    return xml != null
  })
  ipcMain.handle('video:progressive', (_e, videoId: string) => youtube.getProgressiveUrl(videoId))
  ipcMain.handle('sponsor:segments', (_e, videoId: string, categories: string[]) =>
    fetchSponsorSegments(videoId, categories)
  )
  ipcMain.handle('ryd:dislikes', (_e, videoId: string) => fetchDislikes(videoId))

  ipcMain.handle('channel:get', (_e, id: string) => youtube.getChannelInfo(id))
  ipcMain.handle('channel:videos', (_e, id: string, sort: ChannelSort) =>
    youtube.getChannelVideos(id, sort)
  )
  ipcMain.handle('channel:videos-more', (_e, token: string) =>
    youtube.channelVideosMore(token)
  )
  ipcMain.handle('channel:live', (_e, id: string) => youtube.getChannelLiveStreams(id))
  ipcMain.handle('channel:live-more', (_e, token: string) =>
    youtube.channelLiveStreamsMore(token)
  )
  ipcMain.handle('channel:playlists', (_e, id: string) => youtube.getChannelPlaylists(id))
  ipcMain.handle('channel:playlists-more', (_e, token: string) =>
    youtube.channelPlaylistsMore(token)
  )
  ipcMain.handle('channel:releases', (_e, id: string) => youtube.getChannelReleases(id))
  ipcMain.handle('channel:releases-more', (_e, token: string) =>
    youtube.channelReleasesMore(token)
  )
  ipcMain.handle('channel:about', (_e, id: string) => youtube.getChannelAbout(id))
  ipcMain.handle('channel:avatar', (_e, ids: string[]) => youtube.getChannelAvatars(ids))
  ipcMain.handle('playlist:get', (_e, id: string) => youtube.getRemotePlaylist(id))
  ipcMain.handle('playlist:more', (_e, token: string) => youtube.remotePlaylistMore(token))

  ipcMain.handle('settings:get', () => store.getSettings())
  ipcMain.handle('settings:save', (_e, settings: Settings) => {
    const prev = store.getSettings()
    const saved = store.saveSettings(settings)
    if (prev.theme !== saved.theme || prev.darkTint !== saved.darkTint) {
      applyNativeWindowTheme(saved.theme, saved.darkTint)
    }
    const poTokenChanged =
      prev.poTokenMode !== saved.poTokenMode ||
      prev.externalPoTokenUrl !== saved.externalPoTokenUrl ||
      prev.manualPoToken !== saved.manualPoToken ||
      prev.manualVisitorData !== saved.manualVisitorData
    if (poTokenChanged) {
      poTokenService.setOptions({
        mode: saved.poTokenMode,
        externalUrl: saved.externalPoTokenUrl,
        manualToken: saved.manualPoToken,
        manualVisitorData: saved.manualVisitorData
      })
      void resetClient()
    }
    return saved
  })

  ipcMain.handle('pot:status', () => poTokenService.getStatus())
  ipcMain.handle('pot:refresh', () => poTokenService.refresh())
  ipcMain.handle('pot:test', (_e, videoId?: string) => poTokenService.testMint(videoId))

  ipcMain.handle('history:get', () => store.getHistory())
  ipcMain.handle('history:add', (_e, entry: HistoryEntry) => {
    if (!entry || typeof entry.videoId !== 'string' || !entry.videoId) return
    store.addHistory(entry)
  })
  ipcMain.handle('history:position', (_e, videoId: string, position: number) => {
    if (typeof videoId !== 'string' || !videoId || typeof position !== 'number') return
    store.updateHistoryPosition(videoId, position)
  })
  ipcMain.handle('history:remove', (_e, videoId: string) => store.removeHistory(videoId))
  ipcMain.handle('history:clear', () => store.clearHistory())

  ipcMain.handle('searchhistory:get', () => store.getSearchHistory())
  ipcMain.handle('searchhistory:add', (_e, query: string) => store.addSearchHistory(query))
  ipcMain.handle('searchhistory:remove', (_e, query: string) =>
    store.removeSearchHistory(query)
  )
  ipcMain.handle('searchhistory:clear', () => store.clearSearchHistory())

  ipcMain.handle('playlists:get', () => store.getPlaylists())
  ipcMain.handle('playlists:create', (_e, name: string, source?: PlaylistSource) =>
    store.createPlaylist(typeof name === 'string' ? name : '', source)
  )
  ipcMain.handle('playlists:create-with-videos', (_e, name: string, videos: PlaylistVideo[]) =>
    store.createPlaylistWithVideos(typeof name === 'string' ? name : '', Array.isArray(videos) ? videos : [])
  )
  ipcMain.handle('playlists:rename', (_e, id: string, name: string) =>
    store.renamePlaylist(id, name)
  )
  ipcMain.handle('playlists:delete', (_e, id: string) => store.deletePlaylist(id))
  ipcMain.handle('playlists:add', (_e, id: string, video: PlaylistVideo) =>
    store.addToPlaylist(id, video)
  )
  ipcMain.handle('playlists:remove', (_e, id: string, videoId: string) =>
    store.removeFromPlaylist(id, videoId)
  )
  ipcMain.handle('playlists:move', (_e, id: string, from: number, to: number) =>
    store.movePlaylistItem(id, from, to)
  )

  ipcMain.handle('channels:saved:get', () => store.getSavedChannels())
  ipcMain.handle('channels:saved:save', (_e, channel: SavedChannel) =>
    store.saveChannel(channel)
  )
  ipcMain.handle(
    'channels:saved:update',
    (_e, channelId: string, patch: Partial<SavedChannel>) =>
      store.updateSavedChannel(channelId, patch)
  )
  ipcMain.handle('channels:saved:toggle-favorite', (_e, channelId: string) =>
    store.toggleFavoriteChannel(channelId)
  )
  ipcMain.handle('channels:saved:remove', (_e, channelId: string) =>
    store.removeSavedChannel(channelId)
  )

  ipcMain.handle('channels:folders:get', () => store.getChannelFolders())
  ipcMain.handle('channels:folders:create', (_e, name: string) =>
    store.createChannelFolder(name)
  )
  ipcMain.handle('channels:folders:rename', (_e, id: string, name: string) =>
    store.renameChannelFolder(id, name)
  )
  ipcMain.handle('channels:folders:delete', (_e, id: string) =>
    store.deleteChannelFolder(id)
  )

  // Progress rides on a separate event so the `invoke` still resolves with a
  // plain array. The renderer mints `requestId` per fetch and only listens to
  // its own events, so switching folders mid-flight cannot paint a stale bar.
  ipcMain.handle(
    'channels:feed',
    (e, channelIds: string[], maxAgeDays?: number, requestId?: string) => {
      const send = (done: number, total: number): void => {
        if (!requestId || e.sender.isDestroyed()) return
        e.sender.send('channels:feed-progress', { requestId, done, total })
      }
      return youtube.getSavedChannelsFeed(channelIds, maxAgeDays, send)
    }
  )

  // Rejects rather than resolving silently, so the renderer can tell the user
  // their click did nothing. This is only reachable for links the user
  // explicitly activates, and a silent no-op there is the worst outcome.
  ipcMain.handle('app:open-external', async (_e, url: unknown): Promise<void> => {
    if (!isHttpUrl(url)) {
      throw new Error('Only http(s) links can be opened externally')
    }
    try {
      await shell.openExternal(url)
    } catch (reason) {
      console.error('[main] openExternal failed', url, reason)
      throw new Error('Could not open that link')
    }
  })

  ipcMain.handle('data:export', () => store.exportData())
  ipcMain.handle('data:import', (_e, json: string) => store.importData(json))
}

function setHeaderDeduped(
  headers: Record<string, string | string[]>,
  name: string,
  value: string | string[]
): void {
  const lower = name.toLowerCase()
  for (const existing of Object.keys(headers)) {
    if (existing.toLowerCase() === lower && existing !== name) {
      delete headers[existing]
    }
  }
  headers[name] = value
}

function setupWebRequest(): void {
  const filter = {
    urls: [
      'https://*.googlevideo.com/*',
      'https://*.youtube.com/*',
      'https://*.ytimg.com/*',
      'https://*.ggpht.com/*',
      'https://*.googleusercontent.com/*'
    ]
  }

  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(ALLOWED_PERMISSIONS.has(permission))
  })
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => {
    return ALLOWED_PERMISSIONS.has(permission)
  })

  session.defaultSession.webRequest.onBeforeSendHeaders(filter, (details, callback) => {
    const requestHeaders = details.requestHeaders || {}
    for (const [k, v] of Object.entries(YOUTUBE_REQUEST_GLOBALS)) {
      setHeaderDeduped(requestHeaders, k, v)
    }
    callback({ requestHeaders })
  })

  session.defaultSession.webRequest.onHeadersReceived(filter, (details, callback) => {
    const responseHeaders = details.responseHeaders || {}
    setHeaderDeduped(responseHeaders, 'Access-Control-Allow-Origin', ['*'])
    setHeaderDeduped(responseHeaders, 'Access-Control-Allow-Methods', ['GET, HEAD, OPTIONS'])
    setHeaderDeduped(responseHeaders, 'Access-Control-Allow-Headers', [
      'Range, Content-Type, Authorization, X-Client-Data, Accept, If-Range, If-None-Match, If-Modified-Since'
    ])
    setHeaderDeduped(responseHeaders, 'Access-Control-Expose-Headers', [
      'Content-Range, Content-Length, Accept-Ranges, Date, ETag'
    ])
    callback({ responseHeaders })
  })
}

// Disable Chromium DirectComposition hardware video overlays on Windows.
// When letterboxed videos (e.g. 21:9 or 2.35:1) play in fullscreen on Windows, Chromium's DComp
// video overlay plane can occlude sibling DOM overlays (player controls, seek bar, captions)
// situated in the letterbox margin areas. Disabling video overlays forces standard compositing
// into the root swapchain while preserving full hardware-accelerated decoding.
if (process.platform === 'win32') {
  app.commandLine.appendSwitch('disable-direct-composition-video-overlays')
  app.commandLine.appendSwitch(
    'disable-features',
    'DirectCompositionVideoOverlays,DirectCompositionSoftwareOverlays'
  )
}

app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', (event) => {
    event.preventDefault()
  })
})

function focusOrCreateWindow(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
    mainWindow.show()
  } else {
    createWindow()
  }
}

if (gotSingleInstanceLock) {
  app.on('second-instance', () => {
    focusOrCreateWindow()
  })
}

// A stable AppUserModelID lets Windows group our `SystemMediaTransportControls`
// "now playing" card, its media-key handling and any toast notifications under
// a single app identity instead of lumping them into electron.app.Electron.
if (process.platform === 'win32') {
  app.setAppUserModelId('app.viewflux.desktop')
}

// On Linux, setting desktop name aligns the running window's WM_CLASS (X11) and
// app_id (Wayland) with the installed `viewflux.desktop` file, allowing the taskbar,
// dock, and alt-tab switcher to correctly display the app logo and title.
if (process.platform === 'linux' && typeof app.setDesktopName === 'function') {
  app.setDesktopName('viewflux.desktop')
}

async function teardownServices(): Promise<void> {
  cleanupUpdater?.()
  cleanupUpdater = null
  poTokenService.destroy()
  await Promise.race([
    Promise.allSettled([store.flush(), proxy.stop()]),
    new Promise<void>((resolve) => {
      setTimeout(resolve, 2500)
    })
  ])
}

if (gotSingleInstanceLock) {
  app
    .whenReady()
    .then(async () => {
      setupAppMenu()
      setupWebRequest()
      await store.ready()
      const initialSettings = store.getSettings()
      poTokenService.setOptions({
        mode: initialSettings.poTokenMode,
        externalUrl: initialSettings.externalPoTokenUrl,
        manualToken: initialSettings.manualPoToken,
        manualVisitorData: initialSettings.manualVisitorData
      })
      const base = await proxy.start()
      youtube.setProxyBase(base)
      registerIpc()
      cleanupUpdater = initAutoUpdater({
        onBeforeInstall: async () => {
          isInstallingUpdate = true
          isQuitting = true
          await teardownServices()
        }
      })
      createWindow()

      nativeTheme.on('updated', () => {
        const s = store.getSettings()
        if (s.theme === 'system') {
          applyNativeWindowTheme(s.theme, s.darkTint)
        }
      })

      app.on('activate', () => {
        if (!mainWindow || mainWindow.isDestroyed()) createWindow()
      })
    })
    .catch((err) => {
      console.error('[main] startup failed:', err)
      app.exit(1)
    })
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', (event) => {
  if (!gotSingleInstanceLock || isInstallingUpdate || isQuitting) return
  // Async cleanup (store flush + proxy stop + updater timers + pot minter) must finish
  // before exit, but Electron gives `before-quit` no async hook. Block the
  // default quit, clean up with a timeout guard, then quit cleanly via app.quit()
  // (keeping a short app.exit(0) fallback so Linux child teardown never hangs).
  event.preventDefault()
  isQuitting = true
  void teardownServices().finally(() => {
    const forceExit = setTimeout(() => app.exit(0), 1000)
    forceExit.unref?.()
    app.quit()
  })
})
