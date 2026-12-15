// Fidelity layer: frontmatter split + block-patch save (SPEC "Fidelity").
//
// On load, `createSnapshot` records the exact source slice of every top-level
// block (mdast `position` from the same remark-parse + remark-gfm pipeline
// Milkdown uses) next to the ProseMirror node it became. On save,
// `serializeWithSnapshot` diffs the current top-level nodes against those
// originals (Myers diff on node JSON) and writes unchanged blocks as their original
// text, with the original whitespace between unchanged neighbours. Only
// changed or new blocks go through Milkdown's serializer.
//
// Only type imports from ProseMirror: this module never constructs nodes
// itself, so it cannot end up with a second ProseMirror instance.

import type { Node } from '@milkdown/kit/prose/model'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'

// ---------------------------------------------------------------------------
// Frontmatter

// `---` line, optional body, `---` line. The closing line may end the file
// without a newline. Accepts \n and \r\n.
const FRONTMATTER = /^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/

const BOM = '\uFEFF'

/**
 * Split a leading byte-order mark and YAML frontmatter block off the text,
 * byte for byte: `bom + frontmatter + body === text`. The shell decodes a
 * UTF-8 BOM as U+FEFF and keeps it; it must not reach the parser (it would
 * hide the frontmatter fence) and must be written back on save.
 */
export function splitFrontmatter(text: string): { bom: string; frontmatter: string; body: string } {
  const bom = text.startsWith(BOM) ? BOM : ''
  const rest = text.slice(bom.length)
  const m = FRONTMATTER.exec(rest)
  if (!m) return { bom, frontmatter: '', body: rest }
  return { bom, frontmatter: m[0], body: rest.slice(m[0].length) }
}

// ---------------------------------------------------------------------------
// mdast

interface MdNode {
  type: string
  ordered?: boolean | null
  children?: MdNode[]
  position?: { start: { offset?: number; line?: number }; end: { offset?: number; line?: number } }
}

const processor = unified().use(remarkParse).use(remarkGfm)

function parseTop(text: string): MdNode[] {
  return ((processor.parse(text) as MdNode).children ?? []) as MdNode[]
}

/**
 * Which ProseMirror top-level node types an mdast top-level type may become.
 * Anything not listed (notably `definition`, which Milkdown removes after
 * inlining links) makes the document unmappable.
 */
const PM_FOR_MDAST: Record<string, readonly string[]> = {
  paragraph: ['paragraph', 'image-block'],
  heading: ['heading'],
  thematicBreak: ['hr'],
  blockquote: ['blockquote'],
  code: ['code_block'],
  // Milkdown wraps top-level html in a paragraph; a lone <br /> becomes an
  // empty paragraph (the empty-line placeholder).
  html: ['paragraph', 'html'],
  list: ['bullet_list', 'ordered_list'],
  table: ['table'],
  footnoteDefinition: ['footnote_definition'],
}

const compatible = (md: string, pm: string) => PM_FOR_MDAST[md]?.includes(pm) ?? false

const isEmptyParagraph = (n: Node) => n.type.name === 'paragraph' && n.content.size === 0

// ---------------------------------------------------------------------------
// Snapshot

/**
 * One top-level node, or a run of consecutive top-level lists of the same
 * type. Such a run is one unit because Markdown cannot keep two adjacent
 * same-type lists apart without changing the marker: the editor can hold
 * them (Enter, Enter, Backspace between two items splits a list in two),
 * but on disk they are one list. Treating the run as one unit lets an
 * accidental split save as the original list instead of a second list with
 * a different marker.
 */
interface Unit {
  /** The node, or for a run a virtual list holding every item of the run. */
  node: Node
  /** Offset of the first node in its doc; `end` is the offset after the last one. */
  pos: number
  end: number
  /** The real top-level nodes of the unit with their offsets. */
  parts: readonly { node: Node; pos: number }[]
  key: string
}

interface Block extends Unit {
  /** Source range in the body; `from` includes the first line's indentation. */
  from: number
  to: number
}

/** Opaque: created by `createSnapshot`, consumed by `serializeWithSnapshot`. */
export interface Snapshot {
  readonly body: string
  readonly doc: Node
  readonly blocks: readonly Block[]
  /** Blank text before the first block (or '' when there are no blocks). */
  readonly leading: string
  /** Text after the last block (blank lines + final-newline state); the whole body when there are no blocks. */
  readonly tail: string
  readonly eol: '\n' | '\r\n'
}

// Attributes that plugins rewrite after load without any user edit:
// heading ids (syncHeadingIdPlugin) and ordered-list item labels
// (syncListOrderPlugin). They do not change the markdown.
const VOLATILE_ATTRS = new Set(['id', 'label'])

function stripVolatile(json: unknown): unknown {
  if (Array.isArray(json)) return json.map(stripVolatile)
  if (json && typeof json === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(json as Record<string, unknown>)) {
      if (k === 'attrs' && v && typeof v === 'object') {
        const attrs: Record<string, unknown> = {}
        for (const [ak, av] of Object.entries(v as Record<string, unknown>)) if (!VOLATILE_ATTRS.has(ak)) attrs[ak] = av
        out[k] = attrs
      } else out[k] = stripVolatile(v)
    }
    return out
  }
  return json
}

const keyOf = (n: Node) => JSON.stringify(stripVolatile(n.toJSON()))

// A position starts after the indentation of its first line; move back over
// it so the slice is the whole block (same rule as Milkdown's layoutOf).
function lineStart(text: string, offset: number, min: number): number {
  let s = offset
  while (s > min && (text[s - 1] === ' ' || text[s - 1] === '\t')) s--
  return s === 0 || text[s - 1] === '\n' || text[s - 1] === '\r' ? s : offset
}

const isBlank = (s: string) => s.trim() === ''
const hasBlankLine = (s: string) => /\n[ \t]*\r?\n/.test(s)

/**
 * Map the body's top-level mdast children 1:1 onto `doc`'s top-level nodes.
 * Returns null when that is impossible (caller opens read-only).
 *
 * `doc` may end with extra empty paragraphs that have no mdast counterpart:
 * Milkdown gives an empty body one empty paragraph, and the `trailing`
 * plugin appends one after a final list/table/code block.
 */
export function createSnapshot(body: string, doc: Node): Snapshot | null {
  const eol: '\n' | '\r\n' = body.includes('\r\n') ? '\r\n' : '\n'
  const md = parseTop(body)
  const pm: { node: Node; pos: number }[] = []
  doc.forEach((node, pos) => pm.push({ node, pos }))

  if (pm.length < md.length) return null
  for (let i = md.length; i < pm.length; i++) if (!isEmptyParagraph(pm[i]!.node)) return null

  const ranges: { from: number; to: number }[] = []
  let end = 0
  for (let i = 0; i < md.length; i++) {
    const m = md[i]!
    const p = pm[i]!
    if (!compatible(m.type, p.node.type.name)) return null
    if (m.type === 'list' && (m.ordered ? 'ordered_list' : 'bullet_list') !== p.node.type.name) return null
    const s = m.position?.start.offset
    const e = m.position?.end.offset
    if (s == null || e == null || s < end || e < s) return null
    const from = lineStart(body, s, end)
    // Text between blocks must be blank, or something has no node in the doc.
    if (!isBlank(body.slice(end, from))) return null
    ranges.push({ from, to: e })
    end = e
  }
  if (!isBlank(body.slice(end))) return null
  if (hasRaggedTable(doc)) return null

  const blocks: Block[] = unitsOf(pm.slice(0, md.length)).map((u) => ({
    ...u,
    from: ranges[u.first]!.from,
    to: ranges[u.first + u.parts.length - 1]!.to,
  }))
  if (blocks.length === 0) return { body, doc, blocks, leading: '', tail: body, eol }
  return { body, doc, blocks, leading: body.slice(0, blocks[0]!.from), tail: body.slice(end), eol }
}

/**
 * True when some table (at any depth) has rows with different cell counts,
 * e.g. `| 1 | 2 |` under a 3-column header, or an unescaped `|` inside a code
 * span adding a cell. prosemirror-tables' fixTables pads such a table on the
 * first edit (sometimes at the START of a row, shifting cells into another
 * column) and the padding cannot be undone, so a one-character edit would
 * rewrite the table. Such a document opens read-only (SPEC rule 3).
 */
export function hasRaggedTable(doc: Node): boolean {
  let ragged = false
  doc.descendants((node) => {
    if (ragged) return false
    if (node.type.name !== 'table') return true
    const width = node.childCount ? node.child(0).childCount : 0
    node.forEach((row) => {
      if (row.childCount !== width) ragged = true
      row.forEach((cell) => {
        if ((cell.attrs['colspan'] ?? 1) !== 1 || (cell.attrs['rowspan'] ?? 1) !== 1) ragged = true
      })
    })
    return false
  })
  return ragged
}

const isList = (n: Node) => n.type.name === 'bullet_list' || n.type.name === 'ordered_list'

/** Group top-level nodes into units (see `Unit`); `first` is the index of the unit's first node. */
function unitsOf(nodes: readonly { node: Node; pos: number }[]): (Unit & { first: number })[] {
  const out: (Unit & { first: number })[] = []
  for (let i = 0; i < nodes.length; ) {
    let j = i + 1
    if (isList(nodes[i]!.node)) while (j < nodes.length && nodes[j]!.node.type === nodes[i]!.node.type) j++
    const parts = nodes.slice(i, j)
    const head = parts[0]!.node
    const node = parts.length === 1 ? head : head.copy(parts.slice(1).reduce((f, p) => f.append(p.node.content), head.content))
    const last = parts[parts.length - 1]!
    out.push({ node, pos: parts[0]!.pos, end: last.pos + last.node.nodeSize, parts, key: keyOf(node), first: i })
    i = j
  }
  return out
}

// ---------------------------------------------------------------------------
// Table rows

/** Split text into lines, each keeping its own line ending ('' for the last). */
function linesWithEnds(text: string): { line: string; end: string }[] {
  const parts = text.split(/(\r?\n)/)
  const out: { line: string; end: string }[] = []
  for (let i = 0; i < parts.length; i += 2) out.push({ line: parts[i]!, end: parts[i + 1] ?? '' })
  return out
}

/**
 * The source line (0-based, within `text`) of every row of the single GFM
 * table `text` holds, header first; null unless `text` is exactly one table
 * with one line per row plus the delimiter line (line 1).
 */
function tableRowLines(text: string): number[] | null {
  const md = parseTop(text)
  if (md.length !== 1 || md[0]!.type !== 'table') return null
  const rows = md[0]!.children ?? []
  const lines = rows.map((r) => (r.position?.start.line ?? 0) - 1)
  const expected = rows.map((_, i) => (i === 0 ? 0 : i + 1))
  if (lines.some((l, i) => l !== expected[i])) return null
  if (linesWithEnds(text.replace(/\r?\n$/, '')).length !== rows.length + 1) return null
  return lines
}

/**
 * Row-level patch for an edited table: rows whose ProseMirror node is unchanged
 * keep their original source line (and the original delimiter row keeps its
 * padding); only edited rows take the freshly serialized line. Milkdown would
 * otherwise re-pad every row of the table for a one-cell edit.
 * Returns null (caller uses `fresh`) when the shape changed (rows/columns
 * added or removed, alignment changed) or the result does not read back as
 * the same table.
 */
function patchTable(source: string, oldNode: Node, newNode: Node, fresh: string): string | null {
  if (oldNode.childCount !== newNode.childCount) return null
  for (let r = 0; r < oldNode.childCount; r++) if (oldNode.child(r).childCount !== newNode.child(r).childCount) return null
  // Alignment lives on every cell; a change there must rewrite the delimiter row.
  const aligns = (n: Node) => JSON.stringify(n.child(0).content.content.map((c) => c.attrs['alignment'] ?? null))
  if (aligns(oldNode) !== aligns(newNode)) return null
  const oldRows = tableRowLines(source)
  const newRows = tableRowLines(fresh)
  if (!oldRows || !newRows || oldRows.length !== oldNode.childCount || newRows.length !== oldRows.length) return null
  const oldLines = linesWithEnds(source)
  const newLines = linesWithEnds(fresh)
  // The source rows must have exactly the cells the doc has (no ragged rows,
  // which createSnapshot already refuses), or a row could shift columns.
  const srcRows = parseTop(source)[0]!.children ?? []
  if (srcRows.some((row, r) => (row.children ?? []).length !== oldNode.child(r).childCount)) return null
  const out = oldLines.map((l) => ({ ...l }))
  const plain = oldLines.map((l) => ({ ...l }))
  for (let r = 0; r < oldNode.childCount; r++) {
    if (keyOf(oldNode.child(r)) === keyOf(newNode.child(r))) continue
    const line = oldRows[r]!
    const freshLine = newLines[newRows[r]!]!.line
    plain[line]!.line = freshLine
    out[line]!.line = patchRowCells(out[line]!.line, freshLine, oldNode.child(r), newNode.child(r)) ?? freshLine
  }
  // Must still be one table with the same rows and cells per row.
  const check = (lines: { line: string; end: string }[]): string | null => {
    const text = lines.map((l) => l.line + l.end).join('')
    const md = parseTop(text)
    const rows = md.length === 1 && md[0]!.type === 'table' ? md[0]!.children ?? [] : []
    if (rows.length !== newNode.childCount) return null
    if (rows.some((row, r) => (row.children ?? []).length !== newNode.child(r).childCount)) return null
    return text
  }
  const rowText = check(plain)
  if (rowText == null) return null
  // The cell-level version must read exactly like the row-level one.
  const cellText = check(out)
  return cellText != null && withoutPositions(cellText) === withoutPositions(rowText) ? cellText : rowText
}

/** Cells of a GFM table row line: the text between unescaped pipes (outer pipes optional). */
function rowCells(line: string): { lead: string; cells: string[]; trail: string } {
  const parts = line.split(/(?<!\\)\|/)
  const lead = parts.length > 1 && parts[0]!.trim() === '' ? parts.shift()! + '|' : ''
  const trail = parts.length > 1 && parts[parts.length - 1]!.trim() === '' ? '|' + parts.pop()! : ''
  return { lead, cells: parts, trail }
}

/**
 * An edited row keeps its source spelling cell by cell: unchanged cells keep
 * their text and padding, a changed cell takes the fresh text inside the
 * original cell's padding (padded to the original width when it fits).
 * Null when the cells cannot be matched up.
 */
function patchRowCells(srcLine: string, freshLine: string, oldRow: Node, newRow: Node): string | null {
  const src = rowCells(srcLine)
  const fresh = rowCells(freshLine)
  if (src.cells.length !== oldRow.childCount || fresh.cells.length !== newRow.childCount || src.cells.length !== fresh.cells.length) return null
  const cells = src.cells.map((s, c) => {
    if (keyOf(oldRow.child(c)) === keyOf(newRow.child(c))) return s
    const content = fresh.cells[c]!.trim()
    const lead = s.trim() === '' ? (s.length ? ' ' : '') : /^[ \t]*/.exec(s)![0]
    const hadTrail = s.trim() === '' ? s.length > 1 : /[ \t]$/.test(s)
    const cell = lead + content
    const pad = s.length - cell.length
    return cell + (pad >= (hadTrail ? 1 : 0) ? ' '.repeat(pad) : hadTrail ? ' ' : '')
  })
  return src.lead + cells.join('|') + src.trail
}

// ---------------------------------------------------------------------------
// Bare links

const withoutPositions = (text: string) =>
  JSON.stringify(processor.parse(text), (k, v) => (k === 'position' ? undefined : v))

/**
 * Milkdown writes a GFM bare link (`a@b.com`, `https://x`, `www.x`) as an
 * autolink `<...>` or `[www.x](http://www.x)`. Where the original source
 * spelled that link bare, write it bare again, one link at a time, and only
 * when the text still parses to exactly the same tree (so a character typed
 * right next to the link, which would extend a bare link, keeps the brackets).
 */
export function keepBareLinks(fresh: string, original: string): string {
  if (!fresh.includes('<') && !fresh.includes('](')) return fresh
  const LINK = /<([^<>\s]+)>|\[([^[\]\n]+)\]\(([^()\s]+)\)/g
  let out = fresh
  let reference: string | null = null
  for (let from = 0; ; ) {
    LINK.lastIndex = from
    const m = LINK.exec(out)
    if (!m) break
    const bare = m[1] ?? m[2]!
    const url = m[1] ?? m[3]!
    from = m.index + m[0].length
    const sameTarget = url === bare || url === `mailto:${bare}` || url === `http://${bare}` || url === `https://${bare}`
    if (!sameTarget || !original.includes(bare) || original.includes(m[0])) continue
    const candidate = out.slice(0, m.index) + bare + out.slice(from)
    reference ??= withoutPositions(out)
    if (withoutPositions(candidate) !== reference) continue
    out = candidate
    from = m.index + bare.length
  }
  return out
}

// ---------------------------------------------------------------------------
// Lines of an edited quote or paragraph

/** Quote markers, then an optional list marker: the part of a line that is not its text. */
const LINE_PREFIX = /^(?:[ \t]*>)*[ \t]*(?:(?:[-*+]|\d{1,9}[.)])(?:[ \t]+|$))?/
const lineText = (l: string) => l.slice(LINE_PREFIX.exec(l)![0].length).trim()

/**
 * Line-level patch of an edited blockquote or paragraph: the lines the edit
 * did not change keep their source text (lazy continuation lines, missing
 * `>` on blank quote lines, hard-break spelling, escapes). `before` / `after`
 * are the serialized original and current block. Serialized lines are matched
 * to source lines by their text (quote and list markers ignored, in order);
 * a changed line takes its fresh text behind the source line's own prefix.
 * Null (caller writes `after`) when an edit adds or removes lines, a changed
 * line has no source line, or the result does not parse to the same tree as
 * `after`.
 */
function patchLines(source: string, before: string, after: string, eol: string): string | null {
  const S = source.split(eol)
  const B = before.split(eol)
  const A = after.split(eol)
  const map = new Map<number, number>()
  for (let i = 0, j = 0; i < B.length; i++) {
    const t = lineText(B[i]!)
    if (t === '') continue
    let k = j
    while (k < S.length && lineText(S[k]!) !== t) k++
    if (k < S.length) {
      map.set(i, k)
      j = k + 1
    }
  }
  const out = S.slice()
  let dels: number[] = []
  let inss: number[] = []
  const flush = (): boolean => {
    if (dels.length !== inss.length) return false
    for (let t = 0; t < dels.length; t++) {
      const si = map.get(dels[t]!)
      if (si == null) return false
      const bPrefix = LINE_PREFIX.exec(B[dels[t]!]!)![0]
      const aLine = A[inss[t]!]!
      if (!aLine.startsWith(bPrefix)) return false
      out[si] = LINE_PREFIX.exec(S[si]!)![0] + aLine.slice(bPrefix.length)
    }
    dels = []
    inss = []
    return true
  }
  for (const op of diff(B, A)) {
    if (op.k === 'del') dels.push(op.o)
    else if (op.k === 'ins') inss.push(op.c)
    else if (!flush()) return null
  }
  if (!flush()) return null
  const text = out.join(eol)
  return sameRendering(text, after) ? text : null
}

/**
 * Same mdast without positions, with whitespace runs inside text nodes
 * collapsed: a soft line break and a space render alike, so a source line
 * break the serializer joined (e.g. after a wikilink) may stay.
 */
function sameRendering(a: string, b: string): boolean {
  const norm = (text: string) =>
    JSON.stringify(processor.parse(text), function (this: Record<string, unknown>, k, v) {
      if (k === 'position') return undefined
      if (k === 'value' && this['type'] === 'text' && typeof v === 'string') return v.replace(/\s+/g, ' ')
      return v
    })
  return norm(a) === norm(b)
}

/**
 * Milkdown escapes `~`, `&`, `*` and `_` that need no escape (`\~47 days`, `P\&L`, `dir/\*.md`).
 * Drop each escape the source did not have, one at a time, when the block
 * still parses to the same tree.
 */
function dropAddedEscapes(text: string, source: string): string {
  let out = text
  for (const ch of ['~', '&', '*', '_']) {
    const esc = '\\' + ch
    const had = source.split(esc).length - 1
    let tries = 0
    for (let at = out.indexOf(esc); at >= 0 && out.split(esc).length - 1 > had && tries < 50; tries++) {
      const candidate = out.slice(0, at) + out.slice(at + 1)
      if (withoutPositions(candidate) === withoutPositions(out)) out = candidate
      else at += esc.length
      at = out.indexOf(esc, at)
    }
  }
  return out
}

/**
 * Milkdown writes an empty paragraph as the placeholder `<br />`; inside a
 * list item (Enter at the start of an item) that gives `10. <br />`. Unless
 * the source itself used `<br />`, write such an item as its bare marker and
 * an empty quote line as a bare `>`.
 */
function dropBrPlaceholders(text: string, source: string): string {
  if (!text.includes('<br />') || source.includes('<br')) return text
  return text.replace(/^((?:[ \t]*>)*[ \t]*(?:[-*+]|\d{1,9}[.)])?)[ \t]*<br \/>[ \t]*$/gm, (line, prefix: string) =>
    prefix.trim() === '' ? line : prefix.replace(/[ \t]+$/, ''),
  )
}

// ---------------------------------------------------------------------------
// List items

const MARKER = /^([ \t]*)([-*+]|\d{1,9}[.)])(?=[ \t]|$|\r?\n)/

interface SourceItem {
  from: number
  to: number
  /** Indentation + marker, e.g. `- ` without the space: `-`, `  *`, `3.`. */
  marker: string
}

/**
 * Item-level patch for an edited list unit, like `patchTable` for rows:
 * items whose node is unchanged keep their original source text (marker,
 * escapes, autolinks, nested content); only changed or new items are
 * serialized, and those take the original list's marker. Gaps between kept
 * neighbours are the original gaps; any other gap is the list's own item gap,
 * so a tight list stays tight. Returns null (caller uses the plain
 * serialization) when the source cannot be mapped item by item or the result
 * does not read back as the same list.
 */
function patchList(
  source: string,
  orig: Unit,
  origDoc: Node,
  cur: Unit,
  curDoc: Node,
  serializeItem: (d: Node, pos: number, node: Node) => string,
  eol: string,
): string | null {
  const ordered = orig.node.type.name === 'ordered_list'
  const origItems: { node: Node; pos: number }[] = []
  const curItems: { node: Node; pos: number }[] = []
  const collect = (u: Unit, into: { node: Node; pos: number }[]) =>
    u.parts.forEach((p) => p.node.forEach((item, off) => into.push({ node: item, pos: p.pos + 1 + off })))
  collect(orig, origItems)
  collect(cur, curItems)
  if (ordered && origItems.length !== curItems.length) return null
  // List attributes (spread, order) beyond the items themselves: rewrite whole.
  const attrsOf = (u: Unit) => JSON.stringify(stripVolatile(u.node.attrs))
  if (attrsOf(orig) !== attrsOf(cur)) return null

  // Source text of every original item.
  const lists = parseTop(source)
  if (lists.length !== orig.parts.length || lists.some((l) => l.type !== 'list')) return null
  const src: SourceItem[] = []
  let itemGap: string | null = null
  for (const list of lists) {
    const items = list.children ?? []
    const first = src.length
    for (const item of items) {
      const s = item.position?.start.offset
      const e = item.position?.end.offset
      if (s == null || e == null) return null
      const from = lineStart(source, s, src.length ? src[src.length - 1]!.to : 0)
      const marker = MARKER.exec(source.slice(from))
      if (!marker) return null
      src.push({ from, to: e, marker: marker[1]! + marker[2]! })
    }
    if (itemGap == null && items.length > 1) itemGap = source.slice(src[first]!.to, src[first + 1]!.from)
  }
  if (src.length !== origItems.length) return null
  const tight = lists.every((l) => !(l as { spread?: boolean }).spread)
  itemGap ??= tight ? eol : eol + eol
  if (src.length === 0) return null

  /** Fresh text of a current item with `marker` in place of Milkdown's. */
  const freshItem = (c: number, marker: string, original: string): string | null => {
    const { node, pos } = curItems[c]!
    const text = serializeItem(curDoc, pos, node)
    const m = MARKER.exec(text)
    if (!m) return null
    const delta = marker.length - (m[1]!.length + m[2]!.length)
    let lines = (marker + text.slice(m[0].length)).split(eol)
    if (delta !== 0) {
      // Keep continuation lines inside the item when the marker width changes.
      lines = lines.map((l, i) => (i === 0 || l === '' ? l : delta > 0 ? ' '.repeat(delta) + l : l.replace(new RegExp(`^ {0,${-delta}}`), '')))
    }
    return keepBareLinks(lines.join(eol), original)
  }

  /**
   * Line-level patch of one edited item (an item with nested lists, or a
   * multi-line item): when the item's source, the serialized original and
   * the serialized current item all have the same number of lines, a line
   * the edit did not change keeps its source text; a changed line takes the
   * fresh text with the source line's indentation and marker. Null when the
   * line counts differ (the caller writes the whole item fresh).
   */
  const patchItemLines = (original: string, origDoc: Node, a: { node: Node; pos: number }, curDoc: Node, b: { node: Node; pos: number }): string | null => {
    const srcLines = original.split(eol)
    const before = serializeItem(origDoc, a.pos, a.node).split(eol)
    const after = serializeItem(curDoc, b.pos, b.node).split(eol)
    if (srcLines.length !== before.length || after.length !== before.length) return null
    const indent = (l: string) => /^[ \t]*/.exec(l)![0]
    return srcLines
      .map((line, i) => {
        if (before[i] === after[i]) return line
        let next = after[i]!
        const sm = MARKER.exec(line)
        const nm = MARKER.exec(next)
        if (sm && nm && MARKER.test(before[i]!)) next = sm[1]! + sm[2]! + next.slice(nm[0].length)
        else next = indent(line) + next.slice(indent(next).length)
        return keepBareLinks(next, line)
      })
      .join(eol)
  }

  const out: { text: string; slot: number | null }[] = []
  const flush = (dels: number[], inss: number[]): boolean => {
    for (let t = 0; t < inss.length; t++) {
      const c = inss[t]!
      const o = t < dels.length ? dels[t]! : null
      if (o != null) {
        const a = origItems[o]!
        const b = curItems[c]!
        const original = source.slice(src[o]!.from, src[o]!.to)
        if (serializeItem(curDoc, b.pos, b.node) === serializeItem(origDoc, a.pos, a.node)) out.push({ text: original, slot: o })
        else {
          const text = patchItemLines(original, origDoc, a, curDoc, b) ?? freshItem(c, src[o]!.marker, source)
          if (text == null) return false
          out.push({ text, slot: o })
        }
      } else {
        // A new item takes the marker of the item before it (else the first).
        const prev = [...out].reverse().find((p) => p.slot != null)
        const text = freshItem(c, src[prev?.slot ?? 0]!.marker, source)
        if (text == null) return false
        out.push({ text, slot: null })
      }
    }
    return true
  }
  let dels: number[] = []
  let inss: number[] = []
  for (const op of diff(origItems.map((i) => keyOf(i.node)), curItems.map((i) => keyOf(i.node)))) {
    if (op.k === 'del') dels.push(op.o)
    else if (op.k === 'ins') inss.push(op.c)
    else {
      if (!flush(dels, inss)) return null
      dels = []
      inss = []
      out.push({ text: source.slice(src[op.o]!.from, src[op.o]!.to), slot: op.o })
    }
  }
  if (!flush(dels, inss)) return null
  if (out.length === 0) return null

  let text = source.slice(0, src[0]!.from)
  out.forEach((piece, k) => {
    const prev = out[k - 1]
    if (prev) text += prev.slot != null && piece.slot === prev.slot + 1 ? source.slice(src[prev.slot]!.to, src[piece.slot]!.from) : itemGap
    text += piece.text
  })
  text += source.slice(src[src.length - 1]!.to)

  // Read back: still lists of the same kind, one item per current item, and
  // a single tight source list stays a single list with the same tightness.
  const check = parseTop(text)
  if (check.some((l) => l.type !== 'list' || !!l.ordered !== ordered)) return null
  if (check.reduce((n, l) => n + (l.children?.length ?? 0), 0) !== curItems.length) return null
  if (lists.length === 1 && (check.length !== 1 || !!(check[0] as { spread?: boolean }).spread !== !tight)) return null
  return text
}

// ---------------------------------------------------------------------------
// Save

/** One alignment step: keep original `o` as current `c`, delete original `o`, insert current `c`. */
export type Op = { k: 'keep'; o: number; c: number } | { k: 'del'; o: number } | { k: 'ins'; c: number }

/**
 * Above this many edits (deleted + inserted blocks, after trimming the common
 * prefix and suffix) the alignment gives up and pairs the middle blocks by
 * position. Myers' trace costs O(D^2) memory and O((n+m)D) time, so this
 * bounds a save to a few MB and well under a second even for 100k blocks.
 */
const MAX_EDITS = 2000

/**
 * Minimal alignment of original keys `a` against current keys `b`
 * (Myers' O((n+m)D) diff, so memory grows with the number of edits, not with
 * the document size: edits far apart in a huge file stay cheap).
 * Exported for tests only.
 */
export function diff(a: readonly string[], b: readonly string[]): Op[] {
  let pre = 0
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++
  let suf = 0
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++
  const A = a.slice(pre, a.length - suf)
  const B = b.slice(pre, b.length - suf)

  const ops: Op[] = []
  for (let k = 0; k < pre; k++) ops.push({ k: 'keep', o: k, c: k })
  const middle = myers(A, B, MAX_EDITS)
  if (middle) {
    for (const op of middle) {
      if (op.k === 'keep') ops.push({ k: 'keep', o: pre + op.o, c: pre + op.c })
      else if (op.k === 'del') ops.push({ k: 'del', o: pre + op.o })
      else ops.push({ k: 'ins', c: pre + op.c })
    }
  } else {
    // Too many edits to align: one hunk. `flush` pairs its blocks by position
    // and still keeps the source of every pair that serializes the same.
    for (let i = 0; i < A.length; i++) ops.push({ k: 'del', o: pre + i })
    for (let j = 0; j < B.length; j++) ops.push({ k: 'ins', c: pre + j })
  }
  for (let k = suf; k > 0; k--) ops.push({ k: 'keep', o: a.length - k, c: b.length - k })
  return ops
}

/**
 * Myers' greedy shortest edit script. Returns null when more than `maxD`
 * edits are needed. Indices in the result are relative to `A` / `B`.
 */
function myers(A: readonly string[], B: readonly string[], maxD: number): Op[] | null {
  const n = A.length
  const m = B.length
  if (n === 0 || m === 0) {
    const ops: Op[] = []
    for (let i = 0; i < n; i++) ops.push({ k: 'del', o: i })
    for (let j = 0; j < m; j++) ops.push({ k: 'ins', c: j })
    return ops
  }
  const limit = Math.min(maxD, n + m)
  // v[k + off] = furthest x on diagonal k (y = x - k). trace[d] keeps the
  // values of diagonals -d..d after step d (index k + d) for the backtrack.
  const off = limit + 1
  const v = new Int32Array(2 * limit + 3)
  const trace: Int32Array[] = []
  let found = -1
  for (let d = 0; d <= limit && found < 0; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1]! < v[off + k + 1]!) ? v[off + k + 1]! : v[off + k - 1]! + 1
      let y = x - k
      while (x < n && y < m && A[x] === B[y]) {
        x++
        y++
      }
      v[off + k] = x
      if (x >= n && y >= m) found = d
    }
    trace.push(v.slice(off - d, off + d + 1))
  }
  if (found < 0) return null

  // Walk back from (n, m); collect ops in reverse.
  const rev: Op[] = []
  let x = n
  let y = m
  for (let d = found; d > 0; d--) {
    const prev = trace[d - 1]!
    const at = (k: number) => prev[k + d - 1]! // diagonal k at step d - 1
    const k = x - y
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1)) // came by an insertion
    const pk = down ? k + 1 : k - 1
    const px = at(pk)
    const py = px - pk
    const sx = down ? px : px + 1 // start of the snake after the edit
    while (x > sx) rev.push({ k: 'keep', o: --x, c: --y })
    if (down) rev.push({ k: 'ins', c: py })
    else rev.push({ k: 'del', o: px })
    x = px
    y = py
  }
  while (x > 0) rev.push({ k: 'keep', o: --x, c: --y })
  return rev.reverse()
}

/** One block of the output. */
interface Piece {
  text: string
  /** The current unit this piece writes. */
  unit: Unit
  /** Original block index whose place this piece takes (kept, or same-type replacement). */
  slot: number | null
  /** True when the text is the original source slice. */
  original: boolean
}

/**
 * Write the body for `doc` so that untouched blocks keep their original text.
 * `serializeBlock` is Milkdown's serializer applied to a doc (it is called with
 * one-block fragments, with multi-block fragments around a seam that did not
 * read back, and with the whole doc as a last resort).
 */
export function serializeWithSnapshot(snap: Snapshot, doc: Node, serializeBlock: (fragmentDoc: Node) => string): string {
  const { body, blocks, eol } = snap
  const fresh = (text: string) => {
    const t = text.replace(/\n+$/, '')
    return eol === '\n' ? t : t.replace(/\r?\n/g, eol)
  }
  const serialize = (d: Node, pos: number, end: number) => fresh(serializeBlock(d.cut(pos, end)))
  // A lone empty paragraph serializes to nothing, which would let its
  // neighbours run together (two lists merge); in a whole document Milkdown
  // writes it as its empty-line placeholder `<br />`, so do the same.
  const serializeUnit = (d: Node, u: Unit) => {
    // A list unit that spans a dropped empty paragraph is one list on disk.
    const contiguous = u.parts.reduce((n, p) => n + p.node.nodeSize, 0) === u.end - u.pos
    const text = contiguous ? serialize(d, u.pos, u.end) : fresh(serializeBlock(d.type.create(d.attrs, u.node)))
    return text === '' && isEmptyParagraph(u.node) ? '<br />' : text
  }
  const serializeItem = (d: Node, pos: number, node: Node) => serialize(d, pos, pos + node.nodeSize)

  const all: { node: Node; pos: number }[] = []
  doc.forEach((node, pos) => all.push({ node, pos }))
  const keys = blocks.map((b) => b.key)
  let top = all
  let cur = unitsOf(top)
  let ops = diff(
    keys,
    cur.map((c) => c.key),
  )
  // Empty paragraphs the user made (Enter, Enter) have no Markdown form; written
  // as `<br />` they would put raw HTML in the file. Drop every empty paragraph
  // that does not stand for an original block, then align again, so the two
  // halves of a list split this way rejoin into the original list.
  const keptEmpty = new Set<number>()
  for (const op of ops) if (op.k === 'keep' && isEmptyParagraph(cur[op.c]!.node)) keptEmpty.add(cur[op.c]!.pos)
  if (all.some((t) => isEmptyParagraph(t.node) && !keptEmpty.has(t.pos))) {
    top = all.filter((t) => !isEmptyParagraph(t.node) || keptEmpty.has(t.pos))
    cur = unitsOf(top)
    ops = diff(
      keys,
      cur.map((c) => c.key),
    )
  }
  /** Final touches on rewritten text: no new `\~` / `\&`, no `<br />` item placeholders. */
  const polish = (text: string, source: string) => dropAddedEscapes(dropBrPlaceholders(text, source), source)

  // Walk the ops; inside each hunk (dels + inss between keeps) pair deleted
  // and inserted blocks in order. A pair of the same type takes the deleted
  // block's slot (so it keeps both original gaps); if it also serializes to
  // the same markdown, it is unchanged after all and keeps its source.
  const pieces: Piece[] = []
  const flush = (dels: number[], inss: number[]) => {
    let hunk: string | null = null
    const hunkSource = () => (hunk ??= dels.map((d) => body.slice(blocks[d]!.from, blocks[d]!.to)).join(eol + eol))
    inss.forEach((c, t) => {
      const unit = cur[c]!
      const { node } = unit
      const o = t < dels.length ? dels[t]! : null
      const orig = o == null ? null : blocks[o]!
      if (orig && orig.node.type === node.type) {
        const source = body.slice(orig.from, orig.to)
        const text = serializeUnit(doc, unit)
        if (text === serializeUnit(snap.doc, orig)) pieces.push({ text: source, unit, slot: o, original: true })
        else {
          // Tables and lists are one top-level block; keep their untouched rows' / items' bytes.
          let patched: string | null = null
          if (node.type.name === 'table' && unit.parts.length === 1 && orig.parts.length === 1) patched = patchTable(source, orig.node, node, text)
          else if (isList(node)) patched = patchList(source, orig, snap.doc, unit, doc, serializeItem, eol)
          else if (node.type.name === 'blockquote' || node.type.name === 'paragraph') patched = patchLines(source, serializeUnit(snap.doc, orig), text, eol)
          pieces.push({ text: polish(patched ?? keepBareLinks(text, source), source), unit, slot: o, original: false })
        }
      } else {
        // An unpaired new block. A list here is usually part of a list the
        // user split (Enter, Enter between items; Shift-Tab out of one): patch
        // it against a list of the same type deleted in this hunk so its
        // untouched items keep their source lines and marker.
        const text = serializeUnit(doc, unit)
        const donor = isList(node) ? dels.find((d) => blocks[d]!.node.type === node.type) : undefined
        const patched = donor == null ? null : patchList(body.slice(blocks[donor]!.from, blocks[donor]!.to), blocks[donor]!, snap.doc, unit, doc, serializeItem, eol)
        pieces.push({ text: polish(patched ?? keepBareLinks(text, hunkSource()), hunkSource()), unit, slot: null, original: false })
      }
    })
  }
  let dels: number[] = []
  let inss: number[] = []
  for (const op of ops) {
    if (op.k === 'del') dels.push(op.o)
    else if (op.k === 'ins') inss.push(op.c)
    else {
      flush(dels, inss)
      dels = []
      inss = []
      const b = blocks[op.o]!
      pieces.push({ text: body.slice(b.from, b.to), unit: cur[op.c]!, slot: op.o, original: true })
    }
  }
  flush(dels, inss)

  // Empty paragraphs at the very end that are not original blocks are editor
  // artefacts (trailing plugin, empty document): never write them.
  while (pieces.length && !pieces[pieces.length - 1]!.original && isEmptyParagraph(pieces[pieces.length - 1]!.unit.node)) pieces.pop()

  const gapAfter = (o: number) => (o + 1 < blocks.length ? body.slice(blocks[o]!.to, blocks[o + 1]!.from) : null)
  /**
   * The text between pieces[idx - 1] and pieces[idx]. Original gaps are
   * reused wherever the source had one at that place:
   * - untouched or in-place-edited neighbours keep the gap between them;
   * - across deleted blocks, the gap after the left neighbour (else the one
   *   before the right neighbour) survives, so one gap goes with each block;
   * - after inserted blocks, the right neighbour keeps the gap it had before
   *   it, and the inserted block gets a blank line before it.
   * A gap without a blank line (e.g. "# H\ntext") is used on the first
   * attempt only; `safe` (after a failed verify) requires a blank line,
   * except between two untouched source neighbours.
   */
  const separator = (idx: number, safe: boolean): string => {
    const prev = pieces[idx - 1]!
    const p = pieces[idx]!
    const ok = (g: string | null, trusted: boolean): g is string => g != null && (trusted || !safe || hasBlankLine(g))
    if (p.slot == null) return eol + eol
    if (prev.slot != null) {
      if (p.slot === prev.slot + 1) {
        const g = gapAfter(prev.slot)
        return ok(g, prev.original && p.original) ? g : eol + eol
      }
      if (p.slot > prev.slot) {
        const left = gapAfter(prev.slot)
        if (ok(left, false)) return left
        const right = gapAfter(p.slot - 1)
        return ok(right, false) ? right : eol + eol
      }
      return eol + eol
    }
    // prev is new: find the nearest slotted piece before the inserted run.
    let k = idx - 1
    while (k >= 0 && pieces[k]!.slot == null) k--
    const anchor = k >= 0 ? pieces[k]!.slot! : -1
    if (anchor === p.slot - 1 && anchor >= 0) {
      const g = gapAfter(anchor)
      return ok(g, false) ? g : eol + eol
    }
    return eol + eol
  }
  /**
   * Join the pieces. `runs` (optional) marks pieces to be serialized together
   * as one multi-block fragment, so Milkdown's serializer applies its own
   * adjacency rules there (e.g. a different bullet marker so two lists do not
   * merge).
   */
  const assemble = (safe: boolean, runs?: readonly boolean[]) => {
    let out = snap.leading
    for (let idx = 0; idx < pieces.length; idx++) {
      if (idx > 0) out += separator(idx, safe)
      if (!runs?.[idx]) {
        out += pieces[idx]!.text
        continue
      }
      let last = idx
      while (last + 1 < pieces.length && runs[last + 1]) last++
      out += serialize(doc, pieces[idx]!.unit.pos, pieces[last]!.unit.end)
      idx = last
    }
    return out + snap.tail
  }

  // Verify: the result must parse into the blocks we meant to write. Reused
  // text can read differently next to a new neighbour (two lists with the
  // same marker merge, a paragraph swallows a lazy line).
  // A list unit may stand for several source lists (kept "- a" + "* b"), so
  // its piece is counted by parsing it alone.
  const expected = (p: Piece) =>
    isList(p.unit.node) && (!p.original || p.unit.parts.length > 1 || (p.slot != null && blocks[p.slot]!.parts.length > 1)) ? parseTop(p.text).length : 1
  const verify = (text: string) => {
    const md = parseTop(text)
    let k = 0
    for (const p of pieces) {
      const n = expected(p)
      for (let i = 0; i < n; i++, k++) if (!md[k] || !compatible(md[k]!.type, p.unit.node.type.name)) return false
    }
    return k === md.length
  }
  if (pieces.every((p) => p.original) && pieces.length === blocks.length) return assemble(false)
  let result = assemble(false)
  if (verify(result)) return result
  result = assemble(true)
  if (verify(result)) return result
  // Serialize every rewritten piece, and both sides of every junction that
  // was not a junction in the source, in runs. Untouched stretches keep
  // their bytes; only the blocks around the bad seam are reformatted.
  const runs = pieces.map((p) => !p.original)
  pieces.forEach((p, idx) => {
    const prev = pieces[idx - 1]
    if (prev && !(prev.slot != null && p.slot === prev.slot + 1)) runs[idx - 1] = runs[idx] = true
  })
  result = assemble(true, runs)
  if (verify(result)) return result
  // Last resort: whole-document serialization, keeping the outer whitespace.
  const whole = fresh(serializeBlock(doc))
  return (blocks.length ? snap.leading : '') + whole + snap.tail
}
