import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode
} from 'react'
import { APP_VERSION } from '../../../shared/appInfo'
import type { UpdaterStatus } from '../../../shared/types'
import { useFeedback } from './FeedbackContext'

export interface UpdaterContextValue {
  updaterStatus: UpdaterStatus
  checkForUpdates: () => Promise<UpdaterStatus>
  installUpdate: () => Promise<void>
}

const UpdaterContext = createContext<UpdaterContextValue | null>(null)

export function UpdaterProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const { toast } = useFeedback()
  const [updaterStatus, setUpdaterStatus] = useState<UpdaterStatus>({
    state: 'idle',
    currentVersion: APP_VERSION
  })

  useEffect(() => {
    void window.api.getUpdaterStatus().then((s) => {
      if (s) setUpdaterStatus(s)
    })
    const unsub = window.api.onUpdaterStatus((s) => {
      setUpdaterStatus(s)
      if (s.state === 'downloaded') {
        toast(`ViewFlux v${s.availableVersion ?? ''} is downloaded and ready to install.`, {
          actionLabel: 'Restart now',
          onAction: () => {
            void window.api.installUpdate()
          },
          timeout: 15000
        })
      }
    })
    return unsub
  }, [toast])

  const checkForUpdates = useCallback(async () => {
    setUpdaterStatus((prev) => ({ ...prev, state: 'checking', error: undefined }))
    const res = await window.api.checkForUpdates()
    setUpdaterStatus(res)
    return res
  }, [])

  const installUpdate = useCallback(async () => {
    await window.api.installUpdate()
  }, [])

  const value = useMemo<UpdaterContextValue>(
    () => ({ updaterStatus, checkForUpdates, installUpdate }),
    [updaterStatus, checkForUpdates, installUpdate]
  )

  return <UpdaterContext.Provider value={value}>{children}</UpdaterContext.Provider>
}

export function useUpdater(): UpdaterContextValue {
  const value = useContext(UpdaterContext)
  if (!value) throw new Error('useUpdater must be used within UpdaterProvider')
  return value
}
