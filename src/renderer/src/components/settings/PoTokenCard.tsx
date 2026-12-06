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

      <div
        className="setting setting--column"
        style={{
          background: 'var(--surface-1)',
          borderRadius: 'var(--r-md)',
          marginTop: '8px',
          padding: '16px'
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            width: '100%'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={{ fontSize: '13px', fontWeight: 700, color: 'var(--on-surface)' }}>
              Runtime Status:
            </span>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                padding: '2px 8px',
                borderRadius: 'var(--r-full)',
                fontSize: '11px',
                fontWeight: 700,
                textTransform: 'uppercase',
                background: potStatus?.healthy
                  ? 'color-mix(in srgb, #22c55e 20%, transparent)'
                  : 'color-mix(in srgb, #f59e0b 20%, transparent)',
                color: potStatus?.healthy ? '#22c55e' : '#f59e0b'
              }}
            >
              {potStatus?.healthy ? 'Healthy & Active' : 'Standby / Fallback'}
            </span>
          </div>
          <div style={{ display: 'flex', gap: '8px' }}>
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

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
            gap: '12px',
            marginTop: '6px',
            fontSize: '12px',
            color: 'var(--on-surface-variant)'
          }}
        >
          <div>
            <span style={{ display: 'block', opacity: 0.7 }}>Active Provider</span>
            <strong style={{ color: 'var(--on-surface)', fontSize: '14px' }}>
              {potStatus?.activeProvider ?? 'None'}
            </strong>
          </div>
          <div>
            <span style={{ display: 'block', opacity: 0.7 }}>Tokens Minted</span>
            <strong style={{ color: 'var(--on-surface)', fontSize: '14px' }}>
              {potStatus?.mintedCount ?? 0}
            </strong>
          </div>
          <div>
            <span style={{ display: 'block', opacity: 0.7 }}>Integrity Token</span>
            <strong style={{ color: 'var(--on-surface)', fontSize: '14px' }}>
              {potStatus?.hasIntegrityToken ? 'Acquired' : 'Pending'}
            </strong>
          </div>
          <div>
            <span style={{ display: 'block', opacity: 0.7 }}>Token TTL Expiry</span>
            <strong style={{ color: 'var(--on-surface)', fontSize: '14px' }}>
              {potStatus?.expiresAt ? new Date(potStatus.expiresAt).toLocaleTimeString() : 'N/A'}
            </strong>
          </div>
        </div>

        {potStatus?.lastError && (
          <div
            style={{
              marginTop: '8px',
              padding: '6px 10px',
              borderRadius: 'var(--r-sm)',
              background: 'color-mix(in srgb, #ef4444 15%, transparent)',
              color: '#ef4444',
              fontSize: '12px'
            }}
          >
            {potStatus.lastError}
          </div>
        )}

        <Collapsible open={Boolean(potTestResult)} durationMs={220}>
          {displayedTestResult && (
            <div
              style={{
                marginTop: '8px',
                padding: '8px 12px',
                borderRadius: 'var(--r-sm)',
                background: displayedTestResult.success
                  ? 'color-mix(in srgb, #22c55e 15%, transparent)'
                  : 'color-mix(in srgb, #ef4444 15%, transparent)',
                color: displayedTestResult.success ? '#22c55e' : '#ef4444',
                fontSize: '12px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '8px',
                flexWrap: 'wrap'
              }}
            >
              <span style={{ wordBreak: 'break-all' }}>{displayedTestResult.message}</span>
              {displayedTestResult.token && (
                <button
                  type="button"
                  className="btn btn--tonal btn--sm"
                  style={{ height: '26px', fontSize: '11px', padding: '0 8px' }}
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
