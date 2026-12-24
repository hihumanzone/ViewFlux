/**
 * Safely coerces plain strings, numbers, or InnerTube Text/Run objects into a string
 * so raw objects never reach React children or string methods.
 */
export function safeText(value: unknown, depth = 0): string {
  if (value == null || depth > 4) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : ''
  if (typeof value === 'object') {
    const v = value as Record<string, unknown>
    if (typeof v.text === 'string') return v.text
    if (v.text && typeof v.text === 'object') return safeText(v.text, depth + 1)
    if (Array.isArray(v.runs)) {
      return v.runs
        .map((r) => (r && typeof r === 'object' ? safeText((r as Record<string, unknown>).text ?? r, depth + 1) : safeText(r, depth + 1)))
        .join('')
    }
    if (typeof v.simpleText === 'string') return v.simpleText
    if (typeof v.toString === 'function' && v.toString !== Object.prototype.toString) {
      try {
        const out = String(v)
        if (out && out !== '[object Object]') return out
      } catch {
        return ''
      }
    }
  }
  return ''
}

const AGO_REGEX =
  /(\d+)\s*(years?|yrs?|y|months?|mo|weeks?|w|days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\s+ago\b/i

const AGO_DAYS_MULTIPLIER: Record<string, number> = {
  y: 365, yr: 365, yrs: 365, year: 365, years: 365,
  mo: 30, month: 30, months: 30,
  w: 7, week: 7, weeks: 7,
  d: 1, day: 1, days: 1,
  h: 1 / 24, hr: 1 / 24, hrs: 1 / 24, hour: 1 / 24, hours: 1 / 24,
  m: 1 / 1440, min: 1 / 1440, mins: 1 / 1440, minute: 1 / 1440, minutes: 1 / 1440,
  s: 1 / 86400, sec: 1 / 86400, secs: 1 / 86400, second: 1 / 86400, seconds: 1 / 86400
}

/** Parses relative dates ("5d ago", "2mo ago", "13 years ago") into days. */
export function parseAgoDays(raw: string | null | undefined): number | null {
  if (!raw) return null
  const m = AGO_REGEX.exec(raw)
  if (!m) return null
  const n = Number.parseInt(m[1], 10)
  const unit = m[2].toLowerCase()
  return n * (AGO_DAYS_MULTIPLIER[unit] ?? 1)
}

