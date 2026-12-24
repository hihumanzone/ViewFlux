import { useRef, useState } from 'react'
import { Icon } from '../../components/Icons'
import { BackupPreviewDialog } from '../../components/BackupPreviewDialog'
import { SettingRow, SettingsCard } from '../../components/settings/SettingsSection'
import { useDataStatus, useFeedback } from '../../state/AppContext'
import type { DataImportPreview, ImportMode } from '../../../../shared/types'

export function BackupSettingsTab(): React.JSX.Element {
  const { exportData, previewImportData, importData } = useDataStatus()
  const { toast } = useFeedback()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [pending, setPending] = useState<{
    fileName: string
    rawJson: string
    preview: DataImportPreview
  } | null>(null)
  const [importing, setImporting] = useState(false)

  const handleExport = async (): Promise<void> => {
    try {
      const json = await exportData()
      const blob = new Blob([json], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      const d = new Date()
      const dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      a.href = url
      a.download = `viewflux-backup-${dateStr}.json`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
      toast('Backup exported successfully')
    } catch {
      toast('Failed to export backup')
    }
  }

  const handleFilePicked = async (e: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return

    try {
      const text = await file.text()
      const preview = await previewImportData(text)
      setPending({ fileName: file.name, rawJson: text, preview })
    } catch {
      toast('Could not read backup file')
    }
  }

  const handleConfirmImport = async (mode: ImportMode): Promise<void> => {
    if (!pending || importing) return
    setImporting(true)
    try {
      const res = await importData(pending.rawJson, mode)
      if (res.success) {
        const stats = res.stats
        const summary = stats
          ? `${stats.playlists} playlists, ${stats.savedChannels} channels, ${stats.history} watched`
          : 'Backup'
        toast(`${mode === 'merge' ? 'Merged' : 'Replaced'} successfully (${summary})`)
        setPending(null)
      } else {
        toast(`Import failed: ${res.error || 'Invalid file format'}`)
      }
    } catch {
      toast('Could not import backup file')
    } finally {
      setImporting(false)
    }
  }

  return (
    <>
      <SettingsCard
        icon="folder"
        title="Backup & Restore"
        subtitle="Export your entire library or preview and merge a backup from another device."
      >
        <SettingRow
          label="Export library data"
          hint="Export all your playlists, saved channels, watch history and settings to a JSON file."
        >
          <button
            type="button"
            className="btn btn--tonal btn--sm"
            onClick={() => void handleExport()}
          >
            <Icon name="download" size={16} />
            Export backup
          </button>
        </SettingRow>
        <SettingRow
          label="Import library data"
          hint="Preview counts and choose Merge (default) or Replace all before modifying your library."
        >
          <button
            type="button"
            className="btn btn--tonal btn--sm"
            onClick={() => fileInputRef.current?.click()}
          >
            <Icon name="copy" size={16} />
            Import backup
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json"
            tabIndex={-1}
            style={{ display: 'none' }}
            onChange={(e) => void handleFilePicked(e)}
          />
        </SettingRow>
      </SettingsCard>

      {pending && (
        <BackupPreviewDialog
          key={`${pending.fileName}-${pending.rawJson.length}`}
          open
          fileName={pending.fileName}
          preview={pending.preview}
          importing={importing}
          onCancel={() => {
            if (!importing) setPending(null)
          }}
          onConfirm={(mode) => void handleConfirmImport(mode)}
        />
      )}
    </>
  )
}
