import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import {
  DARK_TINTS,
  THEME_ACCENTS,
  contrastRatio,
  deriveCustomAccentVars,
  getWindowThemeColors,
  normalizeHexColor
} from '../src/shared/theme'

function parseTokenBlocks(css: string): Map<string, Record<string, string>> {
  const blocks = new Map<string, Record<string, string>>()
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const re = /([^{}]+)\{([^{}]+)\}/g
  let match: RegExpExecArray | null
  while ((match = re.exec(clean)) !== null) {
    const selector = match[1].trim()
    const body = match[2]
    const vars: Record<string, string> = blocks.get(selector) ?? {}
    const propRe = /(--[a-z0-9-]+)\s*:\s*([^;]+);/gi
    let pm: RegExpExecArray | null
    while ((pm = propRe.exec(body)) !== null) {
      vars[pm[1].trim()] = pm[2].trim()
    }
    blocks.set(selector, vars)
  }
  return blocks
}

function resolveVars(
  blocks: Map<string, Record<string, string>>,
  opts: {
    theme: 'dark' | 'neutral' | 'amoled' | 'light'
    tint: string
    accent: string
    highContrast: boolean
  }
): Record<string, string> {
  const out: Record<string, string> = {}
  const apply = (sel: string): void => {
    const b = blocks.get(sel)
    if (b) Object.assign(out, b)
  }
  apply(':root')
  if (opts.theme !== 'dark') apply(`:root[data-theme='${opts.theme}']`)
  if (opts.theme === 'dark' || opts.theme === 'amoled') {
    apply(`:root[data-theme='${opts.theme}'][data-tint='${opts.tint}']`)
  }
  if (opts.highContrast) {
    apply(`:root[data-contrast='high']`)
    if (opts.theme === 'light') apply(`:root[data-theme='light'][data-contrast='high']`)
  }
  if (opts.accent !== 'purple') {
    apply(`:root[data-accent='${opts.accent}']`)
    if (opts.theme === 'light') {
      apply(`:root[data-theme='light'][data-accent='${opts.accent}']`)
    }
  }
  return out
}

function isHex(val: string | undefined): val is string {
  return typeof val === 'string' && /^#[0-9a-f]{6}$/i.test(val)
}

test('theme contrast math and normalizeHexColor work accurately', () => {
  assert.equal(normalizeHexColor('#abc'), '#aabbcc')
  assert.equal(normalizeHexColor('  #123456 '), '#123456')
  assert.equal(normalizeHexColor('not-a-color', '#d0bcff'), '#d0bcff')
  assert.ok(contrastRatio('#ffffff', '#000000') > 20.9)
  assert.equal(Math.round(contrastRatio('#111111', '#111111') * 10) / 10, 1.0)
})

test('getWindowThemeColors returns readable symbol colors for all themes and tints', () => {
  const light = getWindowThemeColors('light', 'blue', true)
  assert.equal(light.resolvedTheme, 'light')
  assert.ok(contrastRatio(light.backgroundColor, light.symbolColor) >= 7)

  const amoled = getWindowThemeColors('amoled', 'plum', false)
  assert.equal(amoled.backgroundColor, '#000000')
  assert.ok(contrastRatio(amoled.backgroundColor, amoled.symbolColor) >= 7)

  const neutral = getWindowThemeColors('neutral', 'blue', false)
  assert.equal(neutral.resolvedTheme, 'neutral')
  assert.ok(contrastRatio(neutral.backgroundColor, neutral.symbolColor) >= 7)

  const sysLight = getWindowThemeColors('system', 'teal', false)
  assert.equal(sysLight.resolvedTheme, 'light')
  assert.equal(sysLight.themeSource, 'system')

  for (const tint of DARK_TINTS) {
    const c = getWindowThemeColors('dark', tint.id, true)
    assert.ok(
      contrastRatio(c.backgroundColor, c.symbolColor) >= 7,
      `window symbol contrast too low for tint=${tint.id}`
    )
  }
})

test('deriveCustomAccentVars guarantees WCAG AA contrast for extreme hex inputs', () => {
  const extremes = ['#000000', '#ffffff', '#ffff00', '#00ff00', '#ff0088', '#001133', '#808080', '#388bfd']
  for (const hex of extremes) {
    for (const isLight of [false, true]) {
      const vars = deriveCustomAccentVars(hex, isLight)
      const bgCheck = isLight ? '#e6ebf2' : '#283142'
      assert.ok(
        contrastRatio(vars['--primary'], bgCheck) >= 4.5,
        `${hex} isLight=${isLight}: primary ${vars['--primary']} vs ${bgCheck}`
      )
      assert.ok(
        contrastRatio(vars['--primary'], vars['--on-primary']) >= 4.5,
        `${hex} isLight=${isLight}: primary ${vars['--primary']} vs on-primary ${vars['--on-primary']}`
      )
      assert.ok(
        contrastRatio(vars['--primary-container'], vars['--on-primary-container']) >= 7.0,
        `${hex} isLight=${isLight}: container contrast`
      )
    }
  }
})

test('tokens.css passes WCAG AA across every theme, tint, accent, and contrast mode', () => {
  const css = readFileSync(
    resolve(process.cwd(), 'src/renderer/src/styles/tokens.css'),
    'utf8'
  )
  const blocks = parseTokenBlocks(css)

  const themes: ('dark' | 'neutral' | 'amoled' | 'light')[] = ['dark', 'neutral', 'amoled', 'light']
  const failures: string[] = []

  const check = (label: string, fg: string | undefined, bg: string | undefined, min: number): void => {
    if (!isHex(fg) || !isHex(bg)) return
    const ratio = contrastRatio(fg, bg)
    if (ratio < min) {
      failures.push(`${label}: ${fg} on ${bg} = ${ratio.toFixed(2)}:1 (< ${min}:1)`)
    }
  }

  for (const theme of themes) {
    const tints = theme === 'dark' || theme === 'amoled' ? DARK_TINTS.map((t) => t.id) : ['blue']
    for (const tint of tints) {
      for (const accent of THEME_ACCENTS) {
        for (const highContrast of [false, true]) {
          const v = resolveVars(blocks, { theme, tint, accent: accent.id, highContrast })
          const ctx = `${theme}/${tint}/${accent.id}${highContrast ? '/HC' : ''}`

          if (theme === 'amoled') {
            assert.equal(v['--bg'], '#000000', `${ctx} AMOLED bg must stay pure black`)
          }

          // Text hierarchy across surfaces
          for (const surf of ['--bg', '--surface', '--surface-1', '--surface-2', '--surface-3']) {
            check(`${ctx} on-surface/${surf}`, v['--on-surface'], v[surf], 7.0)
            check(`${ctx} on-surface-variant/${surf}`, v['--on-surface-variant'], v[surf], 4.5)
            check(`${ctx} on-surface-muted/${surf}`, v['--on-surface-muted'], v[surf], 4.5)
          }

          // Accent & semantic pairings
          check(`${ctx} primary/surface`, v['--primary'], v['--surface'], 4.5)
          check(`${ctx} on-primary/primary`, v['--on-primary'], v['--primary'], 4.5)
          check(`${ctx} on-primary-container`, v['--on-primary-container'], v['--primary-container'], 4.5)
          check(`${ctx} on-secondary-container`, v['--on-secondary-container'], v['--secondary-container'], 4.5)
          check(`${ctx} on-error-container`, v['--on-error-container'], v['--error-container'], 4.5)
          check(`${ctx} on-success-container`, v['--on-success-container'], v['--success-container'], 4.5)
          check(`${ctx} on-warning-container`, v['--on-warning-container'], v['--warning-container'], 4.5)

          // Console readability
          for (const tok of [
            '--console-text',
            '--console-text-strong',
            '--console-text-soft',
            '--console-muted',
            '--console-accent',
            '--console-warn',
            '--console-error',
            '--console-success',
            '--console-sub-shaka',
            '--console-sub-proxy',
            '--console-sub-manifest',
            '--console-sub-watchdog',
            '--console-sub-media',
            '--console-sub-recovery',
            '--console-sub-potoken'
          ]) {
            check(`${ctx} ${tok}/console-bg`, v[tok], v['--console-bg'], 4.5)
          }

          // Media live pill
          check(`${ctx} media-live`, v['--media-live-fg'], v['--media-live-bg'], 4.5)
        }
      }
    }
  }

  assert.equal(failures.length, 0, `WCAG contrast failures:\n${failures.slice(0, 20).join('\n')}`)
})

function collectCssFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...collectCssFiles(full))
    else if (entry.name.endsWith('.css') && entry.name !== 'tokens.css') out.push(full)
  }
  return out
}

test('stylesheets and PoTokenCard contain no stale hardcoded legacy colors', () => {
  const files = [
    ...collectCssFiles(resolve(process.cwd(), 'src/renderer/src/styles')),
    resolve(process.cwd(), 'src/renderer/src/components/settings/PoTokenCard.tsx')
  ]
  const banned = ['#0f0d13', '#ff3b30', '#388bfd', 'rgb(14 7 22', '#1e232d', '#64748b', '#22c55e', '#ef4444']
  for (const file of files) {
    const content = readFileSync(file, 'utf8').toLowerCase()
    for (const token of banned) {
      assert.equal(content.includes(token), false, `${file} still contains hardcoded ${token}`)
    }
  }
})
