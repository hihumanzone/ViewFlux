import { app, BrowserWindow, nativeTheme, screen, shell, session, Menu } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Store } from './store'
import { YoutubeService } from './youtube'
import { MediaProxy } from './proxy'
import { StreamRegistry } from './streamRegistry'
import { YOUTUBE_REQUEST_GLOBALS } from './http'
import { initAutoUpdater } from './updater'
import { emitPlayerDebugLog, setDebugLoggerWindow } from './debugLogger'
import { registerAllIpc } from './ipc'
import { poTokenService } from './youtube/pot'
import { getWindowThemeColors, type DarkTintId, type ThemeId } from '../shared/theme'
import type { WindowBounds } from '../shared/types'

if (!app.isPackaged) {
  app.setName('ViewFlux Dev')
  app.setPath('userData', join(app.getPath('appData'), 'viewflux-dev'))
} else {
  app.setName('ViewFlux')
}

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
  getPoTokenInfo: (videoId) => poTokenService.resolveTokenInfoForVideo(videoId),
  invalidatePoToken: (videoId) => poTokenService.invalidateToken(videoId),
  onPoTokenRejected: (videoId) => poTokenService.reportPotRejected(videoId),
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
const ALLOWED_PERMISSIONS = new Set(['fullscreen', 'clipboard-sanitized-write'])

function isHttpUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string' || !raw) return false
  try {
    const parsed = new URL(raw)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

function isAllowedAppNavigation(
  targetUrl: string,
  devServerUrl: string | undefined,
  rendererRootDir: string
): boolean {
  let target: URL
  try {
    target = new URL(targetUrl)
  } catch {
    return false
  }
  if (devServerUrl) {
    try {
      const dev = new URL(devServerUrl)
      if (target.origin === dev.origin && target.protocol === dev.protocol) return true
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

function clampInitialBounds(saved: WindowBounds | undefined): WindowBounds {
  const fallback: WindowBounds = { width: 1360, height: 860 }
  if (!saved) return fallback
  const width = Math.max(960, saved.width)
  const height = Math.max(600, saved.height)
  if (saved.x === undefined || saved.y === undefined) return { width, height }
  const visible = screen.getAllDisplays().some((d) => {
    const a = d.workArea
    return (
      saved.x! + width > a.x + 80 &&
      saved.x! < a.x + a.width - 80 &&
      saved.y! + height > a.y + 80 &&
      saved.y! < a.y + a.height - 80
    )
  })
  return visible ? { width, height, x: saved.x, y: saved.y } : { width, height }
}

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
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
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
      ])
    )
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
  const bounds = clampInitialBounds(store.getWindowBounds())

  mainWindow = new BrowserWindow({
    title: 'ViewFlux',
    ...bounds,
    minWidth: 960,
    minHeight: 600,
    show: false,
    backgroundColor: themeColors.backgroundColor,
    autoHideMenuBar: !isMac,
    icon: getAppIcon(),
    ...(isMac
      ? { titleBarStyle: 'hidden' as const, trafficLightPosition: { x: 16, y: 12 } }
      : process.platform === 'win32'
        ? {
            titleBarStyle: 'hidden' as const,
            titleBarOverlay: {
              color: themeColors.overlayColor,
              symbolColor: themeColors.symbolColor,
              height: 43
            }
          }
        : { titleBarStyle: 'hidden' as const }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  setDebugLoggerWindow(mainWindow)

  const persistNormalBounds = (): void => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    if (mainWindow.isMaximized() || mainWindow.isMinimized() || mainWindow.isFullScreen()) return
    store.setWindowBounds(mainWindow.getNormalBounds())
  }
  mainWindow.on('resize', persistNormalBounds)
  mainWindow.on('move', persistNormalBounds)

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
    if (store.getWindowMaximized()) mainWindow?.maximize()
    mainWindow?.show()
  })
  mainWindow.webContents.on('did-finish-load', () => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
      if (store.getWindowMaximized()) mainWindow.maximize()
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
    if (isHttpUrl(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })

  const rendererRootDir = join(__dirname, '../renderer')
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (isAllowedAppNavigation(url, process.env['ELECTRON_RENDERER_URL'], rendererRootDir)) return
    event.preventDefault()
    if (isHttpUrl(url)) void shell.openExternal(url)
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

  if (!app.isPackaged) {
    let lastMsg = ''
    let lastAt = 0
    let repeats = 0
    mainWindow.webContents.on('console-message', (event, ...args) => {
      const msg = typeof event?.message === 'string' ? event.message : String(args[1] ?? '')
      const now = Date.now()
      if (msg === lastMsg && now - lastAt < 5000) {
        repeats++
        return
      }
      if (repeats > 0) {
        console.log(`[RENDERER] (previous message repeated ${repeats} times)`)
        repeats = 0
      }
      lastMsg = msg
      lastAt = now
      console.log(`[RENDERER] ${msg}`)
    })
  }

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

function setHeaderDeduped(
  headers: Record<string, string | string[]>,
  name: string,
  value: string | string[]
): void {
  const lower = name.toLowerCase()
  for (const existing of Object.keys(headers)) {
    if (existing.toLowerCase() === lower && existing !== name) delete headers[existing]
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

if (process.platform === 'win32') {
  app.commandLine.appendSwitch('disable-direct-composition-video-overlays')
  app.commandLine.appendSwitch(
    'disable-features',
    'DirectCompositionVideoOverlays,DirectCompositionSoftwareOverlays'
  )
  app.setAppUserModelId('app.viewflux.desktop')
}
if (process.platform === 'linux' && typeof app.setDesktopName === 'function') {
  app.setDesktopName('viewflux.desktop')
}

app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', (event) => event.preventDefault())
})

if (gotSingleInstanceLock) {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
      mainWindow.show()
    } else {
      createWindow()
    }
  })
}

async function teardownServices(): Promise<void> {
  cleanupUpdater?.()
  cleanupUpdater = null
  poTokenService.destroy()
  await Promise.race([
    Promise.allSettled([store.flush(), proxy.stop()]),
    new Promise<void>((resolve) => setTimeout(resolve, 2500))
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
      registerAllIpc({
        getMainWindow: () => mainWindow,
        rendererRootDir: join(__dirname, '../renderer'),
        store,
        youtube,
        applyNativeWindowTheme,
        isHttpUrl
      })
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
        if (s.theme === 'system') applyNativeWindowTheme(s.theme, s.darkTint)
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
  event.preventDefault()
  isQuitting = true
  void teardownServices().finally(() => {
    const forceExit = setTimeout(() => app.exit(0), 1000)
    forceExit.unref?.()
    app.quit()
  })
})
