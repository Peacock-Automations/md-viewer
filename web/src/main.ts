// MD Viewer web editor entry. Implements `window.mdv` per CONTRACT.md.
//
// Editor: Crepe (Milkdown) assembled with CrepeBuilder so only the features we
// ship are bundled (no LaTeX/katex, no AI, no image-block upload UI).
// Fidelity: the body is parsed without its frontmatter; saving re-attaches the
// frontmatter byte for byte and serializes through ./fidelity's block patcher.

import '@milkdown/crepe/theme/common/prosemirror.css'
import '@milkdown/crepe/theme/common/reset.css'
import '@milkdown/crepe/theme/common/block-edit.css'
import '@milkdown/crepe/theme/common/code-mirror.css'
import '@milkdown/crepe/theme/common/cursor.css'
import '@milkdown/crepe/theme/common/link-tooltip.css'
import '@milkdown/crepe/theme/common/list-item.css'
import '@milkdown/crepe/theme/common/placeholder.css'
import '@milkdown/crepe/theme/common/toolbar.css'
import '@milkdown/crepe/theme/common/table.css'
import './theme.css'

import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { tags as t } from '@lezer/highlight'
import { CrepeBuilder } from '@milkdown/crepe/builder'
import { blockEdit } from '@milkdown/crepe/feature/block-edit'
import { codeMirror } from '@milkdown/crepe/feature/code-mirror'
import { cursor } from '@milkdown/crepe/feature/cursor'
import { linkTooltip } from '@milkdown/crepe/feature/link-tooltip'
import { listItem } from '@milkdown/crepe/feature/list-item'
import { placeholder } from '@milkdown/crepe/feature/placeholder'
import { table } from '@milkdown/crepe/feature/table'
import { toolbar } from '@milkdown/crepe/feature/toolbar'
import { commandsCtx, editorViewCtx, editorViewOptionsCtx, serializerCtx } from '@milkdown/kit/core'
import { toggleLinkCommand } from '@milkdown/kit/component/link-tooltip'
import { trailingConfig } from '@milkdown/kit/plugin/trailing'
import { uploadConfig } from '@milkdown/kit/plugin/upload'
import type { Node as PMNode } from '@milkdown/kit/prose/model'
import { liftListItem, sinkListItem } from '@milkdown/kit/prose/schema-list'
import { Plugin, PluginKey } from '@milkdown/kit/prose/state'
import { fixTables, goToNextCell } from '@milkdown/kit/prose/tables'
import { Decoration, DecorationSet, type EditorView } from '@milkdown/kit/prose/view'
import { $prose } from '@milkdown/kit/utils'

import { installErrorForwarding, log, post } from './bridge'
import { ColumnWidths } from './colwidths'
import { outline as buildOutline, plainText as buildPlainText, stats as buildStats } from './docinfo'
import { exportHTML as buildExportHTML, isShortToken } from './export'
import { createSnapshot, hasRaggedTable, serializeWithSnapshot, splitFrontmatter } from './fidelity'
import { FindBar } from './find'
import { isMermaid, lightDiagrams, renderPreview as renderDiagram, syncDiagramAppearance } from './mermaid'
import { runFormat } from './format'
import { DEFAULT_EDITOR, editorFlags, settingsCss, type Settings } from './settings'
import { wikilink } from './wikilink'

type Snapshot = NonNullable<ReturnType<typeof createSnapshot>>

interface LoadArgs {
  text: string
  path: string | null
  readOnly: boolean
  /** Display column widths by tableKey (CONTRACT.md phase 3). */
  columnWidths?: Record<string, number[]>
}

export interface MdvApi {
  load(args: LoadArgs): void
  getText(): string
  setReadOnly(readOnly: boolean): void
  find(): void
  findNext(): void
  findPrev(): void
  externalChange(): void
  format(cmd: string): boolean
  scrollToHeading(index: number): void
  exportHTML(): Promise<string>
  exportHTMLPlain(): string
  plainText(): string
  setSidebar(visible: boolean): void
  applySettings(settings: Settings): void
  resetColumnWidths(): void
}

declare global {
  interface Window {
    mdv: MdvApi
  }
}

// ---------------------------------------------------------------------------
// Document state

interface DocState {
  /** Full file text as loaded (bom + frontmatter + body). */
  original: string
  /** Leading U+FEFF (UTF-8 BOM) or ''; kept out of the parser, written back on save. */
  bom: string
  frontmatter: string
  body: string
  path: string | null
  /** Block map from ./fidelity; null means the doc cannot be patched safely. */
  snapshot: Snapshot | null
  /** ProseMirror doc right after load: the clean state for dirty tracking. */
  baseline: PMNode | null
}

const doc: DocState = { original: '', bom: '', frontmatter: '', body: '', path: null, snapshot: null, baseline: null }
let shellReadOnly = false
let editAnyway = false
/** Last dirty state posted to the shell; null forces the next change to post again. */
let dirty: boolean | null = false
let crepe: CrepeBuilder | null = null
/** Serializes loads: each load waits for the previous editor to be created. */
let loadChain: Promise<void> = Promise.resolve()
let loadGeneration = 0
/** Last `state.canFormat` posted to the shell. */
let canFormat = false

// ---------------------------------------------------------------------------
// DOM scaffold

const app = document.getElementById('app') ?? document.body

const top = el('div', 'mdv-top')
const toolbarRow = el('div', 'mdv-toolbar')
const modeLabel = el('span', 'mdv-mode')
// "Open in VS Code" lives in the native toolbar; this row only shows the mode.
toolbarRow.append(modeLabel)
toolbarRow.hidden = true

const externalBar = el('div', 'mdv-bar mdv-bar-external')
externalBar.setAttribute('role', 'status')
externalBar.append(
  textSpan('Changed on disk.', 'mdv-bar-text'),
  button('Reload (lose edits)', 'mdv-button', () => {
    externalBar.hidden = true
    post({ type: 'reload' })
  }),
  button('Keep mine', 'mdv-button mdv-button-quiet', () => {
    externalBar.hidden = true
  }),
)
externalBar.hidden = true

const readOnlyBar = el('div', 'mdv-bar mdv-bar-readonly')
readOnlyBar.setAttribute('role', 'status')
readOnlyBar.append(
  textSpan('Editing would reformat this file.', 'mdv-bar-text'),
  button('Edit anyway', 'mdv-button', () => {
    editAnyway = true
    post({ type: 'editAnyway' })
    log('info', `Edit anyway accepted for ${doc.path ?? 'untitled'}`)
    applyEditable()
    focusEditor()
  }),
)
readOnlyBar.hidden = true

const findBar = new FindBar(() => editorHost.querySelector<HTMLElement>('.ProseMirror'))
top.append(toolbarRow, externalBar, readOnlyBar, findBar.element)

const page = el('main', 'mdv-page')
const props = document.createElement('details')
props.className = 'mdv-props'
props.hidden = true
const editorHost = el('div', 'mdv-editor')
page.append(props, editorHost)
app.append(top, page)

// An image that fails to load (error events do not bubble: capture them).
editorHost.addEventListener(
  'error',
  (event) => {
    const img = event.target
    if (!(img instanceof HTMLImageElement) || !img.closest('.ProseMirror')) return
    const src = img.getAttribute('src')
    if (!src || brokenImages.has(src)) return
    brokenImages.add(src)
    crepe?.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx)
      view.dispatch(view.state.tr.setMeta(brokenImagesKey, true).setMeta('addToHistory', false))
    })
  },
  true,
)

// A table row/column handle takes focus out of the editor; give it back so
// Cmd+Z undoes the handle's action at once. Capture phase: the click never
// bubbles out of the table block. The handle hides itself (dropping focus to
// the body) just after its click, so refocus one frame later.
editorHost.addEventListener(
  'click',
  (event) => {
    if (!(event.target instanceof Element) || !event.target.closest('.milkdown-table-block .handle')) return
    requestAnimationFrame(() =>
      setTimeout(() => {
        crepe?.editor.action((ctx) => {
          const view = ctx.get(editorViewCtx)
          if (view.editable) view.focus()
        })
      }),
    )
  },
  true,
)

// ---------------------------------------------------------------------------
// Editor

// Syntax colours come from CSS variables so one style serves light and dark.
const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.controlKeyword, t.operatorKeyword], color: 'var(--mdv-syn-keyword)' },
  { tag: [t.string, t.special(t.string), t.regexp], color: 'var(--mdv-syn-string)' },
  { tag: [t.number, t.bool, t.null, t.atom], color: 'var(--mdv-syn-number)' },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: 'var(--mdv-syn-comment)', fontStyle: 'italic' },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.labelName], color: 'var(--mdv-syn-function)' },
  { tag: [t.typeName, t.className, t.namespace, t.tagName], color: 'var(--mdv-syn-type)' },
  { tag: [t.propertyName, t.attributeName], color: 'var(--mdv-syn-property)' },
  { tag: [t.heading], color: 'var(--mdv-syn-keyword)', fontWeight: '600' },
  { tag: [t.link, t.url], color: 'var(--mdv-syn-string)', textDecoration: 'underline' },
  { tag: [t.meta, t.processingInstruction], color: 'var(--mdv-syn-comment)' },
  { tag: t.invalid, color: 'var(--mdv-danger)' },
])

/** ProseMirror plugin that reports every doc change (dirty tracking, find refresh). */
const changeWatcher = $prose(
  () =>
    new Plugin({
      key: new PluginKey('MDV_CHANGE_WATCHER'),
      view: () => ({
        update: (view, prevState) => {
          if (view.state.doc !== prevState.doc) onDocChanged(view.state.doc)
        },
      }),
    }),
)

/**
 * Tab / Shift-Tab: indent or outdent a list item, move between table cells,
 * and otherwise do nothing. Crepe's indent plugin would insert spaces, which
 * save as `&#x20;` at the start of a paragraph or as a hard break at a line end.
 * Runs as a direct view prop, so before every plugin keymap. Code blocks
 * (CodeMirror) handle their own keys and never reach it.
 */
function handleTab(view: EditorView, event: KeyboardEvent): boolean {
  if (event.key !== 'Tab' || event.metaKey || event.ctrlKey || event.altKey) return false
  const { state } = view
  const { $from } = state.selection
  for (let d = $from.depth; d > 0; d--) {
    const name = $from.node(d).type.name
    if (name === 'table_cell' || name === 'table_header') {
      goToNextCell(event.shiftKey ? -1 : 1)(state, view.dispatch)
      return true
    }
    if (name === 'list_item') {
      const item = state.schema.nodes['list_item']!
      ;(event.shiftKey ? liftListItem(item) : sinkListItem(item))(state, view.dispatch)
      return true
    }
  }
  return true
}

// ---------------------------------------------------------------------------
// Images that cannot be shown (missing, outside the folder, remote: blocked by
// the CSP) are replaced on screen by their alt text, like the HTML export.
// Decorations only: the doc is never touched, so this cannot make it dirty.

const brokenImages = new Set<string>()
const brokenImagesKey = new PluginKey<DecorationSet>('MDV_BROKEN_IMAGES')

function brokenImageDecorations(root: PMNode): DecorationSet {
  if (brokenImages.size === 0) return DecorationSet.empty
  const decorations: Decoration[] = []
  root.descendants((node, pos) => {
    if (node.type.name !== 'image' && node.type.name !== 'image-block') return true
    const src = String(node.attrs['src'] ?? '')
    if (!brokenImages.has(src)) return false
    const alt = String(node.attrs['alt'] || node.attrs['caption'] || '').trim()
    const label = alt ? `Image not shown: ${alt}` : 'Image not shown'
    decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: 'mdv-img-missing' }))
    decorations.push(
      Decoration.widget(
        pos,
        () => {
          const span = el('span', 'mdv-img-alt mdv-skip-find')
          span.contentEditable = 'false'
          span.textContent = label
          span.title = src
          return span
        },
        { side: -1, key: `mdv-img-alt:${src}:${label}`, ignoreSelection: true },
      ),
    )
    return false
  })
  return DecorationSet.create(root, decorations)
}

const brokenImagePlugin = $prose(
  () =>
    new Plugin<DecorationSet>({
      key: brokenImagesKey,
      state: {
        init: (_, state) => brokenImageDecorations(state.doc),
        apply: (tr, set) => (tr.getMeta(brokenImagesKey) || (tr.docChanged && brokenImages.size) ? brokenImageDecorations(tr.doc) : set.map(tr.mapping, tr.doc)),
      },
      props: { decorations: (state) => brokenImagesKey.getState(state) },
    }),
)

// ---------------------------------------------------------------------------
// Display-only state: settings (CONTRACT.md phase 3), column widths, focus mode,
// typewriter scrolling, unbreakable short cells. None of it is in the document:
// decorations, a managed <style>, attributes on the editor root (set through
// plugin props) and DOM outside the table node views' contentDOM.

let editorSettings = { ...DEFAULT_EDITOR }
let settingsApplied = false
let isEditable = false
let pendingWidths: Record<string, number[]> | undefined

const columns = new ColumnWidths({
  root: () => editorHost.querySelector<HTMLElement>('.ProseMirror'),
  post: (tableKey, widths) => post({ type: 'columnWidths', tableKey, widths }),
})

const displayKey = new PluginKey<DecorationSet>('MDV_DISPLAY')

/** `.mdv-nowrap` on table cells whose text is one short token (dates, numbers, ids). */
function nowrapDecorations(root: PMNode): DecorationSet {
  const decorations: Decoration[] = []
  root.descendants((node, pos) => {
    const name = node.type.name
    if (name === 'table_cell' || name === 'table_header') {
      if (isShortToken(node.textContent)) decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: 'mdv-nowrap' }))
      return false
    }
    return node.isBlock && !node.isTextblock
  })
  return DecorationSet.create(root, decorations)
}

/** Lines that keyboard edits leave the caret on are re-centred (typewriter scrolling). */
let keyboardInput = false
window.addEventListener('keydown', () => (keyboardInput = true), true)
window.addEventListener('pointerdown', () => (keyboardInput = false), true)

const displayPlugin = $prose(
  () =>
    new Plugin<DecorationSet>({
      key: displayKey,
      state: {
        init: (_, state) => nowrapDecorations(state.doc),
        apply: (tr, set) => (tr.docChanged ? nowrapDecorations(tr.doc) : set),
      },
      props: {
        decorations(state) {
          const nowrap = displayKey.getState(state)
          if (!editorSettings.focusMode || !isEditable) return nowrap
          const { $from } = state.selection
          const start = $from.depth > 0 ? $from.before(1) : $from.pos
          const block = state.doc.nodeAt(start)
          if (!block) return nowrap
          return (nowrap ?? DecorationSet.empty).add(state.doc, [Decoration.node(start, start + block.nodeSize, { class: 'mdv-focus-current' })])
        },
        // Before the first applySettings the attribute is absent (WebKit's default).
        attributes: (): Record<string, string> => (settingsApplied ? { spellcheck: editorSettings.spellcheck ? 'true' : 'false' } : {}),
      },
      view: () => ({
        update: (view, prev) => {
          // Every update: a decoration change (focus mode) can rebuild a table's node view.
          scheduleColumns()
          if (editorSettings.typewriter && keyboardInput && view.hasFocus() && (view.state.doc !== prev.doc || !view.state.selection.eq(prev.selection))) {
            centreCaret(view)
          }
        },
      }),
    }),
)

// Crepe's table handles keep their last position until the pointer moves; after
// a window resize that position can lie past the right edge and widen the page.
window.addEventListener('resize', () => {
  for (const handle of Array.from(editorHost.querySelectorAll<HTMLElement>('.milkdown-table-block .handle[data-show="true"]'))) {
    handle.dataset.show = 'false'
  }
})

let columnsFrame = 0
function scheduleColumns(): void {
  if (columnsFrame) return
  columnsFrame = requestAnimationFrame(() => {
    columnsFrame = 0
    columns.apply()
  })
}

// A font that finishes loading after applySettings changes token widths:
// re-check the sized columns' minimums then too.
document.fonts?.addEventListener?.('loadingdone', scheduleColumns)

let typewriterFrame = 0
function centreCaret(view: EditorView): void {
  cancelAnimationFrame(typewriterFrame)
  typewriterFrame = requestAnimationFrame(() => {
    if (view.isDestroyed) return
    let caret: { top: number; bottom: number }
    try {
      caret = view.coordsAtPos(view.state.selection.head)
    } catch {
      return
    }
    const visibleTop = top.offsetHeight
    const target = visibleTop + (window.innerHeight - visibleTop) / 2
    const delta = (caret.top + caret.bottom) / 2 - target
    if (Math.abs(delta) > 2) window.scrollBy({ top: delta, behavior: 'instant' as ScrollBehavior })
  })
}

/** Re-render decorations and root attributes after a flag change: a selection-only, history-free transaction. */
function refreshDisplay(): void {
  crepe?.editor.action((ctx) => {
    const view = ctx.get(editorViewCtx)
    view.dispatch(view.state.tr.setMeta(displayKey, true).setMeta('addToHistory', false))
  })
  scheduleColumns()
}

function applyEditorFlags(): void {
  document.body.classList.toggle('mdv-focus-mode', editorSettings.focusMode && isEditable)
  document.body.classList.toggle('mdv-typewriter', editorSettings.typewriter)
}

function applySettings(settings: Settings): void {
  let style = document.getElementById('mdv-settings') as HTMLStyleElement | null
  if (!style) {
    style = document.createElement('style')
    style.id = 'mdv-settings'
    document.head.append(style)
  }
  style.textContent = settingsCss(settings)
  editorSettings = editorFlags(settings)
  settingsApplied = true
  applyEditorFlags()
  syncDiagramAppearance()
  refreshDisplay()
  // Now, not on the next frame: a new size or font can clip short tokens in
  // sized columns, and an occluded WKWebView may not run animation frames.
  columns.apply()
}

function buildEditor(body: string): CrepeBuilder {
  const builder = new CrepeBuilder({ root: editorHost, defaultValue: body })
  builder
    .addFeature(cursor)
    .addFeature(listItem)
    .addFeature(linkTooltip)
    .addFeature(blockEdit)
    .addFeature(toolbar)
    .addFeature(placeholder, { text: 'Start writing', mode: 'doc' })
    .addFeature(table)
    .addFeature(codeMirror, {
      languages: [...languages],
      theme: syntaxHighlighting(highlight),
      // ```mermaid blocks show their diagram; "Edit" reveals the source (src/mermaid.ts).
      renderPreview: renderDiagram,
      previewOnlyByDefault: true,
      previewLabel: 'Diagram',
    })
  builder.editor
    .config((ctx) => {
      // No phantom trailing paragraph: it would make an untouched doc dirty and
      // add a block on save. The gap cursor lets the caret land after a final table/code block.
      ctx.update(trailingConfig.key, (prev) => ({ ...prev, shouldAppend: () => false }))
      // Dropped/pasted image files would become blob: URLs (blocked by CSP and
      // meaningless on disk), so file uploads insert nothing.
      ctx.update(uploadConfig.key, (prev) => ({ ...prev, uploader: async () => [] }))
      ctx.update(editorViewOptionsCtx, (prev) => ({
        ...prev,
        handleKeyDown: (view: EditorView, event: KeyboardEvent) => handleTab(view, event) || (prev.handleKeyDown?.(view, event) ?? false),
      }))
    })
    .use(wikilink)
    .use(changeWatcher)
    .use(brokenImagePlugin)
    .use(displayPlugin)
  return builder
}

async function loadInto(args: LoadArgs, generation: number): Promise<void> {
  const samePath = args.path !== null && args.path === doc.path
  const scrollY = samePath ? window.scrollY : 0

  const text = typeof args.text === 'string' ? args.text : ''
  const { bom, frontmatter, body } = splitFrontmatter(text)
  Object.assign(doc, { original: text, bom, frontmatter, body, path: args.path ?? null, snapshot: null, baseline: null })
  shellReadOnly = !!args.readOnly
  if (!samePath) editAnyway = false
  externalBar.hidden = true
  setDirty(false, true)
  setBase(doc.path)
  renderProperties(frontmatter)
  pendingWidths = args.columnWidths

  if (crepe) {
    const old = crepe
    crepe = null
    await old.destroy()
  }
  if (generation !== loadGeneration) return
  editorHost.replaceChildren()
  brokenImages.clear()

  const builder = buildEditor(body)
  builder.setReadonly(true) // editable is decided once the snapshot exists
  await builder.create()
  if (generation !== loadGeneration) {
    await builder.destroy()
    return
  }
  crepe = builder

  builder.editor.action((ctx) => {
    const view = ctx.get(editorViewCtx)
    doc.baseline = view.state.doc
    try {
      doc.snapshot = createSnapshot(body, view.state.doc)
      // Belt and braces for ragged tables: whatever prosemirror-tables would
      // "fix" on the first edit cannot be undone, so it must not be editable.
      if (doc.snapshot && fixTables(view.state)) {
        doc.snapshot = null
        log('info', 'A table would be reshaped on the first edit; opening read-only')
      }
    } catch (error) {
      doc.snapshot = null
      log('error', `createSnapshot failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  })
  if (!doc.snapshot) log('info', `Block map failed for ${doc.path ?? 'untitled'}; opening read-only`)
  applyEditable(true)
  columns.setAll(pendingWidths)
  refreshDisplay()

  if (samePath) {
    window.scrollTo(0, scrollY)
    requestAnimationFrame(() => window.scrollTo(0, scrollY))
  } else {
    window.scrollTo(0, 0)
  }
  findBar.refresh()
  postDocInfo(true)
}

/** Effective editability = shell allows AND (block map exists OR user accepted reformat). */
function applyEditable(forcePost = false): void {
  const unmappable = doc.baseline !== null && doc.snapshot === null
  const editable = !shellReadOnly && (!unmappable || editAnyway)
  readOnlyBar.hidden = !(unmappable && !editAnyway && !shellReadOnly)
  document.body.classList.toggle('mdv-readonly', !editable)
  modeLabel.textContent = editable ? '' : 'Read only'
  toolbarRow.hidden = editable
  if (editable && unmappable) padRaggedTables()
  crepe?.setReadonly(!editable)
  isEditable = editable
  applyEditorFlags()
  const nextCanFormat = editable && crepe !== null
  if (forcePost || nextCanFormat !== canFormat) {
    canFormat = nextCanFormat
    post({ type: 'state', canFormat })
  }
}

/**
 * After "Edit anyway": give every short table row empty cells at its END
 * (prosemirror-tables' own fix may insert them at the start, shifting cells
 * into another column) and make the padded doc the clean state, so the
 * padding alone is neither dirty nor written, and undo returns to it.
 */
function padRaggedTables(): void {
  crepe?.editor.action((ctx) => {
    const view = ctx.get(editorViewCtx)
    if (!hasRaggedTable(view.state.doc)) return
    const inserts: { pos: number; cells: PMNode[] }[] = []
    view.state.doc.descendants((node, pos) => {
      if (node.type.name !== 'table') return true
      let width = 0
      node.forEach((row) => (width = Math.max(width, row.childCount)))
      node.forEach((row, offset) => {
        const last = row.lastChild
        if (!last || row.childCount >= width) return
        const cells: PMNode[] = []
        for (let i = row.childCount; i < width; i++) {
          const cell = last.type.createAndFill()
          if (cell) cells.push(cell)
        }
        inserts.push({ pos: pos + 1 + offset + row.nodeSize - 1, cells })
      })
      return false
    })
    const tr = view.state.tr
    for (const { pos, cells } of inserts.sort((a, b) => b.pos - a.pos)) tr.insert(pos, cells)
    tr.setMeta('addToHistory', false)
    doc.baseline = tr.doc
    view.dispatch(tr)
    doc.baseline = view.state.doc
    setDirty(false)
  })
}

function focusEditor(): void {
  editorHost.querySelector<HTMLElement>('.ProseMirror')?.focus()
}

function onDocChanged(current: PMNode): void {
  const baseline = doc.baseline
  // A no-op edit (type then delete) compares equal again and clears dirty.
  setDirty(baseline !== null && !sameContent(current, baseline))
  findBar.refresh()
  scheduleDocInfo()
}

// Attributes that Milkdown plugins rewrite after load without any user edit
// (heading ids, ordered-list labels). Same set as fidelity.ts; they never change the markdown.
const VOLATILE_ATTRS = new Set(['id', 'label'])

function stripVolatile(json: unknown): unknown {
  if (Array.isArray(json)) return json.map(stripVolatile)
  if (!json || typeof json !== 'object') return json
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(json as Record<string, unknown>)) {
    if (key === 'attrs' && value && typeof value === 'object') {
      out[key] = Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([k]) => !VOLATILE_ATTRS.has(k)))
    } else out[key] = stripVolatile(value)
  }
  return out
}

/**
 * Content equality for dirty tracking. Cheap per keystroke: ProseMirror shares
 * untouched top-level nodes, so most children match by identity; only changed
 * ones fall back to `eq` and then to a JSON compare without volatile attrs.
 */
function sameContent(a: PMNode, b: PMNode): boolean {
  if (a === b) return true
  if (a.childCount !== b.childCount) return false
  for (let i = 0; i < a.childCount; i++) {
    const x = a.child(i)
    const y = b.child(i)
    if (x === y || x.eq(y)) continue
    if (JSON.stringify(stripVolatile(x.toJSON())) !== JSON.stringify(stripVolatile(y.toJSON()))) return false
  }
  return true
}

function setDirty(next: boolean, force = false): void {
  if (next === dirty && !force) return
  dirty = next
  post({ type: 'dirty', dirty })
}

/** Full file text to save: BOM + frontmatter + block-patched body (original bytes when unchanged). */
function getText(): string {
  // The shell saves with getText() and is never told the save finished, so the
  // page cannot rebase. Forget the posted state instead: the next edit posts
  // dirty again and the shell (whose own state was cleared by the save) sees it.
  if (dirty) dirty = null
  const editor = crepe
  if (!editor || !doc.baseline) return doc.original
  return editor.editor.action((ctx) => {
    const view = ctx.get(editorViewCtx)
    const current = view.state.doc
    // Untouched (or back to the load state): the original bytes, always.
    if (sameContent(current, doc.baseline!)) return doc.original
    const serializer = ctx.get(serializerCtx)
    if (!doc.snapshot) {
      // Only reachable after "Edit anyway": a full reformat was accepted.
      return doc.bom + doc.frontmatter + serializer(current)
    }
    // fidelity hands us one-block fragment docs (and the whole doc as a last resort).
    return doc.bom + doc.frontmatter + serializeWithSnapshot(doc.snapshot, current, (fragmentDoc) => serializer(fragmentDoc))
  })
}

// ---------------------------------------------------------------------------
// Frontmatter "Properties" box (read-only)

function renderProperties(frontmatter: string): void {
  props.replaceChildren()
  if (!frontmatter) {
    props.hidden = true
    return
  }
  const inner = frontmatter
    .replace(/^---[ \t]*\r?\n/, '')
    .replace(/\r?\n---[ \t]*(\r?\n)?$/, '')
  const summary = document.createElement('summary')
  summary.className = 'mdv-props-summary'
  summary.append(textSpan('Properties', 'mdv-props-title'))
  const rows = parseSimpleYaml(inner)
  summary.append(textSpan(rows ? String(rows.length) : '', 'mdv-props-count'))
  props.append(summary)

  if (rows) {
    const list = document.createElement('dl')
    list.className = 'mdv-props-list'
    for (const [key, value] of rows) {
      list.append(textEl('dt', key), textEl('dd', value))
    }
    props.append(list)
  } else {
    const pre = document.createElement('pre')
    pre.className = 'mdv-props-raw'
    pre.textContent = inner
    props.append(pre)
  }
  props.hidden = false
}

/** Flat `key: value` YAML (with indented continuation / list lines). Anything else -> null (shown raw). */
function parseSimpleYaml(src: string): Array<[string, string]> | null {
  const rows: Array<[string, string]> = []
  for (const line of src.split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue
    const m = /^([A-Za-z0-9_][\w .-]*):(?:\s+(.*))?$/.exec(line)
    if (m) {
      rows.push([m[1]!, (m[2] ?? '').trim()])
      continue
    }
    const last = rows[rows.length - 1]
    if (!last || !/^\s/.test(line)) return null
    const item = line.trim().replace(/^-\s+/, '')
    last[1] = last[1] ? `${last[1]}, ${item}` : item
  }
  return rows.length ? rows : null
}

// ---------------------------------------------------------------------------
// Links, images, keyboard

/**
 * Resolve relative images against the document's folder, for display only:
 * the base points at the shell's `mdv-asset:` scheme, which serves image
 * files inside that folder (CONTRACT.md). Image `src` attributes in the
 * document keep their relative spelling, so nothing changes in the saved
 * Markdown, and the page never gets file: access beyond its own folder.
 */
function setBase(path: string | null): void {
  let base = document.getElementById('mdv-base') as HTMLBaseElement | null
  if (!path) {
    base?.remove()
    return
  }
  if (!base) {
    base = document.createElement('base')
    base.id = 'mdv-base'
    document.head.prepend(base)
  }
  base.href = ASSET_BASE
}

/** Root of the document's folder on the shell's image scheme. */
const ASSET_BASE = 'mdv-asset://doc/'

function slugify(text: string): string {
  return text.trim().toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s+/g, '-')
}

// Never navigate the web view. Links go to the shell; in edit mode a plain click
// places the caret (Typora style) and Cmd-click opens.
document.addEventListener(
  'click',
  (event) => {
    const target = event.target instanceof Element ? event.target : null
    const anchor = target?.closest<HTMLAnchorElement>('a[href]')
    if (!anchor) return
    event.preventDefault()
    const inEditor = !!anchor.closest('.ProseMirror')
    const editable = !document.body.classList.contains('mdv-readonly')
    if (inEditor && editable && !event.metaKey) return
    const raw = anchor.getAttribute('href') ?? ''
    if (raw.startsWith('#')) {
      const wanted = decodeURIComponent(raw.slice(1))
      const heading = Array.from(editorHost.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')).find(
        (h) => h.id === wanted || slugify(h.textContent ?? '') === wanted,
      )
      heading?.scrollIntoView({ block: 'start' })
      return
    }
    post({ type: 'openLink', url: anchor.href })
  },
  true,
)
document.addEventListener(
  'auxclick',
  (event) => {
    if (event.target instanceof Element && event.target.closest('a[href]')) event.preventDefault()
  },
  true,
)
// A file dropped outside the editor must not replace the page.
window.addEventListener('dragover', (event) => event.preventDefault())
window.addEventListener('drop', (event) => event.preventDefault())

// Capture phase so CodeMirror's own Cmd-F binding inside code blocks never wins.
window.addEventListener(
  'keydown',
  (event) => {
    const mod = event.metaKey && !event.ctrlKey && !event.altKey
    const key = event.key.toLowerCase()
    let handled = true
    if (mod && key === 'f' && !event.shiftKey) findBar.open()
    else if (mod && key === 'g') {
      if (event.shiftKey) findBar.prev()
      else findBar.next()
    } else if (event.key === 'Escape' && findBar.isOpen) {
      findBar.close()
      focusEditor()
    } else handled = false
    if (handled) {
      event.preventDefault()
      event.stopPropagation()
    }
  },
  true,
)

// The bars stack above the document; keep the page padded below them.
new ResizeObserver(() => {
  document.documentElement.style.setProperty('--mdv-top-height', `${top.offsetHeight}px`)
}).observe(top)

// ---------------------------------------------------------------------------
// Outline, stats, active heading, format, export (CONTRACT.md phase 2)

const DOC_INFO_DELAY = 300
let docInfoTimer: ReturnType<typeof setTimeout> | null = null
let lastOutlineJson = ''
let lastStatsJson = ''
let lastActiveHeading: number | null = null

function currentDoc(): PMNode | null {
  const editor = crepe
  if (!editor) return null
  return editor.editor.action((ctx) => ctx.get(editorViewCtx).state.doc)
}

function scheduleDocInfo(): void {
  if (docInfoTimer !== null) clearTimeout(docInfoTimer)
  docInfoTimer = setTimeout(() => {
    docInfoTimer = null
    postDocInfo(false)
  }, DOC_INFO_DELAY)
}

/** Post outline + stats (always after a load, only on change after edits) and the active heading. */
function postDocInfo(force: boolean): void {
  if (docInfoTimer !== null && force) {
    clearTimeout(docInfoTimer)
    docInfoTimer = null
  }
  const current = currentDoc()
  const items = current ? buildOutline(current) : []
  const outlineJson = JSON.stringify(items)
  if (force || outlineJson !== lastOutlineJson) {
    lastOutlineJson = outlineJson
    post({ type: 'outline', items })
  }
  const counts = current ? buildStats(current) : { words: 0, chars: 0, readingMinutes: 0 }
  const statsJson = JSON.stringify(counts)
  if (force || statsJson !== lastStatsJson) {
    lastStatsJson = statsJson
    post({ type: 'stats', ...counts })
  }
  if (force) {
    lastActiveHeading = null
    pinnedHeading = null
  }
  updateActiveHeading()
}

/** Rendered H1 to H3 of the body, in the same order as `buildOutline`. */
function outlineHeadings(): HTMLElement[] {
  const root = editorHost.querySelector('.ProseMirror')
  if (!root) return []
  return Array.from(root.querySelectorAll<HTMLElement>('h1, h2, h3')).filter((h) => !h.closest('table, pre, .milkdown-code-block'))
}

function topInset(): number {
  return top.offsetHeight + 8
}

/**
 * The reading line sits a little below the top bars (a fifth of the view, at most
 * 160px), so a heading counts as current once it reaches the upper part of the
 * view, including the first heading of a document opened at the top.
 */
function readingLine(): number {
  return topInset() + Math.min(160, window.innerHeight * 0.2)
}

/** Heading jumped to with scrollToHeading, kept current until the page scrolls elsewhere. */
let pinnedHeading: { index: number; scrollY: number } | null = null

function updateActiveHeading(): void {
  if (pinnedHeading && Math.abs(window.scrollY - pinnedHeading.scrollY) > 1) pinnedHeading = null
  const forced = pinnedHeading?.index
  const line = readingLine()
  let active = -1
  const headings = outlineHeadings()
  for (let i = 0; i < headings.length; i++) {
    if (headings[i]!.getBoundingClientRect().top <= line) active = i
    else break
  }
  // A heading the user jumped to stays current until the page scrolls: even when
  // the page cannot scroll it to the top, and even when a short section lets the
  // next heading reach the reading line too (CONTRACT: after scrollToHeading(i) it is i).
  if (forced !== undefined) active = forced
  if (active !== lastActiveHeading) {
    lastActiveHeading = active
    post({ type: 'activeHeading', index: active })
  }
}

let activeFrame = 0
window.addEventListener(
  'scroll',
  () => {
    if (activeFrame) return
    activeFrame = requestAnimationFrame(() => {
      activeFrame = 0
      updateActiveHeading()
    })
  },
  { passive: true },
)

function scrollToHeading(index: number): void {
  if (!Number.isInteger(index) || index < 0) return
  const heading = outlineHeadings()[index]
  if (!heading) return
  // scroll-margin-top on headings keeps them below the sticky bars.
  heading.scrollIntoView({ block: 'start' })
  const visible = heading.getBoundingClientRect().top < window.innerHeight
  pinnedHeading = visible ? { index, scrollY: window.scrollY } : null
  updateActiveHeading()
}

function format(cmd: string): boolean {
  const editor = crepe
  if (!editor || !canFormat || document.body.classList.contains('mdv-readonly')) return false
  let applied = false
  try {
    applied = editor.editor.action((ctx) =>
      runFormat(ctx, cmd, { toggleLink: (c) => c.get(commandsCtx).call(toggleLinkCommand.key) }),
    )
  } catch (error) {
    log('error', `format(${String(cmd)}) failed: ${error instanceof Error ? error.message : String(error)}`)
    return false
  }
  if (applied && cmd !== 'link') focusEditor()
  return applied
}

function fileName(path: string | null): string | null {
  return path ? path.slice(path.lastIndexOf('/') + 1) : null
}

// ---------------------------------------------------------------------------
// Public API (Swift -> JS)

window.mdv = {
  load(args: LoadArgs): void {
    const generation = ++loadGeneration
    loadChain = loadChain
      .then(() => loadInto(args, generation))
      .catch((error: unknown) => {
        log('error', `load failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
      })
    // Returns nothing: WKWebView's evaluateJavaScript cannot carry a Promise back.
  },
  getText,
  setReadOnly(readOnly: boolean): void {
    shellReadOnly = !!readOnly
    applyEditable()
  },
  find: () => findBar.open(),
  findNext: () => findBar.next(),
  findPrev: () => findBar.prev(),
  externalChange(): void {
    externalBar.hidden = false
  },
  format,
  scrollToHeading,
  // HTML export: mermaid blocks become their light-theme diagram (code kept when one fails).
  async exportHTML(): Promise<string> {
    const current = currentDoc()
    const codes: string[] = []
    current?.descendants((node) => {
      if (node.type.name === 'code_block' && isMermaid(String(node.attrs.language ?? ''))) codes.push(node.textContent)
      return true
    })
    const diagrams = codes.length ? await lightDiagrams(codes) : undefined
    return buildExportHTML(currentDoc(), { fileName: fileName(doc.path), columnWidths: columns.snapshot(), diagrams })
  },
  // Word/Rich Text go through textutil, which drops images: diagrams stay as their source.
  exportHTMLPlain: () => buildExportHTML(currentDoc(), { fileName: fileName(doc.path), columnWidths: columns.snapshot() }),
  plainText: () => {
    const current = currentDoc()
    return current ? buildPlainText(current) : ''
  },
  // The outline sidebar is native (CONTRACT.md); the page has no panel to toggle.
  setSidebar: () => undefined,
  applySettings(settings: Settings): void {
    try {
      applySettings(settings)
    } catch (error) {
      log('error', `applySettings failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  },
  resetColumnWidths: () => columns.reset(),
}

installErrorForwarding()
syncDiagramAppearance()
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', syncDiagramAppearance)
post({ type: 'ready' })

// ---------------------------------------------------------------------------
// Small DOM helpers

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.className = className
  return node
}

function textSpan(text: string, className: string): HTMLSpanElement {
  const span = el('span', className)
  span.textContent = text
  return span
}

function textEl(tag: 'dt' | 'dd', text: string): HTMLElement {
  const node = document.createElement(tag)
  node.textContent = text
  return node
}

function button(label: string, className: string, onClick: () => void): HTMLButtonElement {
  const b = el('button', className)
  b.type = 'button'
  b.textContent = label
  b.addEventListener('click', onClick)
  return b
}
