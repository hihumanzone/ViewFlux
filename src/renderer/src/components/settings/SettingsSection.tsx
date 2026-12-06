import type { ReactNode } from 'react'
import { Icon, type IconName } from '../Icons'

export function SettingRow({
  icon,
  label,
  hint,
  disabled = false,
  children
}: {
  icon?: IconName
  label: string
  hint?: string
  disabled?: boolean
  children?: ReactNode
}): React.JSX.Element {
  return (
    <div className={`setting${disabled ? ' setting--disabled' : ''}`} aria-disabled={disabled || undefined}>
      <div className="setting__text">
        <div className="setting__label">
          {icon && (
            <span className="setting__icon">
              <Icon name={icon} size={20} />
            </span>
          )}
          {label}
        </div>
        {hint && <div className="setting__hint">{hint}</div>}
      </div>
      {children && <div className="setting__control">{children}</div>}
    </div>
  )
}

export function SettingsCard({
  icon,
  title,
  subtitle,
  children
}: {
  icon: IconName
  title: string
  subtitle: string
  children: ReactNode
}): React.JSX.Element {
  return (
    <section className="settings-card">
      <div className="settings-card__header">
        <div className="settings-card__icon-badge">
          <Icon name={icon} size={20} />
        </div>
        <div className="settings-card__titles">
          <div className="settings-card__title">{title}</div>
          <div className="settings-card__subtitle">{subtitle}</div>
        </div>
      </div>
      {children}
    </section>
  )
}
