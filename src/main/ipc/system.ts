import { shell } from 'electron'
import { setDebugConsoleActive } from '../debugLogger'
import { resetClient } from '../youtube/client'
import { poTokenService } from '../youtube/pot'
import type { Settings } from '../../shared/types'
import type { IpcDeps, VerifiedIpcRegistrar } from './index'

export function registerSystemIpc(handle: VerifiedIpcRegistrar, deps: IpcDeps): void {
  const { store } = deps

  handle('settings:get', () => store.getSettings())
  handle('settings:save', (_e, settings: Settings) => {
    const prev = store.getSettings()
    const saved = store.saveSettings(settings)
    if (prev.theme !== saved.theme || prev.darkTint !== saved.darkTint) {
      deps.applyNativeWindowTheme(saved.theme, saved.darkTint)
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

  handle('pot:status', () => poTokenService.getStatus())
  handle('pot:refresh', () => poTokenService.refresh())
  handle('pot:test', (_e, videoId?: string) =>
    poTokenService.testMint(typeof videoId === 'string' && videoId ? videoId : undefined)
  )

  handle('debug:set-active', (_e, active: boolean) => setDebugConsoleActive(Boolean(active)))

  handle('app:open-external', async (_e, url: unknown): Promise<void> => {
    if (!deps.isHttpUrl(url)) {
      throw new Error('Only http(s) links can be opened externally')
    }
    try {
      await shell.openExternal(url)
    } catch (reason) {
      console.error('[main] openExternal failed', url, reason)
      throw new Error('Could not open that link')
    }
  })
}
