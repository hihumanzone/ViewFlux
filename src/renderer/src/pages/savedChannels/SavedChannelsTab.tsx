import { useState } from 'react'
import { Icon } from '../../components/Icons'
import { InlineSearch } from '../../components/InlineSearch'
import { EmptyState } from '../../components/EmptyState'
import { ViewModeToggle } from '../../components/ViewModeToggle'
import { useBrokenImage } from '../../lib/useBrokenImage'
import { navigate } from '../../lib/router'
import { activationProps } from '../../lib/keyboard'
import type { ChannelFolder, SavedChannel } from '../../../../shared/types'

function SavedChannelAvatar({
  title,
  avatar
}: {
  title: string
  avatar?: string | null
}): React.JSX.Element {
  const { broken, onError } = useBrokenImage(avatar)
  return (
    <div className="saved-channel__avatar" aria-hidden="true">
      {avatar && !broken ? (
        <img src={avatar} alt="" referrerPolicy="no-referrer" onError={onError} />
      ) : (
        <span className="saved-channel__initial">{title.slice(0, 1).toUpperCase()}</span>
      )}
    </div>
  )
}

export interface SavedChannelsTabProps {
  savedChannels: SavedChannel[]
  channelFolders: ChannelFolder[]
  filteredChannels: SavedChannel[]
  selectedChannelsFolder: string | 'all'
  channelSearchQuery: string
  channelsViewMode: 'grid' | 'list'
  onSelectFolder: (id: string | 'all') => void
  onSearchChange: (q: string) => void
  onChangeViewMode: (v: 'grid' | 'list') => void
  onCreateFolder: (name: string) => Promise<void>
  onRenameFolder: (id: string, name: string) => Promise<void>
  onDeleteFolder: (id: string, name: string) => Promise<void>
  onToggleFavorite: (channelId: string) => void
  onEditChannel: (channel: SavedChannel) => void
}

export function SavedChannelsTab(props: SavedChannelsTabProps): React.JSX.Element {
  const {
    savedChannels,
    channelFolders,
    filteredChannels,
    selectedChannelsFolder,
    channelSearchQuery,
    channelsViewMode,
    onSelectFolder,
    onSearchChange,
    onChangeViewMode,
    onCreateFolder,
    onRenameFolder,
    onDeleteFolder,
    onToggleFavorite,
    onEditChannel
  } = props

  const [editingFolderId, setEditingFolderId] = useState<string | null>(null)
  const [editFolderName, setEditFolderName] = useState('')
  const [newFolderName, setNewFolderName] = useState('')
  const [creatingFolder, setCreatingFolder] = useState(false)

  const submitCreate = async (): Promise<void> => {
    const name = newFolderName.trim()
    if (!name) return
    await onCreateFolder(name)
    setNewFolderName('')
    setCreatingFolder(false)
  }

  const submitRename = async (id: string): Promise<void> => {
    const name = editFolderName.trim()
    if (!name) return
    await onRenameFolder(id, name)
    setEditingFolderId(null)
    setEditFolderName('')
  }

  return (
    <div key="tab-channels" className="stack animate-fade-up">
      <div className="folder-section">
        <h2 className="section-head__title">
          <Icon name="folder" size={16} />
          Folders
        </h2>

        <div className="folder-row">
          <button
            type="button"
            className={`folder-card${selectedChannelsFolder === 'all' ? ' folder-card--active' : ''}`}
            aria-pressed={selectedChannelsFolder === 'all'}
            onClick={() => onSelectFolder('all')}
          >
            <Icon name="queue" size={14} />
            <span className="folder-card__label">All Channels ({savedChannels.length})</span>
          </button>
          {channelFolders.map((f) => {
            const count = savedChannels.filter((c) => c.folderId === f.id).length
            const isSelected = selectedChannelsFolder === f.id
            return (
              <div
                className={`folder-card${isSelected ? ' folder-card--active' : ''}`}
                key={f.id}
              >
                {editingFolderId === f.id ? (
                  <div className="folder-card__edit">
                    <input
                      type="text"
                      className="input input--sm"
                      autoFocus
                      value={editFolderName}
                      onChange={(e) => setEditFolderName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void submitRename(f.id)
                        if (e.key === 'Escape') {
                          e.stopPropagation()
                          setEditingFolderId(null)
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="icon-btn icon-btn--sm"
                      title="Save name"
                      onClick={() => void submitRename(f.id)}
                    >
                      <Icon name="check" size={14} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn icon-btn--sm"
                      title="Cancel rename"
                      onClick={() => setEditingFolderId(null)}
                    >
                      <Icon name="close" size={14} />
                    </button>
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      className="folder-card__select"
                      aria-pressed={isSelected}
                      onClick={() => onSelectFolder(f.id)}
                    >
                      <Icon name="folder" size={14} />
                      {f.name} ({count})
                    </button>
                    <span className="folder-card__actions">
                      <button
                        type="button"
                        className="icon-btn icon-btn--sm folder-card__action"
                        title="Rename folder"
                        aria-label={`Rename folder ${f.name}`}
                        onClick={() => {
                          setEditingFolderId(f.id)
                          setEditFolderName(f.name)
                        }}
                      >
                        <Icon name="edit" size={13} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn icon-btn--sm folder-card__action folder-card__action--danger"
                        title="Delete folder"
                        aria-label={`Delete folder ${f.name}`}
                        onClick={() => void onDeleteFolder(f.id, f.name)}
                      >
                        <Icon name="delete" size={13} />
                      </button>
                    </span>
                  </>
                )}
              </div>
            )
          })}

          {!creatingFolder ? (
            <button
              type="button"
              className="btn btn--tonal btn--sm"
              onClick={() => setCreatingFolder(true)}
            >
              <Icon name="add" size={14} /> New Folder
            </button>
          ) : (
            <div className="folder-card__edit">
              <input
                type="text"
                className="input input--sm"
                placeholder="Folder name..."
                autoFocus
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void submitCreate()
                  if (e.key === 'Escape') {
                    e.stopPropagation()
                    setCreatingFolder(false)
                  }
                }}
              />
              <button
                type="button"
                className="btn btn--filled btn--sm"
                onClick={() => void submitCreate()}
                disabled={!newFolderName.trim()}
              >
                Create
              </button>
              <button
                type="button"
                className="btn btn--text btn--sm"
                onClick={() => {
                  setCreatingFolder(false)
                  setNewFolderName('')
                }}
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="toolbar-row">
        <InlineSearch
          value={channelSearchQuery}
          onChange={onSearchChange}
          placeholder="Search saved channels or labels..."
          ariaLabel="Search saved channels"
        />
        <ViewModeToggle value={channelsViewMode} onChange={onChangeViewMode} />
        <div className="toolbar-row__count">
          {filteredChannels.length} {filteredChannels.length === 1 ? 'channel' : 'channels'}
        </div>
      </div>

      {savedChannels.length === 0 ? (
        <EmptyState
          iconSize={32}
          icon="bookmark"
          title="No saved channels yet"
          message='When you visit a channel, click the "Bookmark channel" button to save and organize it here.'
        />
      ) : filteredChannels.length === 0 ? (
        <EmptyState
          iconSize={32}
          icon="search"
          title="No matching channels"
          message="No bookmarked channels match your search."
        />
      ) : (
        <div
          key={channelsViewMode}
          className={`saved-grid${channelsViewMode === 'list' ? ' saved-grid--list' : ''} animate-fade-up`}
        >
          {filteredChannels.map((channel) => {
            const folder = channelFolders.find((f) => f.id === channel.folderId)
            const openChannel = (): void => navigate(`#/channel/${encodeURIComponent(channel.channelId)}`)
            return (
              <div
                className="saved-channel"
                key={channel.channelId}
                title={`Open ${channel.title}`}
                onClick={openChannel}
                {...activationProps(openChannel)}
              >
                <SavedChannelAvatar title={channel.title} avatar={channel.avatar} />

                <div className="saved-channel__body">
                  <div className="saved-channel__name">{channel.title}</div>
                  {channel.handle && <div className="saved-channel__handle">{channel.handle}</div>}

                  <div className="saved-channel__tags">
                    {channel.isFavorite && (
                      <span className="tag tag--favorite" title="Favorite channel">
                        <Icon name="starFilled" size={12} />
                        Favorite
                      </span>
                    )}
                    {folder && (
                      <span className="tag tag--folder">
                        <Icon name="folder" size={12} />
                        {folder.name}
                      </span>
                    )}
                    {(channel.labels ?? []).map((l) => (
                      <span className="tag tag--label" key={l}>
                        <Icon name="label" size={12} />
                        {l}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="saved-channel__actions">
                  <button
                    type="button"
                    className={`icon-btn icon-btn--sm${channel.isFavorite ? ' icon-btn--active' : ''}`}
                    title={channel.isFavorite ? 'Remove from favorites' : 'Mark as favorite'}
                    aria-label={channel.isFavorite ? 'Remove from favorites' : 'Mark as favorite'}
                    onClick={(e) => {
                      e.stopPropagation()
                      onToggleFavorite(channel.channelId)
                    }}
                  >
                    <Icon name={channel.isFavorite ? 'starFilled' : 'star'} size={16} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn icon-btn--sm"
                    title="Edit bookmark folder and labels"
                    aria-label={`Edit bookmark for ${channel.title}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      onEditChannel(channel)
                    }}
                  >
                    <Icon name="edit" size={16} />
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
