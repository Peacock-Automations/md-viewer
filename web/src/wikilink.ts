// [[wikilink]] support: a remark plugin that lifts `[[target]]` and
// `[[target|label]]` out of text nodes, an inline atom node that renders them
// as <span class="mdv-wikilink">, and a serializer that writes the exact
// source text back (as raw `html`, so remark-stringify never escapes the
// brackets).

import type { MilkdownPlugin } from '@milkdown/kit/ctx'
import type { NodeSchema } from '@milkdown/kit/transformer'
import { $node, $remark } from '@milkdown/kit/utils'

/** mdast node produced by the remark plugin. */
interface WikilinkMdast {
  type: 'wikilink'
  /** Exact source text, e.g. `[[a|b]]` or `[[a\|b]]` inside a table cell. */
  raw: string
  target: string
  label: string | null
  position?: unknown
}

interface MdNode {
  type: string
  value?: string
  children?: MdNode[]
  position?: { start: { offset?: number }; end: { offset?: number } }
}

// Inner text: no brackets, no newline. `\|` (escaped pipe, used in tables)
// and `|` both separate target and label.
const WIKILINK = /\[\[([^[\]\n]+?)\]\]/g

function splitInner(inner: string): { target: string; label: string | null } {
  const m = /^(.*?)\\?\|(.*)$/.exec(inner)
  if (!m) return { target: inner, label: null }
  return { target: m[1]!, label: m[2]! }
}

/** A whole raw spelling: `[[...]]`, one line, no brackets inside. */
const RAW = /^\[\[([^[\]\n]+)\]\]$/

/**
 * True when `raw` is exactly a wikilink spelling of `target` / `label`, i.e.
 * writing it verbatim into the file cannot add anything else (markup, lines,
 * a different link). Every raw goes through this before it is emitted.
 */
export function rawMatches(raw: unknown, target: unknown, label: unknown): raw is string {
  if (typeof raw !== 'string' || typeof target !== 'string') return false
  if (label != null && typeof label !== 'string') return false
  const m = RAW.exec(raw)
  if (!m) return false
  const parts = splitInner(m[1]!)
  return parts.target.trim() === target && (parts.label?.trim() ?? null) === (label ?? null)
}

/**
 * Attributes for a wikilink that came from the DOM (paste, drag). Nothing in
 * the DOM is trusted: `data-raw` is used only when it is exactly the spelling
 * of `data-target` / `data-label`; otherwise the raw text is rebuilt from
 * them. Targets or labels that could not be written back as a plain wikilink
 * (brackets, a pipe in the target, backslashes, newlines, or characters that Markdown would
 * read as HTML or code) return null: the span is then pasted as plain text.
 */
export function attrsFromDom(data: { raw?: string; target?: string; label?: string }, text: string): { raw: string; target: string; label: string | null } | null {
  const target = (data.target ?? text).trim()
  const label = data.label == null ? null : data.label.trim()
  const safe = (v: string) => v !== '' && !/[[\]\n\r<>`\\]/.test(v)
  if (!safe(target) || target.includes('|') || (label != null && !safe(label))) return null
  if (rawMatches(data.raw, target, label)) return { raw: data.raw, target, label }
  const raw = label == null ? `[[${target}]]` : `[[${target}|${label}]]`
  return rawMatches(raw, target, label) ? { raw, target, label } : null
}

/**
 * Find the exact source spelling of each match. A text node's value has
 * escapes resolved (`\|` -> `|`), so when the source slice differs from the
 * value, the source is searched in order for the matching spelling.
 */
function rawSpellings(value: string, source: string | null, node: MdNode): string[] | null {
  const matches = [...value.matchAll(WIKILINK)].map((m) => m[0])
  const from = node.position?.start.offset
  const to = node.position?.end.offset
  if (source == null || from == null || to == null) return matches
  const slice = source.slice(from, to)
  if (slice === value) return matches
  let at = 0
  const out: string[] = []
  for (const m of matches) {
    const escaped = m.replace(/\|/g, '\\|')
    const candidates = [m, escaped]
    let found: string | null = null
    let foundAt = Infinity
    for (const c of candidates) {
      const i = slice.indexOf(c, at)
      if (i >= 0 && i < foundAt) {
        found = c
        foundAt = i
      }
    }
    // The match is not spelled literally in the source (entities, escaped
    // brackets...): leave the text alone rather than guess.
    if (found == null) return null
    out.push(found)
    at = foundAt + found.length
  }
  return out
}

function transform(node: MdNode, source: string | null): void {
  if (!node.children) return
  // Link text and image alt are not rewritten.
  if (node.type === 'link' || node.type === 'linkReference') return
  const next: MdNode[] = []
  for (const child of node.children) {
    if (child.type !== 'text' || !child.value || !child.value.includes('[[')) {
      transform(child, source)
      next.push(child)
      continue
    }
    const raws = rawSpellings(child.value, source, child)
    if (!raws || raws.length === 0) {
      next.push(child)
      continue
    }
    const value = child.value
    let last = 0
    let k = 0
    for (const m of value.matchAll(WIKILINK)) {
      const start = m.index
      if (start > last) next.push({ type: 'text', value: value.slice(last, start) })
      const { target, label } = splitInner(m[1]!)
      const wl: WikilinkMdast = { type: 'wikilink', raw: raws[k++]!, target: target.trim(), label: label?.trim() ?? null }
      next.push(wl as unknown as MdNode)
      last = start + m[0].length
    }
    if (last < value.length) next.push({ type: 'text', value: value.slice(last) })
  }
  node.children = next
}

/** remark plugin; `file` is the markdown string Milkdown passes to runSync. */
const remarkWikilink = $remark('mdvWikilink', () => () => (tree: unknown, file: unknown) => {
  const source = file == null ? null : String(file)
  transform(tree as MdNode, source)
})

const wikilinkNode = $node('wikilink', (): NodeSchema => ({
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  attrs: {
    raw: { default: '' },
    target: { default: '' },
    label: { default: null },
  },
  parseDOM: [
    {
      tag: 'span.mdv-wikilink',
      getAttrs: (dom) => {
        const el = dom as HTMLElement
        // false: not a wikilink after all; the span's text is pasted as text.
        return attrsFromDom({ raw: el.dataset.raw, target: el.dataset.target, label: el.dataset.label }, el.textContent ?? '') ?? false
      },
    },
  ],
  toDOM: (node) => {
    const { raw, target, label } = node.attrs as { raw: string; target: string; label: string | null }
    const attrs: Record<string, string> = { class: 'mdv-wikilink', 'data-target': target, 'data-raw': raw, title: target }
    if (label != null) attrs['data-label'] = label
    return ['span', attrs, label ?? target]
  },
  parseMarkdown: {
    match: (node) => node.type === 'wikilink',
    runner: (state, node, type) => {
      const n = node as unknown as WikilinkMdast
      state.addNode(type, { raw: n.raw, target: n.target, label: n.label })
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === 'wikilink',
    runner: (state, node) => {
      const { raw, target, label } = node.attrs as { raw: unknown; target: unknown; label: unknown }
      // `html` is written verbatim by mdast-util-to-markdown: no escaping. So
      // only a raw that is exactly this link's spelling is written that way;
      // anything else goes out as ordinary (escaped) text.
      if (rawMatches(raw, target, label)) state.addNode('html', undefined, raw)
      else state.addNode('text', undefined, String(label ?? target ?? ''))
    },
  },
}))

/** Use with `editor.use(wikilink)`. */
export const wikilink: MilkdownPlugin[] = [...remarkWikilink, wikilinkNode]
