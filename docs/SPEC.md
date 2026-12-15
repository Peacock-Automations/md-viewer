# MD Viewer: product spec

A quick, good-looking native Mac app that opens `.md` / `.markdown` on double-click and `open file.md`, replacing VS Code as the opener.
Editing: full WYSIWYG editing (sections, headings, lists, tables, task lists, quotes, code), Typora style.
Colours = "styled look only": headings, links, code, quotes, table headers get theme colours automatically. No colour picker.

## Hard constraints
- macOS, Apple Silicon, built with Command Line Tools only (no Xcode): `swiftc` + a hand-assembled `.app`, ad-hoc signed (`codesign -s -`). No Developer ID exists.
- No installs beyond the pinned npm deps already in `web/package.json` (@milkdown/kit and @milkdown/crepe 7.25.0, esbuild 0.27.0, jsdom for tests). Any new dependency is reviewed before it is added.
- Offline only: every script, style and font is bundled. No CDN, no fetches. Strict CSP in the HTML. Clicking a link opens it in the default browser (http/https/mailto), never inside the app.
- Crepe's LaTeX/math feature OFF (katex carries an npm audit finding). Image upload/remote images: show local relative images only; remote images blocked by CSP is acceptable.
- Never write on open. Save only after a real edit (dirty). Cmd+S saves; autosave-in-place is allowed only when dirty.

## Fidelity (the most important requirement)
These files are notes, specs, plans and letters that other tools also read. Milkdown's serializer rewrites untouched Markdown (escapes `[[links]]`, `<email>` autolinks, re-pads tables, list spacing, `~` escapes, drops leading blank lines). Therefore:
1. Frontmatter: a leading `---\n...\n---\n` block is split off before parsing, shown as a collapsible read-only "Properties" box above the document, and re-attached byte for byte on save.
2. Block patch save: on load, record the source slice of every top-level block (remark/mdast `position`, the same remark pipeline Milkdown uses) together with that block's ProseMirror node JSON. On save, diff the new top-level nodes against the originals (LCS on node JSON equality). An unchanged block emits its ORIGINAL source slice (and the original whitespace between unchanged neighbours); only changed or new blocks are serialized. A no-edit save must be byte-identical; a one-paragraph edit must change only that paragraph's lines.
3. If on load the mdast top-level children cannot be mapped 1:1 onto the ProseMirror top-level nodes, open the document read-only with a quiet banner "Editing would reformat this file" and an "Edit anyway" button.
4. `[[wikilinks]]` (and `[[target|label]]`) are an inline node rendered as a link-styled span and serialized verbatim.
5. Leading/trailing blank lines and the final newline state are preserved.

## Look
- Native feel: system font stack (-apple-system), comfortable reading width (~760px), generous line height, follows macOS light/dark automatically (prefers-color-scheme) with both themes designed. No pills, no emoji. Quiet toolbar.
- Styled colours: H1/H2 in an accent ink, links accent, inline code tinted, blockquote with an accent rule, table header tinted, task checkboxes accent.

## Behaviour
- Live reload: when the file changes on disk and the buffer is clean, reload silently (keep scroll). When dirty, show a non-modal bar: "Changed on disk. Reload (lose edits) / Keep mine".
- Find: Cmd+F opens an in-page find bar (next/prev, count, Esc closes).
- Open in VS Code: toolbar button and menu item (Cmd+Shift+E), `open -b com.microsoft.VSCode <path>`.
- Copy: normal copy; plus menu "Copy as Markdown" (whole file).
- Print / Export PDF via the standard File menu (Cmd+P).
- Read mode toggle (Cmd+E): read-only rendering; default is editable unless rule 3 applies.
- New (Cmd+N) creates an untitled Markdown document; Save As writes `.md`.
- Paths with spaces and iCloud Drive files work (NSDocument file coordination).
- Window title = file name; document-edited dot when dirty; window/size restoration.
