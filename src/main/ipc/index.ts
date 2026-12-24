import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { pathToFileURL } from 'node:url'
import type { Store } from '../store'
import type { YoutubeService } from '../youtube'
import type { DarkTintId, ThemeId } from '../../shared/theme'
import { registerLibraryIpc } from './library'
import { registerSystemIpc } from './system'
import { registerWindowIpc } from './window'
import { registerYoutubeIpc } from './youtube'

export interface IpcDeps {
  getMainWindow: () => BrowserWindow | null
  rendererRootDir: string
  store: Store
  youtube: YoutubeService
  applyNativeWindowTheme: (theme: ThemeId, darkTint: DarkTintId) => void
  isHttpUrl: (raw: unknown) => raw is string
}

export type VerifiedIpcRegistrar = <TArgs extends unknown[], TResult>(
  channel: string,
  handler: (event: IpcMainInvokeEvent, ...args: TArgs) => TResult
) => void

export function isTrustedRendererSender(
  event: IpcMainInvokeEvent,
  mainWindow: BrowserWindow | null,
  rendererRootDir: string
): boolean {
  if (!mainWindow || mainWindow.isDestroyed()) return false
  if (event.sender !== mainWindow.webContents) return false
  const frame = event.senderFrame
  if (!frame || frame !== mainWindow.webContents.mainFrame) return false
  const url = frame.url || ''
  if (!url) return true
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    try {
      const a = new URL(url)
      const b = new URL(devUrl)
      if (a.origin === b.origin && a.protocol === b.protocol) return true
    } catch {
      /* fall through */
    }
  }
  const rootUrl = pathToFileURL(rendererRootDir).href
  const prefix = rootUrl.endsWith('/') ? rootUrl : `${rootUrl}/`
  return url === rootUrl || url.startsWith(prefix)
}

export function registerAllIpc(deps: IpcDeps): void {
  const handleVerified: VerifiedIpcRegistrar = (channel, handler) => {
    ipcMain.removeHandler(channel)
    ipcMain.handle(channel, (event, ...args) => {
      if (!isTrustedRendererSender(event, deps.getMainWindow(), deps.rendererRootDir)) {
        throw new Error(`Untrusted IPC sender for channel: ${channel}`)
      }
      return handler(event, ...(args as never))
    })
  }

  registerWindowIpc(handleVerified, deps)
  registerYoutubeIpc(handleVerified, deps)
  registerLibraryIpc(handleVerified, deps)
  registerSystemIpc(handleVerified, deps)
}
