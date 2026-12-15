// Appearance, typography and editor settings from the shell (CONTRACT.md phase 3:
// `mdv.applySettings`). Kit-free so the jsdom tests can bundle it.
//
// The settings become one managed <style> element of custom properties that
// override theme.css's tokens. Nothing here touches the document: colours,
// fonts and flags are display only, so applying settings can never make a
// document dirty or change what getText() returns.
//
// Colours are screen only. Print (PDF) keeps theme.css's light defaults, like
// the HTML export. Typography applies to screen and print.

import themeCss from './theme.css?raw'

export interface Palette {
  background: string
  text: string
  secondaryText: string
  accent: string
  heading: string
  codeBackground: string
  codeText: string
  quoteRule: string
  tableHeaderBackground: string
  selection: string
}

export type Appearance = 'system' | 'light' | 'dark'
export type HeadingScale = 'compact' | 'normal' | 'large'

export interface Settings {
  theme: { light: Palette; dark: Palette }
  appearance: Appearance
  typography: {
    bodyFont: string
    headingFont: string
    monoFont: string
    sizePt: number
    lineHeight: number
    paragraphSpacing: number
    measurePx: number | null
    headingScale: HeadingScale
  }
  editor: { spellcheck: boolean; typewriter: boolean; focusMode: boolean }
}

export const PALETTE_KEYS: ReadonlyArray<keyof Palette> = [
  'background', 'text', 'secondaryText', 'accent', 'heading',
  'codeBackground', 'codeText', 'quoteRule', 'tableHeaderBackground', 'selection',
]

// ---------------------------------------------------------------------------
// theme.css tokens

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

/** Custom properties declared in the `{ }` block that starts at `open`. */
function blockTokens(css: string, open: number): Map<string, string> {
  const tokens = new Map<string, string>()
  if (open < 0) return tokens
  const close = css.indexOf('}', open)
  for (const m of css.slice(open + 1, close).matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) tokens.set(m[1]!, m[2]!.trim())
  return tokens
}

let cachedTokens: { light: Map<string, string>; dark: Map<string, string> } | null = null

/** theme.css's light tokens (first `:root`) and its full dark set (light overlaid by the dark `:root`). */
export function themeTokens(): { light: Map<string, string>; dark: Map<string, string> } {
  if (cachedTokens) return cachedTokens
  const css = stripComments(themeCss)
  const lightStart = css.search(/(^|\n):root\s*\{/)
  const light = blockTokens(css, lightStart < 0 ? -1 : css.indexOf('{', lightStart))
  const media = css.search(/@media[^{]*prefers-color-scheme:\s*dark[^{]*\{/)
  const darkRoot = media < 0 ? -1 : css.indexOf(':root', media)
  const dark = new Map([...light, ...blockTokens(css, darkRoot < 0 ? -1 : css.indexOf('{', darkRoot))])
  cachedTokens = { light, dark }
  return cachedTokens
}

/** Palette field -> the theme.css token that holds its built-in value. */
const PRIMARY: Record<keyof Palette, string> = {
  background: '--mdv-bg',
  text: '--mdv-text',
  secondaryText: '--mdv-text-2',
  accent: '--mdv-accent',
  heading: '--mdv-accent-ink',
  codeBackground: '--mdv-pre-bg',
  codeText: '--mdv-code-text',
  quoteRule: '--mdv-accent-rule',
  tableHeaderBackground: '--mdv-th-bg',
  selection: '--mdv-selection',
}

/** The built-in palettes: exactly today's look (CONTRACT.md lists them for the shell). */
export function defaultPalette(mode: 'light' | 'dark'): Palette {
  const tokens = themeTokens()[mode]
  const out = {} as Palette
  for (const key of PALETTE_KEYS) out[key] = tokens.get(PRIMARY[key]) ?? ''
  return out
}

export const DEFAULT_TYPOGRAPHY: Settings['typography'] = {
  bodyFont: '-apple-system',
  headingFont: '-apple-system',
  monoFont: 'ui-monospace',
  sizePt: 16,
  lineHeight: 1.65,
  paragraphSpacing: 0.55,
  measurePx: 760,
  headingScale: 'normal',
}

export const DEFAULT_EDITOR: Settings['editor'] = { spellcheck: true, typewriter: false, focusMode: false }

// ---------------------------------------------------------------------------
// Validation (the values end up inside a <style> element)

/** A CSS colour string, or null when it could break out of a declaration. */
export function safeColor(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const v = value.trim()
  if (!v || v.length > 64) return null
  if (/^#[0-9a-f]{3,8}$/i.test(v)) return v
  if (/^(rgb|rgba|hsl|hsla|color|oklch|oklab|lab|lch)\([\d\s.,%/+a-z-]*\)$/i.test(v) && !/[;{}<>"'\\]/.test(v)) return v
  if (/^[a-z]{3,30}$/i.test(v)) return v
  return null
}

const GENERIC_FAMILIES = new Set([
  '-apple-system', 'blinkmacsystemfont', 'system-ui', 'ui-sans-serif', 'ui-serif', 'ui-monospace', 'ui-rounded',
  'serif', 'sans-serif', 'monospace', 'cursive', 'fantasy',
])

/** One family name as a CSS value: keywords bare, anything else quoted; null when empty or unsafe. */
export function fontFamily(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const name = value.trim()
  if (!name || name.length > 100 || /[;{}<>"'\\\u0000-\u001f\u007f-\u009f]/.test(name)) return null
  if (GENERIC_FAMILIES.has(name.toLowerCase())) return name
  return `"${name}"`
}

function num(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number.NaN
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

function samePaletteValue(a: string, b: string): boolean {
  return a.replace(/\s+/g, '').toLowerCase() === b.replace(/\s+/g, '').toLowerCase()
}

// ---------------------------------------------------------------------------
// CSS generation

const FONT_STACKS = {
  text: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Helvetica Neue', sans-serif",
  display: "-apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Helvetica Neue', sans-serif",
  code: "ui-monospace, 'SF Mono', Menlo, Monaco, monospace",
}

const HEADING_SCALES: Record<HeadingScale, [string, string, string, string]> = {
  compact: ['1.7em', '1.4em', '1.2em', '1.08em'],
  normal: ['2.05em', '1.6em', '1.3em', '1.15em'],
  large: ['2.45em', '1.85em', '1.45em', '1.22em'],
}

/**
 * Every theme token for one mode: the built-in set, with the palette on top.
 * A palette field that differs from the built-in one also drives the tokens
 * derived from it (panels, rules, hover, muted text), so a Sepia or Night
 * theme never shows the default's white panels.
 */
export function modeTokens(slot: 'light' | 'dark', palette: Partial<Palette> | undefined): Map<string, string> {
  // A dark palette may arrive in the light slot (or the other way round): the
  // built-in set it is laid over (syntax colours, wikilinks, warnings, find
  // highlights, shadows) follows the background's lightness, not the slot.
  const lum = luminance(safeColor(palette?.background) ?? '')
  const mode = lum === null ? slot : lum < 0.2 ? 'dark' : 'light'
  const tokens = new Map(themeTokens()[mode])
  const base = defaultPalette(mode)
  const p = {} as Palette
  const changed = new Set<keyof Palette>()
  for (const key of PALETTE_KEYS) {
    const value = safeColor(palette?.[key]) ?? base[key]
    p[key] = value
    if (!samePaletteValue(value, base[key])) changed.add(key)
  }
  for (const key of PALETTE_KEYS) tokens.set(PRIMARY[key], p[key])
  if (changed.has('background') || changed.has('text')) {
    tokens.set('--mdv-bg-raised', `color-mix(in srgb, ${p.background} ${mode === 'dark' ? 92 : 100}%, ${p.text})`)
    tokens.set('--mdv-bg-sunken', `color-mix(in srgb, ${p.background} 95%, ${p.text})`)
    tokens.set('--mdv-line-color', `color-mix(in srgb, ${p.text} 13%, transparent)`)
    tokens.set('--mdv-line-strong', `color-mix(in srgb, ${p.text} 22%, transparent)`)
    tokens.set('--mdv-hover', `color-mix(in srgb, ${p.text} 7%, transparent)`)
    tokens.set('--mdv-warn-bg', `color-mix(in srgb, ${p.background} 88%, #d9a400)`)
    tokens.set('--mdv-warn-line', `color-mix(in srgb, ${p.background} 65%, #d9a400)`)
  }
  if (changed.has('secondaryText') || changed.has('background')) {
    tokens.set('--mdv-text-3', p.secondaryText)
    tokens.set('--mdv-quote-text', p.secondaryText)
  }
  if (changed.has('heading')) tokens.set('--mdv-accent-ink-2', p.heading)
  if (changed.has('accent')) tokens.set('--mdv-accent-tint', `color-mix(in srgb, ${p.accent} 9%, transparent)`)
  if (changed.has('codeBackground')) tokens.set('--mdv-code-bg', p.codeBackground)
  if (changed.has('background') || changed.has('text') || changed.has('codeBackground')) {
    // Syntax colours keep their hue, pulled toward the text colour just far
    // enough (from a quarter of the way up) to reach 4.5:1 on the code
    // background. Colours the page cannot parse fall back to a fixed mix.
    const codeBg = parseRgba(p.codeBackground)
    const pageBg = parseRgba(p.background)
    const text = parseRgba(p.text)
    const surface = codeBg && pageBg ? over(codeBg, over(pageBg, [255, 255, 255, 1])) : null
    for (const k of ['--mdv-syn-keyword', '--mdv-syn-string', '--mdv-syn-number', '--mdv-syn-function', '--mdv-syn-type', '--mdv-syn-property', '--mdv-syn-comment']) {
      const start = k === '--mdv-syn-comment' ? p.secondaryText : tokens.get(k)!
      const from = parseRgba(start)
      if (!from || !text || !surface) {
        tokens.set(k, k === '--mdv-syn-comment' ? p.secondaryText : `color-mix(in srgb, ${start} 72%, ${p.text})`)
        continue
      }
      let weight = k === '--mdv-syn-comment' ? 0 : 0.28
      let mixed = mix(from, text, weight)
      while (contrast(mixed, surface) < 4.5 && weight < 1) {
        weight = Math.min(1, weight + 0.04)
        mixed = mix(from, text, weight)
      }
      tokens.set(k, toHex(mixed))
    }
  }
  return tokens
}

type Rgba = [number, number, number, number]

/** `#hex` (3, 4, 6, 8 digits) or `rgb()`/`rgba()` as [r, g, b, a]; null for other syntaxes. */
export function parseRgba(color: string): Rgba | null {
  const value = color.trim()
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(value)
  if (hex) {
    const h = hex[1]!.length <= 4 ? hex[1]!.replace(/./g, (c) => c + c) : hex[1]!
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number]
    return [r, g, b, h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1]
  }
  const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/i.exec(value)
  if (!m) return null
  const alpha = m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : Number(m[4])
  const out: Rgba = [Number(m[1]), Number(m[2]), Number(m[3]), alpha]
  return out.every((v) => Number.isFinite(v)) ? out : null
}

/** `top` composited over an opaque `bottom`. */
function over(top: Rgba, bottom: Rgba): Rgba {
  const a = Math.max(0, Math.min(1, top[3]))
  return [0, 1, 2].map((i) => top[i]! * a + bottom[i]! * (1 - a)).concat(1) as Rgba
}

/** sRGB mix: `weight` of `b` into `a` (opaque result). */
function mix(a: Rgba, b: Rgba, weight: number): Rgba {
  return [0, 1, 2].map((i) => a[i]! * (1 - weight) + b[i]! * weight).concat(1) as Rgba
}

function toHex(c: Rgba): string {
  return '#' + [0, 1, 2].map((i) => Math.round(Math.max(0, Math.min(255, c[i]!))).toString(16).padStart(2, '0')).join('')
}

/** WCAG contrast ratio of two opaque colours. */
export function contrast(a: Rgba, b: Rgba): number {
  const la = luminance(toHex(a))!
  const lb = luminance(toHex(b))!
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

/** WCAG relative luminance of a #hex or rgb()/rgba() colour (alpha ignored); null for other syntaxes. */
export function luminance(color: string): number | null {
  let rgb: number[] | null = null
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(color.trim())
  if (hex) {
    const h = hex[1]!.length <= 4 ? hex[1]!.replace(/./g, (c) => c + c) : hex[1]!
    rgb = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16))
  } else {
    const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(color.trim())
    if (m) rgb = [m[1], m[2], m[3]].map(Number)
  }
  if (!rgb || rgb.some((v) => !Number.isFinite(v))) return null
  const [r, g, b] = rgb.map((v) => {
    const c = Math.min(255, v) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function declarations(tokens: Map<string, string>, indent: string): string {
  return Array.from(tokens, ([k, v]) => `${indent}${k}: ${v};`).join('\n')
}

/** The managed stylesheet for `settings` (empty string = theme.css defaults). */
export function settingsCss(input: unknown): string {
  const s = (input && typeof input === 'object' ? input : {}) as Partial<Settings>
  const appearance: Appearance = s.appearance === 'light' || s.appearance === 'dark' ? s.appearance : 'system'
  const light = modeTokens('light', s.theme?.light)
  const dark = modeTokens('dark', s.theme?.dark)
  const out: string[] = []

  // Colours: `html:root` outranks theme.css's `:root`, including its dark media block.
  if (appearance === 'system') {
    out.push(`@media screen {\n  html:root {\n${declarations(light, '    ')}\n  }\n}`)
    out.push(`@media screen and (prefers-color-scheme: dark) {\n  html:root {\n${declarations(dark, '    ')}\n  }\n}`)
  } else {
    const tokens = appearance === 'dark' ? dark : light
    out.push(`@media screen {\n  html:root {\n    color-scheme: ${appearance};\n${declarations(tokens, '    ')}\n  }\n}`)
  }

  const t = { ...DEFAULT_TYPOGRAPHY, ...(s.typography ?? {}) }
  const body = fontFamily(t.bodyFont)
  const heading = fontFamily(t.headingFont)
  const mono = fontFamily(t.monoFont)
  const size = num(t.sizePt, 9, 40, DEFAULT_TYPOGRAPHY.sizePt)
  const line = num(t.lineHeight, 1, 3, DEFAULT_TYPOGRAPHY.lineHeight)
  // em; a value above 3 is read as px (a shell may send points).
  const rawSpacing = num(t.paragraphSpacing, 0, 64, DEFAULT_TYPOGRAPHY.paragraphSpacing)
  const spacing = rawSpacing > 3 ? `${rawSpacing}px` : `${rawSpacing}em`
  const measure = t.measurePx === null ? 'calc(100vw - 2 * var(--mdv-gutter))' : `${num(t.measurePx, 320, 4000, 760)}px`
  const scale = HEADING_SCALES[t.headingScale as HeadingScale] ?? HEADING_SCALES.normal
  const typo = new Map<string, string>([
    ['--mdv-font-text', body ? `${body}, ${FONT_STACKS.text}` : FONT_STACKS.text],
    ['--mdv-font-display', heading ? `${heading}, ${FONT_STACKS.display}` : FONT_STACKS.display],
    ['--mdv-font-code', mono ? `${mono}, ${FONT_STACKS.code}` : FONT_STACKS.code],
    ['--mdv-size-base', `${size}px`],
    ['--mdv-line', String(line)],
    ['--mdv-para', spacing],
    ['--mdv-measure', measure],
    ['--mdv-h1', scale[0]],
    ['--mdv-h2', scale[1]],
    ['--mdv-h3', scale[2]],
    ['--mdv-h4', scale[3]],
  ])
  out.push(`html:root {\n${declarations(typo, '  ')}\n}`)
  return out.join('\n') + '\n'
}

/** Editor flags with defaults for anything missing or of the wrong type. */
export function editorFlags(input: unknown): Settings['editor'] {
  const e: Partial<Settings['editor']> = (input && typeof input === 'object' ? (input as Partial<Settings>).editor : undefined) ?? {}
  return {
    spellcheck: typeof e.spellcheck === 'boolean' ? e.spellcheck : DEFAULT_EDITOR.spellcheck,
    typewriter: typeof e.typewriter === 'boolean' ? e.typewriter : DEFAULT_EDITOR.typewriter,
    focusMode: typeof e.focusMode === 'boolean' ? e.focusMode : DEFAULT_EDITOR.focusMode,
  }
}
