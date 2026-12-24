import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { Dialog } from '../components/Dialog'
import { isReducedMotionActive, usePresenceValue } from '../lib/usePresence'

interface ToastItem {
  id: number
  message: string
  actionLabel?: string
  onAction?: () => void
  exiting?: boolean
}

interface ConfirmRequest {
  message: string
  confirmLabel: string
  danger: boolean
  resolve: (value: boolean) => void
}

export interface FeedbackContextValue {
  toast: (
    message: string,
    options?: { actionLabel?: string; onAction?: () => void; timeout?: number }
  ) => void
  confirm: (
    message: string,
    options?: { confirmLabel?: string; danger?: boolean }
  ) => Promise<boolean>
}

const FeedbackContext = createContext<FeedbackContextValue | null>(null)
const MAX_TOASTS = 5

export function FeedbackProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const [confirmQueue, setConfirmQueue] = useState<ConfirmRequest[]>([])

  const activeConfirm = confirmQueue[0] ?? null
  const confirmPresence = usePresenceValue(activeConfirm, 200)

  const toastId = useRef(0)
  const toastTimers = useRef(new Map<number, number>())
  const toastExitTimers = useRef(new Map<number, number>())
  const toastsRef = useRef<ToastItem[]>([])

  useEffect(() => {
    toastsRef.current = toasts
  }, [toasts])

  const dismissToast = useCallback((id: number) => {
    const timer = toastTimers.current.get(id)
    if (timer !== undefined) {
      window.clearTimeout(timer)
      toastTimers.current.delete(id)
    }
    if (isReducedMotionActive()) {
      setToasts((prev) => prev.filter((t) => t.id !== id))
      return
    }
    if (toastExitTimers.current.has(id)) return
    setToasts((prev) => prev.map((t) => (t.id === id ? { ...t, exiting: true } : t)))
    toastExitTimers.current.set(
      id,
      window.setTimeout(() => {
        toastExitTimers.current.delete(id)
        setToasts((prev) => prev.filter((t) => t.id !== id))
      }, 190)
    )
  }, [])

  useEffect(() => {
    const timers = toastTimers.current
    const exitTimers = toastExitTimers.current
    return () => {
      for (const timer of timers.values()) window.clearTimeout(timer)
      for (const timer of exitTimers.values()) window.clearTimeout(timer)
      timers.clear()
      exitTimers.clear()
    }
  }, [])

  const toast = useCallback<FeedbackContextValue['toast']>(
    (message, options) => {
      const timeout = options?.timeout ?? (options?.actionLabel ? 7000 : 4000)
      const schedule = (id: number): void => {
        const pending = toastTimers.current.get(id)
        if (pending !== undefined) window.clearTimeout(pending)
        toastTimers.current.set(id, window.setTimeout(() => dismissToast(id), timeout))
      }

      // Deduplicate against all currently visible (non-exiting) toasts.
      const existing = toastsRef.current.find((t) => !t.exiting && t.message === message)
      if (existing) {
        schedule(existing.id)
        return
      }

      const id = ++toastId.current
      const nextItem: ToastItem = {
        id,
        message,
        actionLabel: options?.actionLabel,
        onAction: options?.onAction
      }
      setToasts((prev) => [...prev, nextItem].slice(-MAX_TOASTS))
      schedule(id)
    },
    [dismissToast]
  )

  const confirm = useCallback<FeedbackContextValue['confirm']>((message, options) => {
    return new Promise<boolean>((resolve) => {
      setConfirmQueue((prev) => [
        ...prev,
        {
          message,
          confirmLabel: options?.confirmLabel ?? 'Confirm',
          danger: options?.danger ?? false,
          resolve
        }
      ])
    })
  }, [])

  const respond = useCallback((result: boolean): void => {
    setConfirmQueue((prev) => {
      const [head, ...rest] = prev
      if (head) head.resolve(result)
      return rest
    })
  }, [])

  const value = useMemo<FeedbackContextValue>(() => ({ toast, confirm }), [toast, confirm])

  return (
    <FeedbackContext.Provider value={value}>
      {children}
      <div className="toast-stack" role="status" aria-live="polite" aria-relevant="additions text">
        {toasts.map((t) => (
          <div key={t.id} className="toast" data-state={t.exiting ? 'closing' : 'open'}>
            <span className="toast__message">{t.message}</span>
            {t.actionLabel && (
              <button
                type="button"
                className="toast__action"
                onClick={() => {
                  try {
                    t.onAction?.()
                  } catch (err) {
                    console.error('[toast] action callback threw', err)
                  }
                  dismissToast(t.id)
                }}
              >
                {t.actionLabel}
              </button>
            )}
            <button
              type="button"
              className="toast__close"
              aria-label="Dismiss"
              onClick={() => dismissToast(t.id)}
            >
              <svg width={14} height={14} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z" />
              </svg>
            </button>
          </div>
        ))}
      </div>
      {confirmPresence.mounted && confirmPresence.value && (
        <Dialog
          title={confirmPresence.value.message}
          open={activeConfirm != null}
          initialFocus="auto"
          onClose={() => respond(false)}
        >
          <div className="modal__actions">
            <button type="button" className="btn btn--text" autoFocus onClick={() => respond(false)}>
              Cancel
            </button>
            <button
              type="button"
              className={`btn ${confirmPresence.value.danger ? 'btn--danger' : 'btn--filled'}`}
              onClick={() => respond(true)}
            >
              {confirmPresence.value.confirmLabel}
            </button>
          </div>
        </Dialog>
      )}
    </FeedbackContext.Provider>
  )
}

export function useFeedback(): FeedbackContextValue {
  const value = useContext(FeedbackContext)
  if (!value) throw new Error('useFeedback must be used within FeedbackProvider')
  return value
}
