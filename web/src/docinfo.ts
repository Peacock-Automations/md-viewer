// Read-only views of the ProseMirror document for the shell (CONTRACT.md phase 2):
// outline, stats and plain text. Kit-free and DOM-free so the jsdom tests can use it.

import type { Mark, Node as PMNode } from '@milkdown/kit/prose/model'

export interface OutlineItem {
  level: 1 | 2 | 3
  text: string
  index: number
}

export interface Stats {
  words: number
  chars: number
  readingMinutes: number
}

/** Words per minute for the reading-time estimate. */
const READING_WPM = 230

/** Plain text of an inline run: atoms (wikilinks, images, breaks) contribute their visible text. */
export function inlineText(node: PMNode, withLinkUrls = false): string {
  let out = ''
  let openLink: { href: string; text: string } | null = null
  const flushLink = (): void => {
    if (!openLink) return
    const { href, text } = openLink
    out += text
    const bare = href.replace(/^mailto:/i, '')
    if (withLinkUrls && href && href !== text && bare !== text && !href.startsWith('#')) out += ` (${href})`
    openLink = null
  }
  node.forEach((child) => {
    const link = child.marks.find((m: Mark) => m.type.name === 'link')
    const href = link ? String(link.attrs.href ?? '') : ''
    if (openLink && (!link || openLink.href !== href)) flushLink()
    const piece = leafText(child)
    if (link) {
      if (!openLink) openLink = { href, text: '' }
      openLink.text += piece
    } else out += piece
  })
  flushLink()
  return out
}

function leafText(node: PMNode): string {
  if (node.isText) return node.text ?? ''
  switch (node.type.name) {
    case 'wikilink':
      return String(node.attrs.label ?? node.attrs.target ?? '')
    case 'image':
      return String(node.attrs.alt ?? '')
    case 'hardbreak':
      return '\n'
    case 'html':
      return String(node.attrs.value ?? '')
    default:
      return node.isLeaf ? '' : inlineText(node)
  }
}

/** H1 to H3 of the body in document order; `index` is the shared heading numbering. */
export function outline(doc: PMNode): OutlineItem[] {
  const items: OutlineItem[] = []
  doc.descendants((node) => {
    if (node.type.name === 'heading') {
      const level = Number(node.attrs.level)
      if (level >= 1 && level <= 3) {
        items.push({ level: level as 1 | 2 | 3, text: inlineText(node).replace(/\s+/g, ' ').trim(), index: items.length })
      }
      return false
    }
    // Headings only appear as blocks; inline content holds none.
    return !node.isTextblock
  })
  return items
}

/** Body with Markdown syntax stripped (CONTRACT.md `mdv.plainText`). */
export function plainText(doc: PMNode): string {
  const blocks = blockLines(doc, 0, true)
  const text = joinBlocks(blocks)
  return text ? `${text}\n` : ''
}

/** Plain text without list markers, for counting. */
function countingText(doc: PMNode): string {
  return joinBlocks(blockLines(doc, 0, false))
}

export function stats(doc: PMNode): Stats {
  const text = countingText(doc)
  const words = (text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) ?? []).length
  let chars = 0
  for (const ch of text) if (ch !== '\n' && ch !== '\r') chars++
  return { words, chars, readingMinutes: words === 0 ? 0 : Math.ceil(words / READING_WPM) }
}

type Block = string[]

function joinBlocks(blocks: Block[]): string {
  return blocks
    .map((lines) => lines.join('\n'))
    .filter((b) => b.length > 0)
    .join('\n\n')
}

/** Each child block of `parent` as its lines. `markers` adds list/task prefixes and link urls. */
function blockLines(parent: PMNode, depth: number, markers: boolean): Block[] {
  const out: Block[] = []
  parent.forEach((node) => {
    out.push(...nodeLines(node, depth, markers))
  })
  return out
}

function nodeLines(node: PMNode, depth: number, markers: boolean): Block[] {
  switch (node.type.name) {
    case 'paragraph':
    case 'heading':
      return [inlineText(node, markers).split('\n')]
    case 'code_block':
      return [node.textContent.split('\n')]
    case 'hr':
      return []
    case 'html':
      return [String(node.attrs.value ?? '').split('\n')]
    case 'blockquote':
      return [indent(blockLines(node, depth, markers), '  ')]
    case 'bullet_list':
    case 'ordered_list':
      return [listLines(node, markers)]
    case 'table':
      return [tableLines(node, markers)]
    default:
      if (node.isTextblock) return [inlineText(node, markers).split('\n')]
      if (node.isLeaf) return []
      return blockLines(node, depth, markers)
  }
}

function indent(blocks: Block[], prefix: string): Block {
  const lines: string[] = []
  blocks.forEach((b, i) => {
    if (i > 0) lines.push('')
    for (const line of b) lines.push(line ? prefix + line : line)
  })
  return lines
}

function listLines(list: PMNode, markers: boolean): Block {
  const lines: string[] = []
  const ordered = list.type.name === 'ordered_list'
  const start = Number(list.attrs.order ?? 1) || 1
  list.forEach((item, _offset, i) => {
    let marker = ''
    if (markers) {
      const checked = item.attrs.checked
      if (checked === true) marker = '[x] '
      else if (checked === false) marker = '[ ] '
      else marker = ordered ? `${start + i}. ` : '- '
    }
    const pad = ' '.repeat(marker.length || 2)
    let first = true
    item.forEach((child) => {
      // A nested list sits directly under its item; other blocks of a loose item get a gap.
      const nested = child.type.name.endsWith('_list')
      for (const b of nodeLines(child, 0, markers)) {
        if (!first && !nested) lines.push('')
        for (const line of b) {
          if (first) {
            lines.push(marker + line)
            first = false
          } else lines.push(line ? (nested ? '  ' : pad) + line : line)
        }
      }
    })
    if (first) lines.push(marker.trimEnd())
  })
  return lines
}

function tableLines(table: PMNode, markers: boolean): Block {
  const lines: string[] = []
  table.forEach((row) => {
    const cells: string[] = []
    row.forEach((cell) => {
      cells.push(joinBlocks(blockLines(cell, 0, markers)).replace(/\s*\n\s*/g, ' '))
    })
    lines.push(cells.join('\t'))
  })
  return lines
}
