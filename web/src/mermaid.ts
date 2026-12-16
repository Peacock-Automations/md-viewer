// Mermaid diagrams for ```mermaid fenced code blocks.
//
// Security model:
// - mermaid is bundled locally as dist/mermaid.js (separate iife, loaded on first use from
//   'self'); nothing is fetched from the network and the page CSP is unchanged.
// - securityLevel 'strict' (labels sanitized, click/callback directives disabled) and no
//   HTML labels, so the SVG holds no <foreignObject> HTML.
// - The SVG is never inserted into the page DOM: it is shown through <img src="data:image/svg+xml">,
//   where scripts, event handlers and external loads cannot run, and its styles and ids
//   cannot leak into the editor.
//
// Theme: every diagram is rendered twice (mermaid 'default' and 'dark'); CSS shows the one that
// matches the editor's effective appearance (`html.mdv-dark-ui`, set by syncDiagramAppearance),
// and print/PDF always shows the light one, like the rest of the document.
//
// Kit-free apart from the DOM, so the jsdom tests can bundle it.

export const MERMAID_LANGUAGES = new Set(['mermaid', 'mmd'])

export type DiagramTheme = 'default' | 'dark'

interface MermaidApi {
  initialize(config: Record<string, unknown>): void
  render(id: string, text: string): Promise<{ svg: string }>
}

declare global {
  interface Window {
    __mdvMermaid?: MermaidApi
  }
}

export function isMermaid(language: string | null | undefined): boolean {
  return MERMAID_LANGUAGES.has((language ?? '').trim().toLowerCase())
}

/** Config shared by every render; theme is the only thing that varies. */
export function mermaidConfig(theme: DiagramTheme): Record<string, unknown> {
  return {
    startOnLoad: false,
    securityLevel: 'strict',
    theme,
    htmlLabels: false,
    flowchart: { htmlLabels: false, wrappingWidth: 260 },
    fontFamily: '-apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif',
    // Diagram source is untrusted document content: no %%{init}%% override may lower these.
    secure: ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'suppressErrorRendering', 'maxEdges', 'htmlLabels', 'flowchart', 'theme'],
    maxTextSize: 100_000,
    suppressErrorRendering: true,
    maxEdges: 2_000,
  }
}

// Absolute URL of dist/mermaid.js, taken from the editor bundle's own <script> while it runs. Never relative: the page's
// <base> points at the document's folder (mdv-asset:), and a document folder must never supply script.
const MERMAID_URL: string | null = (() => {
  const own = document.currentScript as HTMLScriptElement | null
  const src = own?.src || (document.querySelector('script[src$="dist/editor.js"]') as HTMLScriptElement | null)?.src
  if (!src) return null
  try {
    const url = new URL('mermaid.js', src)
    return url.protocol === new URL(src).protocol ? url.href : null
  } catch {
    return null
  }
})()

let loading: Promise<MermaidApi> | null = null

/** Loads dist/mermaid.js once (same origin as the editor bundle). */
function loadMermaid(): Promise<MermaidApi> {
  if (window.__mdvMermaid) return Promise.resolve(window.__mdvMermaid)
  if (!loading) {
    loading = new Promise<MermaidApi>((resolve, reject) => {
      if (!MERMAID_URL) throw new Error('mermaid.js location unknown')
      const script = document.createElement('script')
      script.src = MERMAID_URL
      script.onload = () => (window.__mdvMermaid ? resolve(window.__mdvMermaid) : reject(new Error('mermaid did not load')))
      script.onerror = () => reject(new Error('mermaid.js could not be loaded'))
      document.head.append(script)
    }).catch((error: unknown) => {
      loading = null
      throw error
    })
  }
  return loading
}

// mermaid keeps global state (config, a scratch element): renders run one at a time, in call order,
// so the newest edit of a block is always the last preview applied.
let queue: Promise<unknown> = Promise.resolve()
let counter = 0

function serial<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task)
  queue = run.catch(() => undefined)
  return run
}

const cache = new Map<string, string>()
const CACHE_LIMIT = 64

/** SVG markup for `code` in `theme`; throws mermaid's parse error for invalid source. */
export function renderSvg(code: string, theme: DiagramTheme): Promise<string> {
  const key = `${theme}\u0000${code}`
  const hit = cache.get(key)
  if (hit !== undefined) return Promise.resolve(hit)
  return serial(async () => {
    const mermaid = await loadMermaid()
    mermaid.initialize(mermaidConfig(theme))
    const { svg } = await mermaid.render(`mdv-mermaid-${++counter}`, code)
    const sized = sizeSvg(svg)
    cache.set(key, sized)
    if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value as string)
    return sized
  })
}

/**
 * Gives the root <svg> explicit width/height from its viewBox (mermaid emits width="100%" plus a
 * max-width style, which an <img> cannot size from) and returns it serialized.
 */
export function sizeSvg(svg: string): string {
  const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml')
  const root = parsed.documentElement
  if (root.nodeName.toLowerCase() !== 'svg') throw new Error('Diagram did not produce an SVG')
  const box = (root.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number)
  if (box.length === 4 && box.every(Number.isFinite) && box[2]! > 0 && box[3]! > 0) {
    root.setAttribute('width', String(Math.ceil(box[2]!)))
    root.setAttribute('height', String(Math.ceil(box[3]!)))
    root.removeAttribute('style')
  }
  return new XMLSerializer().serializeToString(root)
}

export function svgDataUrl(svg: string): string {
  const bytes = new TextEncoder().encode(svg)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return `data:image/svg+xml;base64,${btoa(binary)}`
}

export function diagramImage(svg: string, className: string, ownerDoc: Document = document): HTMLImageElement {
  const img = ownerDoc.createElement('img')
  img.className = className
  img.alt = 'Diagram'
  img.src = svgDataUrl(svg)
  const width = /\swidth="(\d+)"/.exec(svg.slice(0, svg.indexOf('>')))?.[1]
  if (width) img.style.maxWidth = `${width}px`
  return img
}

/** First line of a render error, without mermaid's stack or ASCII art. */
export function errorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  const lines = raw.split('\n').map((s) => s.trim()).filter((s) => s.length > 0 && !/^-*\^$/.test(s))
  // Parse errors read "Parse error on line N:", the source line, a caret, then what was expected: keep the first and last.
  const line = lines.length > 1 && /:$/.test(lines[0]!) ? `${lines[0]} ${lines[lines.length - 1]}` : (lines[0] ?? 'Unknown error')
  return line.length > 200 ? `${line.slice(0, 199)}…` : line
}

/** Shown in place of the diagram when it cannot be rendered: an error line and the source. */
export function errorPreview(code: string, error: unknown): HTMLElement {
  const box = document.createElement('div')
  box.className = 'mdv-diagram mdv-diagram-error'
  const line = document.createElement('p')
  line.className = 'mdv-diagram-error-line'
  line.textContent = `Diagram error: ${errorMessage(error)}`
  const pre = document.createElement('pre')
  pre.textContent = code
  box.append(line, pre)
  return box
}

/** Crepe code-block `renderPreview`: mermaid blocks only, everything else has no preview. */
export function renderPreview(language: string, content: string, applyPreview: (value: null | string | HTMLElement) => void): void | null {
  if (!isMermaid(language)) return null
  const code = content.trim()
  if (!code) return null
  Promise.all([renderSvg(code, 'default'), renderSvg(code, 'dark')])
    .then(([light, dark]) => {
      const box = document.createElement('div')
      box.className = 'mdv-diagram'
      box.append(diagramImage(light, 'mdv-diagram-light'), diagramImage(dark, 'mdv-diagram-dark'))
      applyPreview(box)
    })
    .catch((error: unknown) => applyPreview(errorPreview(code, error)))
  return undefined
}

/** Light-theme SVG for each distinct mermaid source among `codes`; failures are left out (the code block stays). */
export async function lightDiagrams(codes: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  for (const raw of codes) {
    const code = raw.trim()
    if (!code || out.has(code)) continue
    try {
      out.set(code, await renderSvg(code, 'default'))
    } catch {
      // keep the source block in the export
    }
  }
  return out
}

/** Relative luminance of a CSS colour string (rgb()/#hex); null when it cannot be read. */
export function luminance(color: string): number | null {
  let r: number, g: number, b: number
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim())
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(color.trim())
  if (hex) {
    const h = hex[1]!.length === 3 ? hex[1]!.replace(/./g, (c) => c + c) : hex[1]!
    r = parseInt(h.slice(0, 2), 16); g = parseInt(h.slice(2, 4), 16); b = parseInt(h.slice(4, 6), 16)
  } else if (rgb) {
    r = Number(rgb[1]); g = Number(rgb[2]); b = Number(rgb[3])
  } else return null
  const lin = (v: number) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

/** Marks <html> with mdv-dark-ui when the editor background is dark (system dark mode or a dark theme). */
export function syncDiagramAppearance(): void {
  const bg = getComputedStyle(document.body).backgroundColor
  const lum = luminance(bg)
  document.documentElement.classList.toggle('mdv-dark-ui', lum !== null && lum < 0.2)
}
