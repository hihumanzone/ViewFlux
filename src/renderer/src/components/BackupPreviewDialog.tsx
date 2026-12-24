import { useState } from 'react'
import { Dialog } from './Dialog'
import { Icon } from './Icons'
import type { DataImportPreview, ImportMode } from '../../../shared/types'

export interface BackupPreviewDialogProps {
  open: boolean
  fileName: string
  preview: DataImportPreview
  importing?: boolean
  onCancel: () => void
  onConfirm: (mode: ImportMode) => void
}

/**
 * Preview & safety gate shown before importing a ViewFlux backup file.
 * Defaults to non-destructive Merge so existing library items are preserved
 * unless the user explicitly selects Replace all.
 */
export function BackupPreviewDialog({
  open,
  fileName,
  preview,
  importing = false,
  onCancel,
  onConfirm
}: BackupPreviewDialogProps): React.JSX.Element {
  const [mode, setMode] = useState<ImportMode>('merge')
  const stats = preview.stats

  return (
    <Dialog
      title="Import backup"
      open={open}
      onClose={onCancel}
      className="backup-preview-dialog"
    >
      <div className="backup-preview">
        <div className="backup-preview__file">
          <Icon name="folder" size={16} />
          <span className="backup-preview__filename">{fileName || 'ViewFlux backup'}</span>
          {preview.schemaVersion != null && (
            <span className="backup-preview__version">Schema v{preview.schemaVersion}</span>
          )}
        </div>

        {preview.valid && stats ? (
          <>
            <div className="backup-preview__stats">
              <div className="backup-preview__stat">
                <span className="backup-preview__stat-val">{stats.playlists}</span>
                <span className="backup-preview__stat-label">Playlists</span>
              </div>
              <div className="backup-preview__stat">
                <span className="backup-preview__stat-val">{stats.savedChannels}</span>
                <span className="backup-preview__stat-label">Channels</span>
              </div>
              <div className="backup-preview__stat">
                <span className="backup-preview__stat-val">{stats.history}</span>
                <span className="backup-preview__stat-label">History</span>
              </div>
              <div className="backup-preview__stat">
                <span className="backup-preview__stat-val">{stats.folders}</span>
                <span className="backup-preview__stat-label">Folders</span>
              </div>
            </div>

            <div className="backup-preview__modes" role="radiogroup" aria-label="Import mode">
              <button
                type="button"
                role="radio"
                aria-checked={mode === 'merge'}
                className={`backup-preview__mode${mode === 'merge' ? ' backup-preview__mode--active' : ''}`}
                onClick={() => setMode('merge')}
              >
                <span className="backup-preview__mode-title">Merge with existing (Recommended)</span>
                <span className="backup-preview__mode-hint">
                  Keep your current library and add missing items from this backup.
                </span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={mode === 'replace'}
                className={`backup-preview__mode backup-preview__mode--danger${mode === 'replace' ? ' backup-preview__mode--active' : ''}`}
                onClick={() => setMode('replace')}
              >
                <span className="backup-preview__mode-title">Replace all data</span>
                <span className="backup-preview__mode-hint">
                  Overwrite your existing library, history, and settings with this backup.
                </span>
              </button>
            </div>
          </>
        ) : (
          <div className="backup-preview__error" role="alert">
            <Icon name="info" size={18} />
            <span>{preview.error || 'This file is not a valid ViewFlux backup.'}</span>
          </div>
        )}
      </div>

      <div className="modal__actions">
        <button type="button" className="btn btn--text" disabled={importing} onClick={onCancel}>
          Cancel
        </button>
        {preview.valid && (
          <button
            type="button"
            className={`btn ${mode === 'replace' ? 'btn--danger' : 'btn--filled'}`}
            disabled={importing}
            onClick={() => onConfirm(mode)}
          >
            {importing ? 'Importing…' : mode === 'replace' ? 'Replace all & import' : 'Merge & import'}
          </button>
        )}
      </div>
    </Dialog>
  )
}
