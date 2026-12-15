// In-page find bar.
// Matches are painted with the CSS Custom Highlight API over DOM Ranges, so the
// ProseMirror DOM is never touched (wrapping matches in spans would fight the
// editor's DOM observer). Works across ProseMirror text and CodeMirror code blocks.

const BLOCK_SELECTOR = 'p,h1,h2,h3,h4,h5,h6,li,td,th,pre,blockquote,.cm-line,dd,dt,summary'

interface Match {
  range: Range
}

/** Minimal typing for the Highlight registry (CSS Custom Highlight API). */
interface HighlightRegistry {
  set(name: string, highlight: unknown): void
  delete(name: string): void
}
type HighlightCtor = new (...ranges: Range[]) => unknown

function highlightApi(): { registry: HighlightRegistry; Highlight: HighlightCtor } | null {
  const registry = (CSS as unknown as { highlights?: HighlightRegistry }).highlights
  const Ctor = (window as unknown as { Highlight?: HighlightCtor }).Highlight
  return registry && Ctor ? { registry, Highlight: Ctor } : null
}

export class FindBar {
  readonly element: HTMLElement
  private readonly input: HTMLInputElement
  private readonly count: HTMLElement
  private matches: Match[] = []
  private current = -1
  private observer: MutationObserver | null = null
  private refreshTimer = 0

  /** @param getRoot returns the element whose text is searched (the editor). */
  constructor(private readonly getRoot: () => HTMLElement | null) {
    this.element = document.createElement('div')
    this.element.className = 'mdv-find'
    this.element.hidden = true
    this.element.setAttribute('role', 'search')

    this.input = document.createElement('input')
    this.input.type = 'search'
    this.input.className = 'mdv-find-input'
    this.input.placeholder = 'Find'
    this.input.setAttribute('aria-label', 'Find in document')
    this.input.spellcheck = false

    this.count = document.createElement('span')
    this.count.className = 'mdv-find-count'
    this.count.setAttribute('aria-live', 'polite')

    const prev = this.button('Previous match', 'mdv-find-prev', () => this.prev())
    prev.innerHTML = chevron('up')
    const next = this.button('Next match', 'mdv-find-next', () => this.next())
    next.innerHTML = chevron('down')
    const done = this.button('Close find', 'mdv-find-done', () => this.close())
    done.textContent = 'Done'

    this.element.append(this.input, this.count, prev, next, done)

    this.input.addEventListener('input', () => this.search(true))
    this.input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault()
        if (event.shiftKey) this.prev()
        else this.next()
      }
    })
  }

  get isOpen(): boolean {
    return !this.element.hidden
  }

  open(): void {
    this.element.hidden = false
    const selected = window.getSelection()?.toString() ?? ''
    if (selected && !selected.includes('\n') && selected.length < 200) this.input.value = selected
    this.input.focus()
    this.input.select()
    this.search(true)
    this.watch()
  }

  close(): void {
    if (this.element.hidden) return
    this.element.hidden = true
    this.observer?.disconnect()
    this.observer = null
    this.clearPaint()
    this.matches = []
    this.current = -1
  }

  next(): void {
    if (!this.isOpen) {
      this.open()
      return
    }
    this.step(1)
  }

  prev(): void {
    if (!this.isOpen) {
      this.open()
      return
    }
    this.step(-1)
  }

  /** Re-run the search after the document was replaced or edited. */
  refresh(): void {
    if (!this.isOpen) return
    this.watch()
    this.search(false)
  }

  private button(label: string, className: string, onClick: () => void): HTMLButtonElement {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = `mdv-find-button ${className}`
    b.setAttribute('aria-label', label)
    b.title = label
    // Keep focus in the input so Enter keeps stepping.
    b.addEventListener('mousedown', (event) => event.preventDefault())
    b.addEventListener('click', onClick)
    return b
  }

  /** Observe the editor so the highlights follow edits while the bar is open. */
  private watch(): void {
    const root = this.getRoot()
    this.observer?.disconnect()
    if (!root) return
    this.observer = new MutationObserver(() => {
      window.clearTimeout(this.refreshTimer)
      this.refreshTimer = window.setTimeout(() => this.search(false), 120)
    })
    this.observer.observe(root, { subtree: true, childList: true, characterData: true })
  }

  private step(delta: number): void {
    if (this.matches.length === 0) return
    this.current = (this.current + delta + this.matches.length) % this.matches.length
    this.paint()
    this.reveal()
  }

  /** Find every case-insensitive occurrence; `jump` scrolls to the first match after the viewport top. */
  private search(jump: boolean): void {
    const query = this.input.value
    const root = this.getRoot()
    const previous = this.current
    this.matches = []
    this.current = -1
    if (!query || !root) {
      this.clearPaint()
      this.updateCount()
      return
    }

    // Flatten text nodes into one string; a newline separates blocks so a
    // match never spans two paragraphs.
    const nodes: Text[] = []
    const starts: number[] = []
    let flat = ''
    let lastBlock: Element | null = null
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => {
        const parent = node.parentElement
        if (!parent || parent.closest('[contenteditable="false"] button, .milkdown-block-handle, .mdv-skip-find')) {
          return NodeFilter.FILTER_REJECT
        }
        return NodeFilter.FILTER_ACCEPT
      },
    })
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = n as Text
      const block = text.parentElement?.closest(BLOCK_SELECTOR) ?? null
      if (block !== lastBlock) {
        flat += '\n'
        lastBlock = block
      }
      nodes.push(text)
      starts.push(flat.length)
      flat += text.data
    }

    const haystack = flat.toLocaleLowerCase()
    const needle = query.toLocaleLowerCase()
    const locate = (offset: number): [Text, number] => {
      // Binary search for the text node that contains `offset`.
      let lo = 0
      let hi = nodes.length - 1
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1
        if (starts[mid]! <= offset) lo = mid
        else hi = mid - 1
      }
      return [nodes[lo]!, offset - starts[lo]!]
    }

    for (let i = haystack.indexOf(needle); i !== -1 && this.matches.length < 5000; i = haystack.indexOf(needle, i + needle.length)) {
      const [startNode, startOffset] = locate(i)
      const [endNode, endOffset] = locate(i + needle.length - 1)
      const range = document.createRange()
      range.setStart(startNode, startOffset)
      range.setEnd(endNode, endOffset + 1)
      this.matches.push({ range })
    }

    if (this.matches.length > 0) {
      if (jump) {
        const idx = this.matches.findIndex((m) => m.range.getBoundingClientRect().bottom > 0)
        this.current = idx === -1 ? 0 : idx
      } else {
        this.current = Math.min(Math.max(previous, 0), this.matches.length - 1)
      }
    }
    this.paint()
    this.updateCount()
    if (jump) this.reveal()
  }

  private paint(): void {
    const api = highlightApi()
    this.updateCount()
    if (!api) return
    const all = this.matches.filter((_, i) => i !== this.current).map((m) => m.range)
    api.registry.set('mdv-find', new api.Highlight(...all))
    const current = this.matches[this.current]
    if (current) api.registry.set('mdv-find-current', new api.Highlight(current.range))
    else api.registry.delete('mdv-find-current')
  }

  private clearPaint(): void {
    const api = highlightApi()
    api?.registry.delete('mdv-find')
    api?.registry.delete('mdv-find-current')
    this.updateCount()
  }

  private reveal(): void {
    const match = this.matches[this.current]
    if (!match) return
    const rect = match.range.getBoundingClientRect()
    const top = (document.querySelector('.mdv-top')?.getBoundingClientRect().bottom ?? 0) + 8
    const bottom = window.innerHeight - 48
    if (rect.top < top || rect.bottom > bottom) {
      window.scrollBy({ top: rect.top - window.innerHeight / 3, behavior: 'auto' })
    }
  }

  private updateCount(): void {
    if (!this.input.value) this.count.textContent = ''
    else if (this.matches.length === 0) this.count.textContent = 'No matches'
    else this.count.textContent = `${this.current + 1} of ${this.matches.length}`
    this.element.classList.toggle('mdv-find-none', !!this.input.value && this.matches.length === 0)
  }
}

function chevron(direction: 'up' | 'down'): string {
  const d = direction === 'up' ? 'M4 10l4-4 4 4' : 'M4 6l4 4 4-4'
  return `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`
}
