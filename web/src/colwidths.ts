// Resizable table columns (PHASE3.md, CONTRACT.md phase 3). Display only.
//
// Widths live here and in the shell's settings store, never in the document:
// they are applied as a <colgroup> inside Crepe's `table.children` element and
// the resize grips sit in the table's scroll wrapper. Both are outside the
// table node view's contentDOM (the <tbody>), whose `ignoreMutation` tells
// ProseMirror to ignore them, so resizing can neither dirty the document nor
// reach getText(). Kit-free so the jsdom tests can bundle it.

/** `table-<index>-<columnCount>`: index among the body's tables in document order. */
export function tableKey(index: number, columnCount: number): string {
  return `table-${index}-${columnCount}`
}

export type WidthMap = Map<string, number[]>

export const MIN_COLUMN = 40
export const MAX_COLUMN = 4000

/** Valid widths from the shell: arrays of finite numbers, clamped and rounded; anything else dropped. */
export function parseWidths(input: unknown): WidthMap {
  const out: WidthMap = new Map()
  if (!input || typeof input !== 'object') return out
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    const m = /^table-(\d+)-(\d+)$/.exec(key)
    if (!m || !Array.isArray(value) || value.length !== Number(m[2]) || value.length === 0) continue
    if (!value.every((w) => typeof w === 'number' && Number.isFinite(w))) continue
    out.set(key, (value as number[]).map(clampWidth))
  }
  return out
}

function clampWidth(w: number): number {
  return Math.round(Math.min(MAX_COLUMN, Math.max(MIN_COLUMN, w)))
}

/**
 * Put `widths` on a table: a colgroup of percentage columns and an explicit
 * pixel width with fixed layout. Percentages keep the proportions when print
 * CSS scales the table to the page. `null` removes our sizing.
 */
export function sizeTable(table: HTMLTableElement, widths: number[] | null, count: number): void {
  const ownerDoc = table.ownerDocument
  let group = Array.from(table.children).find((c) => c.tagName === 'COLGROUP' && c.classList.contains('mdv-cols')) as HTMLElement | undefined
  if (!widths || widths.length !== count) {
    group?.remove()
    table.classList.remove('mdv-sized')
    table.style.removeProperty('width')
    return
  }
  if (!group) {
    group = ownerDoc.createElement('colgroup')
    group.className = 'mdv-cols'
    table.insertBefore(group, table.firstChild)
  } else if (table.firstChild !== group) {
    table.insertBefore(group, table.firstChild)
  }
  while (group.children.length > count) group.lastElementChild!.remove()
  while (group.children.length < count) group.append(ownerDoc.createElement('col'))
  const total = widths.reduce((a, b) => a + b, 0)
  Array.from(group.children).forEach((col, i) => {
    ;(col as HTMLElement).style.width = `${((widths[i]! / total) * 100).toFixed(4)}%`
  })
  table.classList.add('mdv-sized')
  table.style.width = `${total}px`
}

/**
 * Crepe centres its column handle on the hovered cell. When a wide table is
 * scrolled inside its wrapper that centre can lie outside the visible part,
 * and the handle would widen the page; hide it until the pointer moves on.
 */
function hideStrayHandle(handle: HTMLElement, wrapper: HTMLElement): void {
  if (handle.dataset.show !== 'true') return
  const visible = wrapper.getBoundingClientRect()
  const r = handle.getBoundingClientRect()
  const centre = (r.left + r.right) / 2
  if (centre < visible.left || centre > visible.right || r.right > handle.ownerDocument.documentElement.clientWidth) handle.dataset.show = 'false'
}

/** Crepe shows and moves the column handle asynchronously (throttled, then a
 *  promise); watch its attributes so every placement is checked before paint. */
function watchColumnHandle(block: HTMLElement, wrapper: HTMLElement): void {
  const handle = block.querySelector<HTMLElement>(':scope > div > .cell-handle[data-role="col-drag-handle"]')
  if (!handle) return
  new MutationObserver(() => hideStrayHandle(handle, wrapper)).observe(handle, { attributes: true, attributeFilter: ['data-show', 'style'] })
}

interface TableInfo {
  block: HTMLElement
  wrapper: HTMLElement
  table: HTMLTableElement
  header: HTMLElement[]
  key: string
  index: number
}

export interface ColumnHost {
  /** The editor's `.ProseMirror` root (null while no editor exists). */
  root(): HTMLElement | null
  /** Resize finished: report the table's widths to the shell. */
  post(tableKey: string, widths: number[]): void
}

export class ColumnWidths {
  private widths: WidthMap = new Map()
  private drag: { info: TableInfo; column: number; startX: number; start: number[]; min: number; pointerId: number; grip: HTMLElement; moved: boolean } | null = null

  constructor(private readonly host: ColumnHost) {}

  /** Replace all widths (from `mdv.load`). */
  setAll(input: unknown): void {
    this.widths = parseWidths(input)
    this.apply()
  }

  reset(): void {
    this.widths.clear()
    this.apply()
  }

  /** Current widths, by tableKey (for exportHTML). */
  snapshot(): Record<string, number[]> {
    return Object.fromEntries(Array.from(this.widths, ([k, v]) => [k, [...v]]))
  }

  /** The rendered tables, in document order. */
  tables(): TableInfo[] {
    const root = this.host.root()
    if (!root) return []
    const out: TableInfo[] = []
    for (const block of Array.from(root.querySelectorAll<HTMLElement>('.milkdown-table-block'))) {
      const table = block.querySelector<HTMLTableElement>('.table-wrapper > table.children')
      const wrapper = table?.parentElement
      if (!table || !wrapper) continue
      const firstRow = table.querySelector('tbody > tr')
      const header = firstRow ? (Array.from(firstRow.children).filter((c) => c.tagName === 'TH' || c.tagName === 'TD') as HTMLElement[]) : []
      const index = out.length
      out.push({ block, wrapper, table, header, index, key: tableKey(index, header.length) })
    }
    return out
  }

  /** Apply stored widths to every table and make sure each has its grip layer. */
  apply(): void {
    for (const info of this.tables()) {
      if (this.drag?.info.table === info.table) continue
      const stored = this.widths.get(info.key) ?? null
      sizeTable(info.table, stored, info.header.length)
      if (stored) this.fitShortTokens(info, stored)
      this.ensureGrips(info)
    }
  }

  /**
   * Show the stored widths with every column at least as wide as its short
   * unbreakable tokens at the current font, size and heading scale, so a
   * larger text size never clips a date or number that fitted when the
   * column was dragged. Measured on the sized table itself (a clipped
   * `.mdv-nowrap` cell has scrollWidth > clientWidth). Display only: the
   * stored widths are not changed and nothing is posted.
   */
  private fitShortTokens(info: TableInfo, stored: number[]): void {
    const count = info.header.length
    let shown = [...stored]
    for (let pass = 0; pass < 3; pass++) {
      const grow = new Array<number>(count).fill(0)
      for (const row of Array.from(info.table.querySelectorAll(':scope > tbody > tr'))) {
        Array.from(row.children).forEach((cell, i) => {
          if (i >= count || !cell.classList.contains('mdv-nowrap')) return
          const over = (cell as HTMLElement).scrollWidth - (cell as HTMLElement).clientWidth
          if (over > 0) grow[i] = Math.max(grow[i]!, over)
        })
      }
      if (grow.every((g) => g === 0)) return
      shown = shown.map((w, i) => clampWidth(w + (grow[i] ? grow[i]! + 2 : 0)))
      sizeTable(info.table, shown, count)
    }
  }

  private ensureGrips(info: TableInfo): void {
    let layer = Array.from(info.wrapper.children).find((c) => c.classList.contains('mdv-col-grips')) as HTMLElement | undefined
    if (!layer) {
      layer = info.wrapper.ownerDocument.createElement('div')
      layer.className = 'mdv-col-grips'
      layer.contentEditable = 'false'
      layer.setAttribute('aria-hidden', 'true')
      info.wrapper.append(layer)
      watchColumnHandle(info.block, info.wrapper)
      info.block.addEventListener('pointerenter', () => this.layout(info.table))
      info.block.addEventListener('pointermove', () => this.scheduleLayout(info.table), { passive: true })
      // After a window resize or a finished drag the grips stayed on the old borders until the
      // pointer moved ("a line remaining, like a placeholder of where the column used to be"). Re-place them whenever
      // the table or its scroll box changes size.
      if (typeof ResizeObserver !== 'undefined') {
        const observer = new ResizeObserver(() => this.layout(info.table))
        observer.observe(info.table)
        observer.observe(info.wrapper)
      }
      info.wrapper.addEventListener('scroll', () => this.scheduleLayout(info.table), { passive: true })
    }
    while (layer.children.length > info.header.length) layer.lastElementChild!.remove()
    while (layer.children.length < info.header.length) {
      const grip = layer.ownerDocument.createElement('div')
      grip.className = 'mdv-col-grip'
      grip.addEventListener('pointerdown', (e) => this.onPointerDown(e, grip))
      grip.addEventListener('pointermove', (e) => this.onPointerMove(e))
      grip.addEventListener('pointerup', (e) => this.onPointerUp(e))
      grip.addEventListener('pointercancel', (e) => this.onPointerUp(e))
      grip.addEventListener('dblclick', (e) => this.onDoubleClick(e, grip))
      layer.append(grip)
    }
    Array.from(layer.children).forEach((g, i) => ((g as HTMLElement).dataset.column = String(i)))
  }

  private layoutFrame = 0
  private pendingLayout: HTMLTableElement | null = null

  private scheduleLayout(table: HTMLTableElement): void {
    this.pendingLayout = table
    if (this.layoutFrame) return
    this.layoutFrame = requestAnimationFrame(() => {
      this.layoutFrame = 0
      if (this.pendingLayout) this.layout(this.pendingLayout)
    })
  }

  /** Place the grips over the header row's right cell borders (wrapper coordinates). */
  layout(table: HTMLTableElement): void {
    const info = this.tables().find((t) => t.table === table)
    if (!info) return
    this.ensureGrips(info)
    const layer = info.wrapper.querySelector<HTMLElement>(':scope > .mdv-col-grips')
    if (!layer) return
    const box = info.wrapper.getBoundingClientRect()
    const originX = box.left + info.wrapper.clientLeft - info.wrapper.scrollLeft
    const originY = box.top + info.wrapper.clientTop - info.wrapper.scrollTop
    info.header.forEach((cell, i) => {
      const r = cell.getBoundingClientRect()
      const grip = layer.children[i] as HTMLElement
      grip.style.left = `${r.right - originX - 4}px`
      grip.style.top = `${r.top - originY}px`
      grip.style.height = `${r.height}px`
    })
  }

  private infoFor(grip: HTMLElement): TableInfo | undefined {
    const wrapper = grip.closest('.table-wrapper')
    return this.tables().find((t) => t.wrapper === wrapper)
  }

  private onPointerDown(event: PointerEvent, grip: HTMLElement): void {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    const info = this.infoFor(grip)
    if (!info) return
    const column = Number(grip.dataset.column)
    const start = info.header.map((c) => c.getBoundingClientRect().width)
    grip.setPointerCapture(event.pointerId)
    this.drag = { info, column, startX: event.clientX, start, min: Math.max(MIN_COLUMN, this.nowrapMin(info, column)), pointerId: event.pointerId, grip, moved: false }
    grip.classList.add('mdv-active')
    info.table.ownerDocument.body.classList.add('mdv-col-resizing')
  }

  private onPointerMove(event: PointerEvent): void {
    event.stopPropagation()
    const drag = this.drag
    if (!drag || event.pointerId !== drag.pointerId) return
    const dx = event.clientX - drag.startX
    if (!drag.moved && Math.abs(dx) < 2) return
    drag.moved = true
    const widths = drag.start.map((w) => clampWidth(w))
    widths[drag.column] = clampWidth(Math.max(drag.min, drag.start[drag.column]! + dx))
    sizeTable(drag.info.table, widths, drag.info.header.length)
    this.layout(drag.info.table)
  }

  private onPointerUp(event: PointerEvent): void {
    const drag = this.drag
    if (!drag || event.pointerId !== drag.pointerId) return
    this.drag = null
    drag.grip.classList.remove('mdv-active')
    drag.info.table.ownerDocument.body.classList.remove('mdv-col-resizing')
    if (drag.grip.hasPointerCapture(event.pointerId)) drag.grip.releasePointerCapture(event.pointerId)
    if (!drag.moved) return
    this.commit(drag.info, drag.info.header.map((c) => c.getBoundingClientRect().width))
    // commit() may widen a column (short tokens): put every grip on its final border now, not on the next hover.
    this.layout(drag.info.table)
  }

  private onDoubleClick(event: MouseEvent, grip: HTMLElement): void {
    event.preventDefault()
    event.stopPropagation()
    const info = this.infoFor(grip)
    if (!info) return
    const column = Number(grip.dataset.column)
    const widths = info.header.map((c) => c.getBoundingClientRect().width)
    const limit = Math.max(160, info.wrapper.clientWidth - 24)
    widths[column] = Math.min(limit, Math.max(MIN_COLUMN, this.contentWidth(info, column, false)))
    this.commit(info, widths)
  }

  private commit(info: TableInfo, measured: number[]): void {
    const widths = measured.map(clampWidth)
    this.widths.set(info.key, widths)
    sizeTable(info.table, widths, info.header.length)
    this.layout(info.table)
    this.host.post(info.key, [...widths])
  }

  /** The widest unwrapped content of the column's cells (only `.mdv-nowrap` cells when `nowrapOnly`). */
  private contentWidth(info: TableInfo, column: number, nowrapOnly: boolean): number {
    const ownerDoc = info.table.ownerDocument
    const measurer = ownerDoc.createElement('div')
    measurer.className = 'mdv-col-measure'
    info.wrapper.append(measurer)
    let widest = 0
    try {
      for (const row of Array.from(info.table.querySelectorAll(':scope > tbody > tr'))) {
        const cell = row.children[column] as HTMLElement | undefined
        if (!cell || (nowrapOnly && !cell.classList.contains('mdv-nowrap'))) continue
        const style = getComputedStyle(cell)
        measurer.style.font = style.font
        measurer.replaceChildren(...Array.from(cell.childNodes, (n) => n.cloneNode(true)))
        const extra =
          parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) + parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth)
        widest = Math.max(widest, Math.ceil(measurer.getBoundingClientRect().width + extra + 2))
      }
    } finally {
      measurer.remove()
    }
    return widest
  }

  /** A column may not be dragged narrower than its short unbreakable tokens (dates, numbers). */
  private nowrapMin(info: TableInfo, column: number): number {
    return this.contentWidth(info, column, true)
  }
}
