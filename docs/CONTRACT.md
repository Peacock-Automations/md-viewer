# Bridge contract: native shell (mac/) <-> web editor (web/)

The shell loads `Contents/Resources/web/index.html` with `WKWebView.loadFileURL(_:allowingReadAccessTo:)`. Read access is always exactly the `Resources/web` folder; it is never widened.

## Document images: the `mdv-asset:` scheme
- The shell registers a `WKURLSchemeHandler` for `mdv-asset` on the web view configuration. `mdv-asset://doc/<relative path>` serves the file `<relative path>` inside the open document's folder, and nothing else:
  - only `png`, `jpg`, `jpeg`, `gif`, `webp` and `svg` files (served with an image MIME type; SVG as `image/svg+xml`, which `<img>` renders without scripts);
  - the path is percent-decoded, `.`/`..` components and absolute paths are refused, and the resolved path (symlinks resolved, folder resolved too) must lie inside the document's folder;
  - only GET; any other host than `doc`, an untitled document, a directory or a missing file answers 404; files over 50 MB answer 413.
- The page sets `<base href="mdv-asset://doc/">` while a document with a path is open, so relative image `src` values resolve to the scheme for display only. The document (and so the saved Markdown) keeps the original relative spelling.

## Swift -> JS (evaluateJavaScript, all on `window.mdv`)
- `mdv.load({ text: string, path: string | null, readOnly: boolean })` — full file text including any frontmatter. Replaces the buffer, resets dirty, keeps scroll when `path` is unchanged (reload).
- `mdv.getText()` -> string — the full file text to save (frontmatter re-attached, block-patch serialization). Called by the shell on save.
- `mdv.setReadOnly(boolean)`
- `mdv.find()` — open the find bar. `mdv.findNext()`, `mdv.findPrev()`.
- `mdv.externalChange()` — the file changed on disk while dirty: show the reload bar.

## JS -> Swift (`window.webkit.messageHandlers.mdv.postMessage({ type, ... })`)
- `{ type: "ready" }` — editor bundle loaded; shell then calls `mdv.load`.
- `{ type: "dirty", dirty: boolean }` — buffer edited / back to clean (after load or save).
- `{ type: "openLink", url: string }` — the shell opens http/https/mailto in the default browser; ignore anything else.
- `{ type: "reload" }` — user chose "Reload (lose edits)" in the bar.
- `{ type: "editAnyway" }` — user accepted the reformat warning (shell just logs; editing state lives in JS).
- `{ type: "openInEditor" }` — toolbar button.
- `{ type: "log", level: "info" | "error", message: string }`.

## Phase 2 additions (PHASE2.md: toolbar, outline, status bar, export)
The outline sidebar is NATIVE (shell side). The page has no sidebar panel of its own.

Heading index: everywhere below, `index` is the 0-based position of a heading among the H1, H2 and H3 headings of the body in document order (frontmatter excluded, H4 to H6 never counted). `outline`, `scrollToHeading` and `activeHeading` all use this one numbering. It is valid until the next `outline` message.

### Swift -> JS
- `mdv.format(cmd: string) -> boolean` — apply a toolbar command to the current selection. `cmd` is one of
  `body`, `h1`, `h2`, `h3`, `bold`, `italic`, `strike`, `code`, `link`, `bullet`, `ordered`, `task`, `quote`, `table`, `codeblock`, `divider`.
  - `body`/`h1`/`h2`/`h3` SET the block type of the selected text blocks (not a toggle): `h2` on an H2 changes nothing.
  - `bold`, `italic`, `strike`, `code` toggle the mark; `bullet`, `ordered`, `task`, `quote` toggle the wrapper (a second call lifts it back out); `codeblock` turns the block into a code block, or back into a paragraph when already in one.
  - `link` opens the in-page link editor on the selection (or removes the link when the selection is inside one).
  - `table` inserts a 3 x 3 table and `divider` a horizontal rule, after the current top-level block (an empty paragraph is replaced instead).
  - Returns `true` when the command applied: the document changed, the link editor opened, or (mark commands at a bare caret) the typing style was set for the next characters. Returns `false` and changes nothing for an unknown `cmd`, before the first `load`, and whenever `canFormat` is false (read mode, read-only fallback). The JS side enforces this itself; disabling native items is not the guard.
  - Focus returns to the editor after a successful command.
- `mdv.scrollToHeading(index: number)` — scroll that heading to the top of the view, below the page's top bars. Out-of-range index: no-op.
- `mdv.exportHTML() -> Promise<string>` — asynchronous (it may render mermaid diagrams first). A complete standalone HTML document (`<!doctype html>`), light theme only, all styles in one `<style>` element with literal values (no CSS variables, no `@import`, no `url(...)`), no `<script>`, no event-handler attributes, no `<link>`, and no remote resources: image sources other than a relative path or a raster `data:image/(png|jpeg|gif|webp)` URI (so every `http:`, `https:`, `//`, `file:` source) are replaced by their alt text; relative `src` values are kept as written (they resolve beside an export saved into the document's folder). Links keep their `href` only for `http:`, `https:`, `mailto:`, `#fragment` and relative targets. Contains the body only (frontmatter is not exported); `<title>` is the first H1, else the file name, else "Untitled". Raw HTML from the Markdown is exported as escaped text, never as markup. Before the first `load`: an empty document. Each ```` ```mermaid ```` block whose diagram renders becomes `<div class="mdv-diagram"><img alt="Diagram" src="data:image/svg+xml;base64,..."></div>` (light theme, mermaid `securityLevel: 'strict'`, no HTML labels; the SVG exists only inside the image); a block that fails to render stays a code block.
- `mdv.exportHTMLPlain() -> string` — synchronous. The same document without diagram rendering (mermaid blocks stay code); used for Word/RTF, where textutil keeps no SVG.
- `mdv.plainText() -> string` — synchronous. The body with Markdown syntax stripped: paragraphs and headings as text separated by blank lines; list items as `- ` (bullets), `1. ` (ordered, the list's own numbering) or `[ ] ` / `[x] ` (tasks), nested items indented two spaces per level; quotes indented two spaces; code blocks verbatim; table rows as tab-separated cells; a link as its text followed by ` (url)` when the url differs from the text; images as their alt text; wikilinks as their label; dividers as a blank line. Ends with one newline (empty string for an empty body).
- `mdv.setSidebar(visible: boolean)` — no-op (the sidebar is native); present so the call never throws.

### JS -> Swift
- `{ type: "outline", items: Array<{ level: 1 | 2 | 3, text: string, index: number }> }` — posted after every `load` (immediately, even when unchanged) and after edits, debounced 300 ms (only when the list actually changed). `text` is the heading's plain text (wikilinks as labels, no Markdown syntax), whitespace collapsed; an empty heading has `text: ""`.
- `{ type: "stats", words: number, chars: number, readingMinutes: number }` — same timing as `outline` (after edits: debounced 300 ms, only when changed). Counted on `plainText()` without list/task prefixes: `words` = runs of letters/digits (apostrophes and hyphens inside a word do not split it), `chars` = Unicode code points excluding line breaks, `readingMinutes` = `ceil(words / 230)` (0 for an empty body).
- `{ type: "state", canFormat: boolean }` — posted after every `load` and whenever the effective editability changes (`setReadOnly`, "Edit anyway"). `false` in read mode and in the read-only fallback.
- `{ type: "activeHeading", index: number }` — the current section: the last heading that has reached the reading line (top bars + a fifth of the view, at most 160 px); `-1` when the view is above the first heading or there are none. After `scrollToHeading(i)` it is `i` (when that heading is visible), even if the page cannot scroll it to the top. Posted after every `load` and when it changes while scrolling or editing (throttled to one per animation frame).

### Export and print notes for the shell
- PDF: print the web view (`WKWebView.printOperation(with:)`), which uses the page's print stylesheet: light palette, no chrome, page margins via `@page`, tables/code/headings kept from splitting where possible, and wide tables/code wrap instead of being clipped. `createPDF` renders the screen media and is not the paged export.
- HTML: write `mdv.exportHTML()` as UTF-8. Word/RTF: run `textutil -convert docx|rtf` on `mdv.exportHTMLPlain()`. Plain text: write `mdv.plainText()`.

## Phase 3 additions (PHASE3.md: settings, resizable table columns)
Nothing below may mark a document edited or change `getText()`. Settings and column widths are display only: they live in a managed `<style>`, editor decorations and DOM outside the document, never in the ProseMirror doc or the saved Markdown.

### Swift -> JS
- `mdv.applySettings(s)` — call after `ready` (before or after the first `load`), on every settings change and on appearance changes. Stored by the page and kept across `load`s. Shape:
  ```
  s = {
    theme: { light: Palette, dark: Palette },
    appearance: 'system' | 'light' | 'dark',
    typography: { bodyFont: string, headingFont: string, monoFont: string, sizePt: number, lineHeight: number,
                  paragraphSpacing: number, measurePx: number | null, headingScale: 'compact' | 'normal' | 'large' },
    editor: { spellcheck: boolean, typewriter: boolean, focusMode: boolean }
  }
  Palette = { background, text, secondaryText, accent, heading, codeBackground, codeText, quoteRule,
              tableHeaderBackground, selection }   // CSS colour strings
  ```
  - Colours: `#rgb`/`#rrggbb`/`#rrggbbaa`, `rgb()`/`rgba()`/`hsl()`/`hsla()`/`color()`/`oklch()`/`oklab()`/`lab()`/`lch()` or a colour keyword. Anything else (or a missing field) falls back to the built-in value for that field. `appearance: 'system'` follows the web view's light/dark appearance; `'light'`/`'dark'` force one palette. Colours apply on screen only: print/PDF and `exportHTML` always use the built-in light palette.
  - `accent` = links, caret, checkboxes, focus rings; `heading` = H1 to H3; `codeBackground` = code blocks (and inline code in a custom theme); `codeText` = inline code; `quoteRule` = blockquote bar; `selection` = text selection. When a palette field differs from the built-in value, the page derives the tokens that depend on it (panel and properties backgrounds, rules, hover, muted text, warning bar) with `color-mix`, so a preset needs only these ten colours.
  - Typography: a font is ONE family name (`"Charter"`, `"Iowan Old Style"`) or a keyword (`-apple-system`, `system-ui`, `ui-monospace`, `ui-serif`, `serif`, `sans-serif`, `monospace`); the system stack is always appended as fallback; names containing `; { } < > " ' \` are ignored. `sizePt` = base text size in CSS px (= pt at 100% zoom), clamped 9 to 40. `lineHeight` unitless, clamped 1 to 3. `paragraphSpacing` = margin above and below a paragraph in em (values above 3 are read as px). `measurePx` = reading width of the text column, clamped 320 to 4000; `null` = full window width. `headingScale` sets H1/H2/H3/H4 to 1.7/1.4/1.2/1.08em (compact), 2.05/1.6/1.3/1.15em (normal), 2.45/1.85/1.45/1.22em (large).
  - Editor: `spellcheck` sets the editor's `spellcheck` attribute (before the first `applySettings` it is absent, i.e. WebKit's default). `typewriter` keeps the caret line vertically centred while typing or moving the caret with the keyboard (a click does not scroll). `focusMode` dims every top-level block except the one holding the caret, in edit mode only (read mode shows everything at full strength).
  - Built-in values (today's look; the shell's "Default"/"System" preset should send exactly these):
    - light: background `#ffffff`, text `#1d1d1f`, secondaryText `#57575c`, accent `#0a5bd3`, heading `#18428f`, codeBackground `#f6f7f9`, codeText `#a1306b`, quoteRule `#6c95dd`, tableHeaderBackground `rgba(10, 91, 211, 0.06)`, selection `rgba(0, 102, 214, 0.18)`
    - dark: background `#1e1e1e`, text `#e8e8ea`, secondaryText `#b4b4b9`, accent `#5ea2ff`, heading `#9cc3ff`, codeBackground `#262629`, codeText `#f28cc0`, quoteRule `#4f7fc9`, tableHeaderBackground `rgba(94, 162, 255, 0.1)`, selection `rgba(90, 160, 255, 0.3)`
    - typography: bodyFont `-apple-system`, headingFont `-apple-system`, monoFont `ui-monospace`, sizePt `16`, lineHeight `1.65`, paragraphSpacing `0.55`, measurePx `760`, headingScale `normal`
    - editor: spellcheck `true`, typewriter `false`, focusMode `false`
  - Contrast: the page renders the colours it is given. The shell's presets must keep text, secondaryText, accent and heading at >= 4.5:1 on background (and codeText on codeBackground, heading on tableHeaderBackground).
- `mdv.load({ text, path, readOnly, columnWidths? })` — `columnWidths: Record<tableKey, number[]>` restores display widths for this file (omit or `{}` for none). An entry is used only when its array length equals the table's column count; values are CSS px, clamped 40 to 4000 and rounded. Each `load` replaces all widths.
- `mdv.resetColumnWidths()` — drops every width in the open document (tables return to automatic layout). Posts nothing: the shell clears its own store for the file when it calls this.

### JS -> Swift
- `{ type: "columnWidths", tableKey: string, widths: number[] }` — posted when a column resize ends (pointer up after a drag, or a double-click on a border that auto-fits the column to its content). `widths` holds every column of that table in CSS px (integers). Store it per file and send it back in the next `load`.

### tableKey
`table-<index>-<columnCount>`: `index` is the 0-based position of the table among all tables of the body in document order (frontmatter excluded, tables inside lists or quotes counted where they appear); `columnCount` is the number of cells in its header row. Adding a column or a table above changes the key, and the old widths then simply no longer apply.

### Behaviour notes
- Resizing works in edit and read mode: a grip straddles each header cell's right border (col-resize cursor, accent line on hover). A column cannot be dragged narrower than its unbreakable short cells. Tables scroll inside their own container; the page never scrolls horizontally.
- Table cells whose text has no whitespace and at most 16 characters (dates, amounts, ids) never wrap mid-token (screen, print and `exportHTML`).
- `exportHTML()` writes the current widths as a `<colgroup>` of percentage columns plus `style="width: Npx"` and `table-layout: fixed` on the table (still no script, no variables). Print/PDF (and printing an exported file) fits a resized table to the page width with the widths as proportional hints; dates and numbers are never clipped.
- The page has no "Open in VS Code" button any more (the native toolbar owns it); the `openInEditor` message remains valid but the page no longer posts it.

## Files
- `web/src/*.ts` -> `web/dist/editor.js`, `web/dist/editor.css`, `web/index.html` (built by `web/build.mjs`, esbuild, iife, minified). The HTML carries the CSP: `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' mdv-asset: data:; font-src 'self' data:`.
- `web/dev.html` — the same page with a mock `webkit.messageHandlers` for testing in Chrome.
- `mac/*.swift`, `mac/Info.plist`, `build.sh` (repo root) -> `build/MD Viewer.app` (bundle id `com.peacockautomations.mdviewer`), ad-hoc signed. `build.sh` runs the web build first and copies `web/index.html` + `web/dist` into Resources/web.
