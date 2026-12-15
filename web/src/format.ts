// Toolbar formatting commands (CONTRACT.md "mdv.format").
//
// Kit-only on purpose (no CSS, no Crepe imports) so the jsdom tests can bundle
// it. Every command returns false without dispatching when it would not change
// the document: a toolbar click must never dirty an untouched file.

import { commandsCtx, editorViewCtx } from '@milkdown/kit/core'
import type { Ctx } from '@milkdown/kit/ctx'
import {
  codeBlockSchema,
  headingSchema,
  hrSchema,
  paragraphSchema,
  toggleBlockquoteCommand,
  toggleBulletListCommand,
  toggleEmphasisCommand,
  toggleInlineCodeCommand,
  toggleOrderedListCommand,
  toggleStrongCommand,
} from '@milkdown/kit/preset/commonmark'
import { createTable, toggleStrikethroughCommand, toggleTaskListCommand } from '@milkdown/kit/preset/gfm'
import type { Node as PMNode, NodeType } from '@milkdown/kit/prose/model'
import { Selection, TextSelection, type Transaction } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'

export const FORMAT_COMMANDS = [
  'body',
  'h1',
  'h2',
  'h3',
  'bold',
  'italic',
  'strike',
  'code',
  'link',
  'bullet',
  'ordered',
  'task',
  'quote',
  'table',
  'codeblock',
  'divider',
] as const

export type FormatCommand = (typeof FORMAT_COMMANDS)[number]

export function isFormatCommand(cmd: unknown): cmd is FormatCommand {
  return typeof cmd === 'string' && (FORMAT_COMMANDS as readonly string[]).includes(cmd)
}

export interface FormatOptions {
  /** Opens the link editor / removes a link (Crepe's link tooltip); absent in tests. */
  toggleLink?: (ctx: Ctx) => boolean
}

/** Run one toolbar command. Caller checks editability first; this re-checks the view. */
export function runFormat(ctx: Ctx, cmd: string, options: FormatOptions = {}): boolean {
  if (!isFormatCommand(cmd)) return false
  const view = ctx.get(editorViewCtx)
  if (!view.editable) return false
  const commands = ctx.get(commandsCtx)
  const call = (fn: () => boolean): boolean => {
    try {
      return fn()
    } catch {
      return false
    }
  }
  switch (cmd) {
    case 'body':
      return setTextblock(view, paragraphSchema.type(ctx), {})
    case 'h1':
    case 'h2':
    case 'h3':
      return setTextblock(view, headingSchema.type(ctx), { level: Number(cmd.slice(1)) })
    case 'bold':
      return call(() => commands.call(toggleStrongCommand.key))
    case 'italic':
      return call(() => commands.call(toggleEmphasisCommand.key))
    case 'strike':
      return call(() => commands.call(toggleStrikethroughCommand.key))
    case 'code':
      return call(() => commands.call(toggleInlineCodeCommand.key))
    case 'link':
      return options.toggleLink ? call(() => options.toggleLink!(ctx)) : false
    case 'bullet':
      return call(() => commands.call(toggleBulletListCommand.key))
    case 'ordered':
      return call(() => commands.call(toggleOrderedListCommand.key))
    case 'task':
      return call(() => commands.call(toggleTaskListCommand.key))
    case 'quote':
      return call(() => commands.call(toggleBlockquoteCommand.key))
    case 'codeblock':
      return toggleCodeBlock(ctx, view)
    case 'table':
      return insertBlockAfter(view, createTable(ctx, 3, 3))
    case 'divider': {
      const hr = hrSchema.type(ctx).create()
      return insertBlockAfter(view, hr)
    }
  }
  return false
}

/**
 * Set every selected textblock (paragraph or heading) to `type`/`attrs`.
 * Blocks that already match are skipped, so an H2 on an H2 dispatches nothing.
 * Code blocks are left alone, and table cells never become headings (GFM
 * tables cannot hold them).
 */
function setTextblock(view: EditorView, type: NodeType, attrs: Record<string, unknown>): boolean {
  const { state } = view
  const { from, to } = state.selection
  const tr = state.tr
  let changed = false
  state.doc.nodesBetween(from, to, (node, pos, parent, index) => {
    if (!node.isTextblock) return true
    if (node.type.spec.code) return false
    if (!matchesHeadingOrParagraph(node)) return false
    if (node.type === type && Object.entries(attrs).every(([k, v]) => node.attrs[k] === v)) return false
    if (parent && !parent.canReplaceWith(index, index + 1, type)) return false
    if (type.name === 'heading' && insideTable(state.doc, pos)) return false
    tr.setNodeMarkup(pos, type, type.name === 'heading' ? { ...attrs } : null, node.marks)
    changed = true
    return false
  })
  if (!changed) return false
  view.dispatch(tr.scrollIntoView())
  return true
}

function matchesHeadingOrParagraph(node: PMNode): boolean {
  return node.type.name === 'paragraph' || node.type.name === 'heading'
}

function insideTable(doc: PMNode, pos: number): boolean {
  const $pos = doc.resolve(pos)
  for (let d = $pos.depth; d > 0; d--) {
    const role = $pos.node(d).type.spec.tableRole
    if (role) return true
  }
  return false
}

/** Paragraph/heading -> code block (text kept); code block -> paragraph. */
function toggleCodeBlock(ctx: Ctx, view: EditorView): boolean {
  const { state } = view
  const { $from } = state.selection
  const code = codeBlockSchema.type(ctx)
  const parent = $from.parent
  if ($from.depth < 1) return false
  if (parent.type === code) {
    const pos = $from.before()
    const paragraph = paragraphSchema.type(ctx)
    const lines = parent.textContent.split('\n')
    const blocks = lines.map((line) => paragraph.create(null, line ? state.schema.text(line) : null))
    const tr = state.tr.replaceWith(pos, pos + parent.nodeSize, blocks)
    tr.setSelection(TextSelection.near(tr.doc.resolve(pos + 1)))
    view.dispatch(tr.scrollIntoView())
    return true
  }
  if (!matchesHeadingOrParagraph(parent) || insideTable(state.doc, $from.pos)) return false
  // Atoms (wikilinks, images) have no plain-text spelling here: refuse rather than drop them.
  let atoms = false
  parent.forEach((child) => {
    if (!child.isText && child.type.name !== 'hardbreak') atoms = true
  })
  if (atoms) return false
  // The container must accept a code block in this slot (a list item's first child must stay a paragraph).
  const container = $from.node($from.depth - 1)
  const slot = $from.index($from.depth - 1)
  if (!container.canReplaceWith(slot, slot + 1, code)) return false
  const pos = $from.before()
  let source = ''
  parent.forEach((child) => {
    source += child.isText ? child.text ?? '' : '\n'
  })
  const block = code.create({ language: '' }, source ? state.schema.text(source) : null)
  const tr = state.tr.replaceWith(pos, pos + parent.nodeSize, block)
  tr.setSelection(TextSelection.near(tr.doc.resolve(pos + 1)))
  view.dispatch(tr.scrollIntoView())
  return true
}

/**
 * Insert a block after the top-level block that holds the selection; an empty
 * top-level paragraph is replaced instead. Never splits the block the caret is in.
 */
function insertBlockAfter(view: EditorView, node: PMNode): boolean {
  const { state } = view
  const { doc, selection } = state
  let tr = state.tr
  let insertAt: number
  if (doc.childCount === 0) {
    insertAt = 0
  } else {
    const $from = selection.$from
    const top = $from.depth >= 1 ? $from.before(1) : Math.min($from.pos, doc.content.size)
    const topNode = $from.depth >= 1 ? $from.node(1) : doc.nodeAt(top)
    if (topNode && topNode.type.name === 'paragraph' && topNode.content.size === 0) {
      tr = tr.replaceWith(top, top + topNode.nodeSize, node)
      insertAt = top
      return finishInsert(view, tr, insertAt)
    }
    insertAt = topNode ? top + topNode.nodeSize : doc.content.size
  }
  tr = tr.insert(insertAt, node)
  return finishInsert(view, tr, insertAt)
}

function finishInsert(view: EditorView, tr: Transaction, at: number): boolean {
  const sel = Selection.findFrom(tr.doc.resolve(Math.min(at + 1, tr.doc.content.size)), 1, true)
  if (sel) tr.setSelection(sel)
  view.dispatch(tr.scrollIntoView())
  return true
}
