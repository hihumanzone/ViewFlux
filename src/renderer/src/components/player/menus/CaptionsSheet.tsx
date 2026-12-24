import { useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '../../Icons'
import { Menu, MenuItem } from '../../Menu'
import { SubtitleStyleControls } from '../../SubtitleStyleControls'
import type { MenuKind, SubtitleStyle, TextTrack, TranslationLanguage } from '../types'

export interface CaptionsSheetProps {
  menu: MenuKind | null
  anchor: HTMLElement | null
  onClose: () => void
  isLive: boolean
  textTracks: TextTrack[]
  textVisible: boolean
  activeTextId: number | null
  onSelectCaption: (id: number | null) => void
  subtitleStyle: SubtitleStyle
  onSubtitleStyleChange: (style: SubtitleStyle) => void
  translationLanguages?: TranslationLanguage[]
  activeTranslationLang?: string | null
  onTranslateCaption?: (targetCode: string, targetName: string) => void
  captionsLoading?: boolean
}

export function CaptionsSheet({
  menu,
  anchor,
  onClose,
  isLive,
  textTracks,
  textVisible,
  activeTextId,
  onSelectCaption,
  subtitleStyle,
  onSubtitleStyleChange,
  translationLanguages,
  activeTranslationLang,
  onTranslateCaption,
  captionsLoading
}: CaptionsSheetProps): React.JSX.Element {
  const [submenu, setSubmenu] = useState<'main' | 'translate'>('main')
  const [translateSearch, setTranslateSearch] = useState('')
  const prevMenuRef = useRef<MenuKind | null>(menu)

  const nativeTracks = useMemo(
    () => textTracks.filter((t) => !t.label?.toLowerCase().includes('auto-translated')),
    [textTracks]
  )
  const canAutoTranslate = useMemo(
    () =>
      !isLive &&
      nativeTracks.length > 0 &&
      Boolean(translationLanguages && translationLanguages.length > 0),
    [isLive, nativeTracks.length, translationLanguages]
  )

  useEffect(() => {
    const prevMenu = prevMenuRef.current
    prevMenuRef.current = menu
    if (!canAutoTranslate || (menu !== null && menu !== 'captions') || (menu === 'captions' && prevMenu !== 'captions')) {
      setSubmenu('main')
      setTranslateSearch('')
    }
  }, [menu, canAutoTranslate])

  const filteredLanguages = useMemo(() => {
    if (!translationLanguages) return []
    const q = translateSearch.trim().toLowerCase()
    if (!q) return translationLanguages
    return translationLanguages.filter(
      (l) => l.name.toLowerCase().includes(q) || l.languageCode.toLowerCase().includes(q)
    )
  }, [translationLanguages, translateSearch])

  if (submenu === 'translate') {
    return (
      <Menu
        anchor={anchor}
        open={menu === 'captions'}
        onClose={onClose}
        align="end"
        gap={36}
        prefer="above"
        title="Auto-translate"
        className="menu--translate"
        checkable
        header={
          <>
            <MenuItem
              icon="chevronLeft"
              label="Back to Subtitles"
              onSelect={() => setSubmenu('main')}
            />
            <div className="menu__divider" />
            <div className="menu-search">
              <Icon name="search" size={16} className="menu-search__icon" />
              <input
                type="text"
                className="menu-search__input"
                placeholder="Search languages…"
                aria-label="Search languages"
                value={translateSearch}
                onChange={(e) => setTranslateSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && translateSearch) {
                    e.preventDefault()
                    e.stopPropagation()
                    setTranslateSearch('')
                    return
                  }
                  if (e.key === 'ArrowDown') {
                    const menuEl = e.currentTarget.closest('.menu')
                    const first = menuEl?.querySelector<HTMLElement>('[role="menuitem"], [role="menuitemradio"]')
                    if (first) {
                      e.preventDefault()
                      first.focus()
                    }
                    return
                  }
                  e.stopPropagation()
                }}
                autoFocus
              />
              {translateSearch && (
                <button
                  type="button"
                  className="menu-search__clear"
                  aria-label="Clear search"
                  onClick={() => setTranslateSearch('')}
                >
                  <Icon name="close" size={14} />
                </button>
              )}
            </div>
          </>
        }
      >
        {filteredLanguages.length === 0 ? (
          <div className="menu__item menu__item--empty">No matching languages</div>
        ) : (
          filteredLanguages.map((lang) => (
            <MenuItem
              key={lang.languageCode}
              label={lang.name}
              selected={activeTranslationLang === lang.languageCode}
              loading={captionsLoading && activeTranslationLang === lang.languageCode}
              onSelect={() => {
                onTranslateCaption?.(lang.languageCode, lang.name)
                setSubmenu('main')
              }}
            />
          ))
        )}
      </Menu>
    )
  }

  return (
    <Menu
      anchor={anchor}
      open={menu === 'captions'}
      onClose={onClose}
      align="end"
      gap={36}
      prefer="above"
      title="Subtitles"
      checkable
    >
      <MenuItem label="Off" selected={!textVisible} onSelect={() => onSelectCaption(null)} />
      {nativeTracks.length === 0 ? (
        <div className="menu__item menu__item--empty">No subtitles available</div>
      ) : (
        nativeTracks.map((track, index) => (
          <MenuItem
            key={track.id ?? `${track.language}-${track.label}-${index}`}
            label={track.label || track.language}
            selected={textVisible && activeTextId === track.id && !activeTranslationLang}
            loading={
              captionsLoading && textVisible && activeTextId === track.id && !activeTranslationLang
            }
            onSelect={() => onSelectCaption(track.id)}
          />
        ))
      )}
      {canAutoTranslate && (
        <MenuItem
          icon="translate"
          label="Auto-translate"
          hint={
            activeTranslationLang
              ? (translationLanguages?.find((l) => l.languageCode === activeTranslationLang)?.name ??
                activeTranslationLang)
              : undefined
          }
          selected={textVisible && Boolean(activeTranslationLang)}
          loading={captionsLoading && textVisible && Boolean(activeTranslationLang)}
          onSelect={() => setSubmenu('translate')}
        />
      )}
      <div className="menu__divider" />
      <div className="menu__title">Appearance</div>
      <SubtitleStyleControls
        style={subtitleStyle}
        onChange={onSubtitleStyleChange}
        showPreview={false}
      />
    </Menu>
  )
}
