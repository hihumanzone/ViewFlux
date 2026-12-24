import { useCallback, useEffect, useRef, useState } from 'react'
import { Icon } from '../Icons'
import { Collapsible } from '../Collapsible'
import { SelectField, type SelectOption } from '../SelectField'
import { SettingRow, SettingsCard } from './SettingsSection'
import { usePresenceValue } from '../../lib/usePresence'
import type { PoTokenStatus, Settings } from '../../../../shared/types'

const PO_TOKEN_MODE_OPTIONS: SelectOption<Settings['poTokenMode']>[] = [
  { value: 'auto', label: 'Automatic (Built-in BotGuard)', hint: 'Authentic Chromium VM' },
  { value: 'external', label: 'External Provider', hint: 'HTTP server (BgUtils / yt-dlp)' },
  { value: 'manual', label: 'Manual Override', hint: 'Custom token & visitor data' },
  { value: 'disabled', label: 'Disabled', hint: 'Cold-start tokens only' }
]

export function PoTokenCard({
  settings,
  onSavePatch,
  toast
}: {
  settings: Settings
  onSavePatch: (patch: Partial<Settings>) => Promise<void>
  toast: (message: string) => void
}): React.JSX.Element {
  const [potStatus, setPotStatus] = useState<PoTokenStatus | null>(null)
  const [potTesting, setPotTesting] = useState(false)
  const [potRefreshing, setPotRefreshing] = useState(false)
  const [potTestResult, setPotTestResult] = useState<{
    success: boolean
    message: string
    token?: string
  } | null>(null)
  const [tokenCopied, setTokenCopied] = useState(false)
  const copyTimerRef = useRef<number | null>(null)
  const testResultPresence = usePresenceValue(potTestResult, 220)
  const displayedTestResult = testResultPresence.value

  const [draftUrl, setDraftUrl] = useState(settings.externalPoTokenUrl || '')
  const [draftToken, setDraftToken] = useState(settings.manualPoToken || '')
  const [draftVisitor, setDraftVisitor] = useState(settings.manualVisitorData || '')

  useEffect(() => {
    setDraftUrl(settings.externalPoTokenUrl || '')
  }, [settings.externalPoTokenUrl])

  useEffect(() => {
    setDraftToken(settings.manualPoToken || '')
  }, [settings.manualPoToken])

  useEffect(() => {
    setDraftVisitor(settings.manualVisitorData || '')
  }, [settings.manualVisitorData])

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
    }
  }, [])

  const loadPotStatus = useCallback(async () => {
    try {
      const status = await window.api.getPoTokenStatus()
      setPotStatus(status)
    } catch {
      // ignore
    }
  }, [])

  useEffect(() => {
    void loadPotStatus()
  }, [loadPotStatus, settings.poTokenMode])

  const commitDraftField = async (
    field: 'externalPoTokenUrl' | 'manualPoToken' | 'manualVisitorData',
    draftValue: string
  ): Promise<void> => {
    const trimmed = draftValue.trim()
    const current = (settings[field] || '').trim()
    if (trimmed === current) return
    await onSavePatch({ [field]: trimmed })
    await loadPotStatus()
  }

  const handleModeChange = async (poTokenMode: Settings['poTokenMode']): Promise<void> => {
    await onSavePatch({ poTokenMode })
    await loadPotStatus()
  }

  const handleTestPoToken = async (): Promise<void> => {
    setPotTesting(true)
    setPotTestResult(null)
    setTokenCopied(false)
    try {
      const res = await window.api.testPoToken()
      setPotTestResult({
        success: true,
        message: `Minted token (${res.token.length} chars) via ${res.source} in ${res.durationMs}ms`,
        token: res.token
      })
      await loadPotStatus()
    } catch (err) {
      setPotTestResult({
        success: false,
        message: `Failed: ${(err as Error).message || String(err)}`
      })
    } finally {
      setPotTesting(false)
    }
  }

  const handleCopyToken = async (token: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(token)
      setTokenCopied(true)
      toast('PO Token copied to clipboard')
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null
        setTokenCopied(false)
      }, 2000)
    } catch {
      toast('Failed to copy token')
    }
  }

  const handleRefreshPoToken = async (): Promise<void> => {
    setPotRefreshing(true)
    try {
      await window.api.refreshPoToken()
      toast('PO Token refreshed')
      await loadPotStatus()
    } catch (err) {
      toast(`Refresh failed: ${(err as Error).message || String(err)}`)
    } finally {
      setPotRefreshing(false)
    }
  }

  return (
    <SettingsCard
      icon="shield"
      title="Playback Integrity & PO Token"
      subtitle="Proof-of-Origin (PO) tokens attest player authenticity, preventing 403 Forbidden errors on YouTube video streams."
    >
      <SettingRow
        label="PO Token Provider"
        hint="Select how Proof-of-Origin attestation tokens are acquired."
      >
        <SelectField
          value={settings.poTokenMode}
          options={PO_TOKEN_MODE_OPTIONS}
          onSelect={(mode) => void handleModeChange(mode)}
        />
      </SettingRow>

      <Collapsible open={settings.poTokenMode === 'external'} durationMs={220}>
        <SettingRow
          label="External Provider URL"
          hint="HTTP address of a running BgUtils or yt-dlp PO Token server (e.g. http://127.0.0.1:4416). Saved on blur or Enter."
        >
          <div style={{ display: 'flex', gap: '8px', width: '100%', maxWidth: '340px' }}>
            <input
              type="url"
              className="input input--sm"
              aria-label="External Provider URL"
              placeholder="http://127.0.0.1:4416"
              value={draftUrl}
              onChange={(e) => setDraftUrl(e.target.value)}
              onBlur={() => void commitDraftField('externalPoTokenUrl', draftUrl)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.currentTarget.blur()
                }
              }}
            />
          </div>
        </SettingRow>
      </Collapsible>

      <Collapsible open={settings.poTokenMode === 'manual'} durationMs={240}>
        <>
          <SettingRow
            label="Manual PO Token"
            hint="Valid base64/websafe PO Token from a web session. Saved on blur or Enter."
          >
            <div style={{ display: 'flex', gap: '8px', width: '100%', maxWidth: '340px' }}>
              <input
                type="text"
                className="input input--sm"
                aria-label="Manual PO Token"
                placeholder="PO Token string..."
                value={draftToken}
                onChange={(e) => setDraftToken(e.target.value)}
                onBlur={() => void commitDraftField('manualPoToken', draftToken)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur()
                }}
              />
            </div>
          </SettingRow>
          <SettingRow
            label="Manual Visitor Data"
            hint="VisitorData string matching the manual PO Token. Saved on blur or Enter."
          >
            <div style={{ display: 'flex', gap: '8px', width: '100%', maxWidth: '340px' }}>
              <input
                type="text"
                className="input input--sm"
                aria-label="Manual Visitor Data"
                placeholder="VisitorData (e.g. Cgt...)"
                value={draftVisitor}
                onChange={(e) => setDraftVisitor(e.target.value)}
                onBlur={() => void commitDraftField('manualVisitorData', draftVisitor)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur()
                }}
              />
            </div>
          </SettingRow>
        </>
      </Collapsible>

      <div className="setting setting--column pot-card">
        <div className="pot-card__header">
          <div className="pot-card__title-group">
            <span className="pot-card__title">Runtime Status:</span>
            <span
              className={`pot-status-pill${potStatus?.healthy ? ' pot-status-pill--healthy' : ' pot-status-pill--standby'}`}
            >
              {potStatus?.healthy ? 'Healthy & Active' : 'Standby / Fallback'}
            </span>
          </div>
          <div className="pot-card__actions">
            <button
              type="button"
              className="btn btn--tonal btn--sm"
              disabled={potTesting}
              onClick={() => void handleTestPoToken()}
            >
              <Icon name="play_arrow" size={16} />
              {potTesting ? 'Minting...' : 'Test Mint'}
            </button>
            <button
              type="button"
              className="btn btn--tonal btn--sm"
              disabled={potRefreshing}
              onClick={() => void handleRefreshPoToken()}
            >
              <Icon name="refresh" size={16} />
              {potRefreshing ? 'Refreshing...' : 'Refresh'}
            </button>
          </div>
        </div>

        <div className="pot-card__stats">
          <div>
            <span className="pot-card__stat-label">Active Provider</span>
            <strong className="pot-card__stat-value">
              {potStatus?.activeProvider ?? 'None'}
            </strong>
          </div>
          <div>
            <span className="pot-card__stat-label">Tokens Minted</span>
            <strong className="pot-card__stat-value">
              {potStatus?.mintedCount ?? 0}
            </strong>
          </div>
          <div>
            <span className="pot-card__stat-label">Integrity Token</span>
            <strong className="pot-card__stat-value">
              {potStatus?.hasIntegrityToken ? 'Acquired' : 'Pending'}
            </strong>
          </div>
          <div>
            <span className="pot-card__stat-label">Token TTL Expiry</span>
            <strong className="pot-card__stat-value">
              {potStatus?.expiresAt ? new Date(potStatus.expiresAt).toLocaleTimeString() : 'N/A'}
            </strong>
          </div>
        </div>

        {potStatus?.lastError && (
          <div className="pot-card__banner pot-card__banner--error" role="alert">
            {potStatus.lastError}
          </div>
        )}

        <Collapsible open={Boolean(potTestResult)} durationMs={220}>
          {displayedTestResult && (
            <div
              className={`pot-card__banner pot-card__banner--result${displayedTestResult.success ? ' pot-card__banner--success' : ' pot-card__banner--error'}`}
              role="status"
              aria-live="polite"
            >
              <span className="pot-card__result-text">{displayedTestResult.message}</span>
              {displayedTestResult.token && (
                <button
                  type="button"
                  className="btn btn--tonal btn--sm pot-card__copy-btn"
                  onClick={() => void handleCopyToken(displayedTestResult.token!)}
                >
                  <Icon name={tokenCopied ? 'check' : 'copy'} size={14} />
                  {tokenCopied ? 'Copied' : 'Copy Token'}
                </button>
              )}
            </div>
          )}
        </Collapsible>
      </div>
    </SettingsCard>
  )
}
