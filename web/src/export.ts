// Standalone HTML export (CONTRACT.md `mdv.exportHTML`).
//
// Built from the ProseMirror document through the schema's own toDOM specs
// (not a clone of the live editor DOM, which carries handles, CodeMirror and
// contenteditable), then reduced to an allow-list of elements and attributes.
// Styles: src/export.css with every var(--mdv-*) resolved against the LIGHT
// tokens of src/theme.css, so the file has literal values and no scripts,
// imports or remote URLs. Kit-free so the jsdom tests can bundle it.

import { DOMSerializer, type Node as PMNode } from '@milkdown/kit/prose/model'

import exportCss from './export.css?raw'
import themeCss from './theme.css?raw'
import { parseWidths, sizeTable, tableKey } from './colwidths'
import { inlineText } from './docinfo'
import { diagramImage, isMermaid } from './mermaid'

export interface ExportOptions {
  /** File name used for <title> when the document has no H1. */
  fileName?: string | null
  /** Owner document for building nodes (tests pass a jsdom document). */
  document?: Document
  /** Display column widths by tableKey (`table-<index>-<columnCount>`, see colwidths.ts). */
  columnWidths?: Record<string, number[]>
  /** Light-theme SVG by trimmed mermaid source (src/mermaid.ts lightDiagrams); those blocks become images. */
  diagrams?: Map<string, string>
}

const ALLOWED_TAGS = new Set([
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'code', 'hr', 'br',
  'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'colgroup', 'col',
  'strong', 'b', 'em', 'i', 's', 'del', 'a', 'img', 'span', 'div', 'input', 'sup', 'sub',
])

/** Elements dropped together with their content. */
const DROP_TAGS = new Set(['script', 'style', 'iframe', 'object', 'embed', 'link', 'meta', 'base', 'form', 'frame', 'frameset', 'template', 'svg', 'math'])

const OUR_CLASSES = new Set(['mdv-wikilink', 'mdv-raw-html', 'mdv-table', 'mdv-task', 'mdv-task-done', 'mdv-nowrap', 'mdv-sized'])

let cachedCss: string | null = null

/** export.css with all var(--mdv-*) replaced by the light theme's literal values. */
export function exportStylesheet(): string {
  if (cachedCss === null) cachedCss = resolveVars(stripComments(exportCss), lightTokens())
  return cachedCss
}

/** Custom properties of the first top-level `:root { }` block of theme.css (the light palette). */
export function lightTokens(): Map<string, string> {
  const css = stripComments(themeCss)
  const start = css.search(/(^|\n):root\s*\{/)
  const tokens = new Map<string, string>()
  if (start < 0) return tokens
  const open = css.indexOf('{', start)
  const close = css.indexOf('}', open)
  const body = css.slice(open + 1, close)
  for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) tokens.set(m[1]!, m[2]!.trim())
  return tokens
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

function resolveVars(css: string, tokens: Map<string, string>, depth = 0): string {
  if (depth > 8) return css
  const next = css.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^()]*))?\)/g, (_all, name: string, fallback?: string) => {
    return tokens.get(name) ?? fallback?.trim() ?? 'initial'
  })
  return next.includes('var(') && next !== css ? resolveVars(next, tokens, depth + 1) : next
}

/** Full standalone HTML document for `doc` (body only; frontmatter is not exported). */
export function exportHTML(doc: PMNode | null, options: ExportOptions = {}): string {
  const ownerDoc = options.document ?? document
  const container = ownerDoc.createElement('article')
  container.className = 'mdv-export'
  let title = ''
  if (doc) {
    const fragment = DOMSerializer.fromSchema(doc.type.schema).serializeFragment(doc.content, { document: ownerDoc })
    container.append(fragment)
    // Matched before sanitize() strips data-language; replaced after it, so the sanitizer never sees the diagram images.
    const diagrams = options.diagrams?.size ? matchDiagrams(container, options.diagrams) : []
    sanitize(container)
    applyTableLayout(container, options.columnWidths)
    replaceDiagrams(container, diagrams, ownerDoc)
    doc.descendants((node) => {
      if (!title && node.type.name === 'heading' && Number(node.attrs.level) === 1) {
        title = inlineText(node).replace(/\s+/g, ' ').trim()
      }
      return !title && !node.isTextblock
    })
  }
  if (!title) title = (options.fileName ?? '').replace(/\.(md|markdown|mdown|mkd)$/i, '').trim()
  if (!title) title = 'Untitled'
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="color-scheme" content="light">',
    `<title>${escapeHtml(title)}</title>`,
    `<style>\n${exportStylesheet().trim()}\n</style>`,
    '</head>',
    '<body>',
    container.outerHTML,
    '</body>',
    '</html>',
    '',
  ].join('\n')
}

/** Mermaid <pre> blocks (by data-language, from the code_block toDOM) that have a rendered diagram. */
function matchDiagrams(root: Element, diagrams: Map<string, string>): Array<{ pre: Element; svg: string }> {
  const found: Array<{ pre: Element; svg: string }> = []
  for (const pre of Array.from(root.querySelectorAll('pre'))) {
    if (!isMermaid(pre.getAttribute('data-language'))) continue
    const svg = diagrams.get((pre.textContent ?? '').trim())
    if (svg) found.push({ pre, svg })
  }
  return found
}

/**
 * Each matched <pre> becomes <div class="mdv-diagram"><img src="data:image/svg+xml;base64,...">. The SVG only ever
 * lives inside an image, where it cannot run scripts or load anything.
 */
function replaceDiagrams(root: Element, found: Array<{ pre: Element; svg: string }>, ownerDoc: Document): void {
  for (const { pre, svg } of found) {
    if (!root.contains(pre)) continue
    const box = ownerDoc.createElement('div')
    box.className = 'mdv-diagram'
    box.append(diagramImage(svg, 'mdv-diagram-light', ownerDoc))
    pre.replaceWith(box)
  }
}

/** Short unbreakable cells (dates, numbers) stay on one line; stored widths become a colgroup. */
function applyTableLayout(root: Element, columnWidths: Record<string, number[]> | undefined): void {
  const widths = parseWidths(columnWidths)
  Array.from(root.querySelectorAll('table')).forEach((table, index) => {
    const firstRow = table.querySelector('tr')
    const count = firstRow ? firstRow.children.length : 0
    for (const cell of Array.from(table.querySelectorAll('th, td'))) {
      if (isShortToken(cell.textContent ?? '')) cell.classList.add('mdv-nowrap')
    }
    const w = widths.get(tableKey(index, count))
    if (w) sizeTable(table as HTMLTableElement, w, count)
  })
}

/** Cell text that should never wrap: no whitespace and at most 16 characters. */
export function isShortToken(text: string): boolean {
  return text.length > 0 && text.length <= 16 && !/\s/.test(text)
}

/**
 * The DOM serializer leaves '<' and '>' raw inside attribute values. Native code that scans the exported HTML (Word/RTF export)
 * must never meet a '>' inside a quoted value (alt="x><iframe ...>"), so URLs percent-encode them and
 * text attributes use the single angle quotation marks instead.
 */
function attributeSafe(name: string, value: string): string {
  if (name === 'href' || name === 'src') return value.replace(/</g, '%3C').replace(/>/g, '%3E')
  return value.replace(/</g, '\u2039').replace(/>/g, '\u203A')
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** Reduce the serialized DOM to plain, safe, self-contained markup. */
function sanitize(root: Element): void {
  const ownerDoc = root.ownerDocument
  // A static list in document order (parents before children); nodes removed
  // with a dropped ancestor are skipped. The root itself is detached, so no isConnected.
  for (const node of Array.from(root.querySelectorAll('*'))) {
    if (!root.contains(node)) continue
    const tag = node.tagName.toLowerCase()
    if (DROP_TAGS.has(tag)) {
      node.remove()
      continue
    }
    // Milkdown's raw-HTML node: export its source as visible, escaped text.
    if (node.getAttribute('data-type') === 'html') {
      const span = ownerDoc.createElement('span')
      span.className = 'mdv-raw-html'
      span.textContent = node.getAttribute('data-value') ?? node.textContent ?? ''
      node.replaceWith(span)
      continue
    }
    if (!ALLOWED_TAGS.has(tag)) {
      node.replaceWith(...Array.from(node.childNodes))
      continue
    }
    const keep = keepAttributes(node, tag)
    for (const attr of Array.from(node.attributes)) node.removeAttribute(attr.name)
    for (const [name, value] of keep) node.setAttribute(name, attributeSafe(name, value))

    if (tag === 'img') {
      const src = node.getAttribute('src') ?? ''
      if (!src || isRemote(src) || !isSafeImageSrc(src)) {
        const alt = ownerDoc.createTextNode(node.getAttribute('alt') ?? '')
        node.replaceWith(alt)
      }
    } else if (tag === 'table') {
      const wrap = ownerDoc.createElement('div')
      wrap.className = 'mdv-table'
      node.replaceWith(wrap)
      wrap.append(node)
    }
  }
  // Task items: a disabled checkbox ahead of the text (data-checked was read in keepAttributes).
  for (const li of Array.from(root.querySelectorAll('li[data-mdv-checked]'))) {
    const checked = li.getAttribute('data-mdv-checked') === 'true'
    li.removeAttribute('data-mdv-checked')
    li.classList.add('mdv-task')
    if (checked) li.classList.add('mdv-task-done')
    const box = ownerDoc.createElement('input')
    box.setAttribute('type', 'checkbox')
    box.setAttribute('disabled', '')
    if (checked) box.setAttribute('checked', '')
    li.prepend(box)
  }
  // Drop empty class attributes left behind.
  for (const el of Array.from(root.querySelectorAll('[class=""]'))) el.removeAttribute('class')
}

function keepAttributes(node: Element, tag: string): Array<[string, string]> {
  const keep: Array<[string, string]> = []
  const get = (name: string): string | null => node.getAttribute(name)
  const classes = (get('class') ?? '').split(/\s+/).filter((c) => OUR_CLASSES.has(c))
  if (classes.length) keep.push(['class', classes.join(' ')])
  switch (tag) {
    case 'a': {
      const href = get('href')
      if (href && isSafeHref(href)) keep.push(['href', href])
      const title = get('title')
      if (title) keep.push(['title', title])
      break
    }
    case 'img': {
      for (const name of ['src', 'alt', 'title']) {
        const value = get(name)
        if (value !== null && (value !== '' || name === 'alt')) keep.push([name, value])
      }
      break
    }
    case 'ol': {
      const start = get('start')
      if (start && /^\d+$/.test(start) && start !== '1') keep.push(['start', start])
      break
    }
    case 'li': {
      const checked = get('data-checked')
      if (checked === 'true' || checked === 'false') keep.push(['data-mdv-checked', checked])
      break
    }
    case 'th':
    case 'td': {
      const align = get('align') ?? /text-align:\s*(left|right|center)/.exec(get('style') ?? '')?.[1] ?? null
      if (align && /^(left|right|center)$/.test(align)) keep.push(['style', `text-align: ${align}`])
      for (const name of ['colspan', 'rowspan']) {
        const value = get(name)
        if (value && /^\d+$/.test(value) && value !== '1') keep.push([name, value])
      }
      break
    }
    case 'h1':
    case 'h2':
    case 'h3':
    case 'h4':
    case 'h5':
    case 'h6': {
      // Keeps in-document #fragment links working in the exported file.
      const id = get('id')
      if (id && /^[\p{L}\p{N}_-]+$/u.test(id)) keep.push(['id', id])
      break
    }
    case 'span': {
      if (classes.includes('mdv-wikilink')) {
        const target = get('data-target')
        if (target) keep.push(['title', target])
      }
      break
    }
  }
  return keep
}

function isRemote(url: string): boolean {
  return /^(https?:)?\/\//i.test(url.trim())
}

function isSafeImageSrc(src: string): boolean {
  if (URL_CONTROL.test(src)) return false
  src = src.trim()
  if (src === '') return false
  if (/^data:image\/(png|jpe?g|gif|webp);/i.test(src)) return true
  // Relative to the document only: no absolute path ("/Users/x/a.png"), protocol-relative or backslash forms.
  if (src.startsWith('/') || src.startsWith('\\')) return false
  // No scheme of any spelling: a colon before the first '/', '?' or '#' is never a plain relative path.
  return !/^[^/?#]*:/.test(src)
}

/** Control characters, which URL parsers silently drop or trim ("java\tscript:"); never allowed anywhere in an exported URL. */
const URL_CONTROL = /[\u0000-\u001f\u007f-\u009f]/

/**
 * Links kept in exported HTML: http, https, mailto, in-page #fragments and relative paths. Decided by the URL parser on the value
 * as written (no control characters, so a browser cannot read a different scheme than this check did; spaces are trimmed by
 * both the parser here and the browser).
 */
function isSafeHref(href: string): boolean {
  if (URL_CONTROL.test(href)) return false
  href = href.trim()
  if (href === '') return false
  if (href.startsWith('#')) return true
  if (href.startsWith('//') || href.startsWith('\\') || href.startsWith('/\\')) return false
  let url: URL
  try {
    url = new URL(href, 'https://base.invalid/')
  } catch {
    return false
  }
  if (url.protocol === 'mailto:') return true
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  // A relative link (it resolved against the dummy base) must not carry a scheme-like first segment ("java\uFFFDscript:x").
  return url.hostname !== 'base.invalid' || !/^[^/?#]*:/.test(href)
}
