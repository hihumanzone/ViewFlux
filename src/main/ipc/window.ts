import { normalizeDarkTintId, normalizeThemeId, type DarkTintId, type ThemeId } from '../../shared/theme'
import type { IpcDeps, VerifiedIpcRegistrar } from './index'

export function registerWindowIpc(handle: VerifiedIpcRegistrar, deps: IpcDeps): void {
  handle('window:minimize', () => {
    const win = deps.getMainWindow()
    if (win && !win.isDestroyed()) win.minimize()
  })

  handle('window:toggle-maximize', () => {
    const win = deps.getMainWindow()
    if (!win || win.isDestroyed()) return false
    if (win.isMaximized()) {
      win.unmaximize()
      return false
    }
    win.maximize()
    return true
  })

  handle('window:close', () => {
    const win = deps.getMainWindow()
    if (win && !win.isDestroyed()) win.close()
  })

  handle('window:is-maximized', () => {
    const win = deps.getMainWindow()
    return win && !win.isDestroyed() ? win.isMaximized() : false
  })

  handle('window:set-theme', (_e, theme: ThemeId, darkTint: DarkTintId) => {
    deps.applyNativeWindowTheme(normalizeThemeId(theme), normalizeDarkTintId(darkTint))
  })
}
