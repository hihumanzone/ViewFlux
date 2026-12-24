/**
 * Shared theme registry, native window colors, and WCAG-safe custom accent
 * generator used by Electron main, renderer, and automated contrast tests.
 *
 * Kept pure (no DOM / Electron imports) so it runs identically in Node tests,
 * main process, and sandboxed Chromium renderer.
 */

export type ThemeId = 'dark' | 'neutral' | 'amoled' | 'light' | 'system'
export type ResolvedThemeId = 'dark' | 'neutral' | 'amoled' | 'light'
export type DarkTintId =
  | 'blue'
  | 'neutral'
  | 'indigo'
  | 'plum'
  | 'teal'
  | 'forest'
  | 'warm'
  | 'rose'

export interface ThemePresetMeta {
  id: ThemeId
  label: string
  description: string
  /** Preview swatch palette for Settings mini-cards. */
  previewBg: string
  previewSurface: string
  previewCard: string
  previewText: string
  previewBorder: string
}

export interface DarkTintMeta {
  id: DarkTintId
  label: string
  swatch: string
  /** Main window background used for zero-flash launch on Dark theme. */
  bg: string
  /** Elevated window titlebar symbol color (Windows WCO). */
  symbolColor: string
}

export interface AccentMeta {
  id: string
  label: string
  /** Primary swatch shown in Dark / Neutral / AMOLED themes. */
  color: string
  /** Primary swatch shown in Light theme (contrast-tuned >= 4.5:1). */
  lightColor: string
}

export const THEME_BOOT_STORAGE_KEY = 'viewflux:theme-boot'
export const DEFAULT_THEME: ThemeId = 'dark'
export const DEFAULT_DARK_TINT: DarkTintId = 'blue'
export const DEFAULT_ACCENT = 'purple'
export const DEFAULT_CUSTOM_ACCENT = '#d0bcff'

export const THEME_PRESETS: readonly ThemePresetMeta[] = [
  {
    id: 'dark',
    label: 'Dark Blue',
    description: 'Default dark theme with a tinted slate background.',
    previewBg: '#090b10',
    previewSurface: '#0f1217',
    previewCard: '#1b212d',
    previewText: '#f2f4f8',
    previewBorder: '#262e3d'
  },
  {
    id: 'neutral',
    label: 'Neutral Dark',
    description: 'Clean shades of gray with zero color tint.',
    previewBg: '#0e0e0e',
    previewSurface: '#151515',
    previewCard: '#222222',
    previewText: '#f2f2f2',
    previewBorder: '#303030'
  },
  {
    id: 'amoled',
    label: 'AMOLED',
    description: 'True pure black backgrounds for OLED displays.',
    previewBg: '#000000',
    previewSurface: '#09090b',
    previewCard: '#141418',
    previewText: '#f5f5f7',
    previewBorder: '#26262c'
  },
  {
    id: 'light',
    label: 'Light',
    description: 'Crisp, high-readability daylight interface.',
    previewBg: '#f3f5f9',
    previewSurface: '#ffffff',
    previewCard: '#e7ebf2',
    previewText: '#11151d',
    previewBorder: '#d2dae6'
  },
  {
    id: 'system',
    label: 'System',
    description: 'Automatically follows your OS light or dark mode.',
    previewBg: '#121620',
    previewSurface: '#1a202c',
    previewCard: '#f4f6fa',
    previewText: '#d0bcff',
    previewBorder: '#3a4559'
  }
]

export const DARK_TINTS: readonly DarkTintMeta[] = [
  { id: 'blue', label: 'Blue', swatch: '#1d2738', bg: '#090b10', symbolColor: '#c0cad8' },
  { id: 'neutral', label: 'Neutral', swatch: '#292929', bg: '#0e0e0e', symbolColor: '#cfcfcf' },
  { id: 'indigo', label: 'Indigo', swatch: '#22233d', bg: '#090a13', symbolColor: '#c5c7de' },
  { id: 'plum', label: 'Plum', swatch: '#2d1f3a', bg: '#0e0914', symbolColor: '#d0c2dc' },
  { id: 'teal', label: 'Teal', swatch: '#162d31', bg: '#070f11', symbolColor: '#bdd1d4' },
  { id: 'forest', label: 'Forest', swatch: '#192c21', bg: '#080e0a', symbolColor: '#c0d1c5' },
  { id: 'warm', label: 'Warm', swatch: '#2e261f', bg: '#100c09', symbolColor: '#d6cbc1' },
  { id: 'rose', label: 'Rose', swatch: '#311f28', bg: '#11090d', symbolColor: '#d8c2cd' }
]

export const THEME_ACCENTS: readonly AccentMeta[] = [
  { id: 'purple', label: 'Purple', color: '#d0bcff', lightColor: '#5f43a6' },
  { id: 'coral', label: 'Coral', color: '#ffa39e', lightColor: '#b33834' },
  { id: 'blue', label: 'Blue', color: '#a8c8ff', lightColor: '#1f5bbf' },
  { id: 'teal', label: 'Teal', color: '#7ad0d0', lightColor: '#006a6a' },
  { id: 'green', label: 'Green', color: '#9fd77a', lightColor: '#36691e' },
  { id: 'amber', label: 'Amber', color: '#f5c26b', lightColor: '#8c5600' },
  { id: 'pink', label: 'Pink', color: '#ffb1c8', lightColor: '#a62657' },
  { id: 'red', label: 'Red', color: '#ffb4ab', lightColor: '#b3261e' }
]

export const VALID_THEME_IDS = new Set<string>(THEME_PRESETS.map((t) => t.id))
export const VALID_DARK_TINT_IDS = new Set<string>(DARK_TINTS.map((t) => t.id))
export const VALID_ACCENT_IDS = new Set<string>([...THEME_ACCENTS.map((a) => a.id), 'custom'])

export function normalizeThemeId(raw: unknown): ThemeId {
  return typeof raw === 'string' && VALID_THEME_IDS.has(raw) ? (raw as ThemeId) : DEFAULT_THEME
}

export function normalizeDarkTintId(raw: unknown): DarkTintId {
  return typeof raw === 'string' && VALID_DARK_TINT_IDS.has(raw)
    ? (raw as DarkTintId)
    : DEFAULT_DARK_TINT
}

export function normalizeAccentId(raw: unknown): string {
  return typeof raw === 'string' && VALID_ACCENT_IDS.has(raw) ? raw : DEFAULT_ACCENT
}

export function normalizeHexColor(raw: unknown, fallback = DEFAULT_CUSTOM_ACCENT): string {
  if (typeof raw !== 'string') return fallback
  const trimmed = raw.trim()
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toLowerCase()
  const short = /^#([0-9a-fA-F]{3})$/.exec(trimmed)
  if (short) {
    const [r, g, b] = short[1].split('')
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase()
  }
  return fallback
}

export function resolveTheme(theme: ThemeId, systemIsDark: boolean): ResolvedThemeId {
  if (theme === 'system') return systemIsDark ? 'dark' : 'light'
  return theme
}

export interface WindowThemeColors {
  resolvedTheme: ResolvedThemeId
  themeSource: 'system' | 'light' | 'dark'
  backgroundColor: string
  overlayColor: string
  symbolColor: string
}

export function getWindowThemeColors(
  theme: ThemeId,
  darkTint: DarkTintId,
  systemIsDark: boolean
): WindowThemeColors {
  const resolved = resolveTheme(theme, systemIsDark)
  const themeSource: WindowThemeColors['themeSource'] =
    theme === 'system' ? 'system' : resolved === 'light' ? 'light' : 'dark'

  if (resolved === 'light') {
    return {
      resolvedTheme: 'light',
      themeSource,
      backgroundColor: '#f3f5f9',
      overlayColor: 'rgba(0, 0, 0, 0)',
      symbolColor: '#1f2937'
    }
  }
  if (resolved === 'amoled') {
    return {
      resolvedTheme: 'amoled',
      themeSource,
      backgroundColor: '#000000',
      overlayColor: 'rgba(0, 0, 0, 0)',
      symbolColor: '#d0d3db'
    }
  }
  if (resolved === 'neutral') {
    return {
      resolvedTheme: 'neutral',
      themeSource,
      backgroundColor: '#0e0e0e',
      overlayColor: 'rgba(0, 0, 0, 0)',
      symbolColor: '#cfcfcf'
    }
  }
  const tintMeta = DARK_TINTS.find((t) => t.id === darkTint) ?? DARK_TINTS[0]
  return {
    resolvedTheme: 'dark',
    themeSource,
    backgroundColor: tintMeta.bg,
    overlayColor: 'rgba(0, 0, 0, 0)',
    symbolColor: tintMeta.symbolColor
  }
}

/* ---- Pure WCAG 2.1 Color & Contrast Math ---- */

function hexToRgb(hex: string): [number, number, number] {
  const clean = normalizeHexColor(hex, '#888888').slice(1)
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16)
  ]
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number): string =>
    Math.max(0, Math.min(255, Math.round(n)))
      .toString(16)
      .padStart(2, '0')
  return `#${clamp(r)}${clamp(g)}${clamp(b)}`
}

function channelToLinear(c: number): number {
  const s = c / 255
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}

export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex)
  return (
    0.2126 * channelToLinear(r) +
    0.7152 * channelToLinear(g) +
    0.0722 * channelToLinear(b)
  )
}

export function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA)
  const l2 = relativeLuminance(hexB)
  const lighter = Math.max(l1, l2)
  const darker = Math.min(l1, l2)
  return (lighter + 0.05) / (darker + 0.05)
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h = 0
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0)
  else if (max === gn) h = (bn - rn) / d + 2
  else h = (rn - gn) / d + 4
  return [h * 60, s, l]
}

function hslToHex(h: number, s: number, l: number): string {
  const hue = ((h % 360) + 360) % 360
  const sat = Math.max(0, Math.min(1, s))
  const lig = Math.max(0, Math.min(1, l))
  const c = (1 - Math.abs(2 * lig - 1)) * sat
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1))
  const m = lig - c / 2
  let r = 0
  let g = 0
  let b = 0
  if (hue < 60) [r, g, b] = [c, x, 0]
  else if (hue < 120) [r, g, b] = [x, c, 0]
  else if (hue < 180) [r, g, b] = [0, c, x]
  else if (hue < 240) [r, g, b] = [0, x, c]
  else if (hue < 300) [r, g, b] = [x, 0, c]
  else [r, g, b] = [c, 0, x]
  return rgbToHex((r + m) * 255, (g + m) * 255, (b + m) * 255)
}

function pickHighContrastInk(bgHex: string, darkInk: string, lightInk: string): string {
  return contrastRatio(bgHex, lightInk) >= contrastRatio(bgHex, darkInk) ? lightInk : darkInk
}

/**
 * Generates a full set of WCAG-safe CSS custom properties for any user-chosen
 * custom accent hex color in either Dark or Light mode.
 */
export function deriveCustomAccentVars(
  rawHex: string,
  isLight: boolean
): Record<string, string> {
  const hex = normalizeHexColor(rawHex)
  const [r, g, b] = hexToRgb(hex)
  const [h, rawS, rawL] = rgbToHsl(r, g, b)
  // Keep desaturated grays neutral, gently tame ultra-neon chroma for comfort.
  const s = rawS < 0.08 ? rawS : Math.min(rawS, isLight ? 0.78 : 0.85)

  let primary: string
  let onPrimary: string
  let primaryContainer: string
  let onPrimaryContainer: string
  let secondaryContainer: string
  let onSecondaryContainer: string
  let inversePrimary: string

  if (isLight) {
    // Ensure primary hits >= 4.5:1 against both white (#ffffff) and --surface-2 (#e6ebf2).
    let l = Math.min(rawL, 0.45)
    primary = hslToHex(h, s, l)
    while (l > 0.1 && contrastRatio(primary, '#e6ebf2') < 4.5) {
      l -= 0.02
      primary = hslToHex(h, s, l)
    }
    onPrimary = pickHighContrastInk(primary, '#0f131a', '#ffffff')
    primaryContainer = hslToHex(h, Math.min(s, 0.65), 0.9)
    onPrimaryContainer = hslToHex(h, Math.min(s, 0.8), 0.18)
    let guard = 0
    while (contrastRatio(onPrimaryContainer, primaryContainer) < 7.0 && guard++ < 20) {
      const [cr, cg, cb] = hexToRgb(onPrimaryContainer)
      const [ch, cs, cl] = rgbToHsl(cr, cg, cb)
      if (cl > 0.04) {
        onPrimaryContainer = hslToHex(ch, cs, cl - 0.03)
      } else {
        const [br, bg, bb] = hexToRgb(primaryContainer)
        const [bh, bs, bl] = rgbToHsl(br, bg, bb)
        primaryContainer = hslToHex(bh, bs, Math.min(0.97, bl + 0.02))
      }
    }
    secondaryContainer = hslToHex(h, Math.min(s * 0.45, 0.32), 0.91)
    onSecondaryContainer = hslToHex(h, Math.min(s * 0.55, 0.38), 0.2)
    inversePrimary = hslToHex(h, Math.min(s, 0.8), 0.78)
  } else {
    // Ensure primary hits >= 4.5:1 against elevated dark surface (#283142) as well as #000000.
    let l = Math.max(rawL, 0.72)
    primary = hslToHex(h, s, l)
    while (l < 0.95 && contrastRatio(primary, '#283142') < 4.5) {
      l += 0.02
      primary = hslToHex(h, s, l)
    }
    const darkInk = hslToHex(h, Math.min(s, 0.65), 0.14)
    onPrimary = pickHighContrastInk(primary, darkInk, '#ffffff')
    if (contrastRatio(primary, onPrimary) < 4.5) {
      onPrimary = pickHighContrastInk(primary, '#0a0a0c', '#ffffff')
    }
    let containerL = 0.28
    primaryContainer = hslToHex(h, Math.min(s, 0.58), containerL)
    onPrimaryContainer = hslToHex(h, Math.min(s, 0.75), 0.92)
    let guard = 0
    while (contrastRatio(onPrimaryContainer, primaryContainer) < 7.0 && guard++ < 20) {
      const [cr, cg, cb] = hexToRgb(onPrimaryContainer)
      const [ch, cs, cl] = rgbToHsl(cr, cg, cb)
      if (cl < 0.97) {
        onPrimaryContainer = hslToHex(ch, cs, Math.min(0.98, cl + 0.02))
      } else if (containerL > 0.08) {
        containerL -= 0.03
        primaryContainer = hslToHex(h, Math.min(s, 0.58), containerL)
      } else {
        break
      }
    }
    secondaryContainer = hslToHex(h, Math.min(s * 0.45, 0.28), 0.24)
    onSecondaryContainer = hslToHex(h, Math.min(s * 0.35, 0.25), 0.9)
    inversePrimary = hslToHex(h, Math.min(s, 0.72), 0.38)
  }

  const [pr, pg, pb] = hexToRgb(primary)
  const glowAlpha = isLight ? 0.22 : 0.3
  const primaryFixed = isLight ? primaryContainer : onPrimaryContainer
  const primaryFixedDim = isLight ? hslToHex(h, Math.min(s, 0.68), 0.8) : primary
  const onPrimaryFixed = isLight ? onPrimaryContainer : hslToHex(h, Math.min(s, 0.72), 0.14)
  const onPrimaryFixedVariant = isLight ? primary : primaryContainer

  return {
    '--primary': primary,
    '--on-primary': onPrimary,
    '--primary-container': primaryContainer,
    '--on-primary-container': onPrimaryContainer,
    '--primary-fixed': primaryFixed,
    '--primary-fixed-dim': primaryFixedDim,
    '--on-primary-fixed': onPrimaryFixed,
    '--on-primary-fixed-variant': onPrimaryFixedVariant,
    '--primary-glow': `rgb(${pr} ${pg} ${pb} / ${glowAlpha})`,
    '--secondary-container': secondaryContainer,
    '--on-secondary-container': onSecondaryContainer,
    '--inverse-primary': inversePrimary
  }
}

export const CUSTOM_ACCENT_VAR_KEYS = [
  '--primary',
  '--on-primary',
  '--primary-container',
  '--on-primary-container',
  '--primary-fixed',
  '--primary-fixed-dim',
  '--on-primary-fixed',
  '--on-primary-fixed-variant',
  '--primary-glow',
  '--secondary-container',
  '--on-secondary-container',
  '--inverse-primary'
] as const
