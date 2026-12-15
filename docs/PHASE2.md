# MD Viewer phase 2: toolbar, export, share, outline

Intent: fits the window and resizes cleanly; full editing, export and share; a native toolbar.
Everything in SPEC.md still holds (fidelity rules, offline, no pills, no emoji, light and dark).

## Window and resizing
- The web view fills the window's content area at every size; no clipped content, no horizontal page scroll at any width down to the minimum (minimum window 480 x 400).
- Text reflows live while resizing. Reading measure clamps at ~760px and centres; side padding scales down on narrow windows (clamp()).
- Wide content scrolls inside itself, never the page: tables (own horizontal scroll container), code blocks, long URLs (overflow-wrap: anywhere), images (max-width: 100%).
- The outline sidebar auto-hides below ~820px window width and returns when widened (unless the user toggled it).
- Full screen, zoom (Cmd +/-/0 via pageZoom), window frame autosave, tabs (Window > Merge All Windows) all work.

## Native toolbar (NSToolbar, unified style, customizable, icon + label, SF Symbols)
Left: Sidebar toggle. Centre group: Heading (menu: Body, H1, H2, H3), Bold, Italic, Strikethrough, Inline code, Link, Bulleted list, Numbered list, Task list, Quote, Table (insert 3x3), Code block, Divider. Right: Read/Edit toggle, Find, Share, Export (menu), Open in VS Code.
- Formatting items call `mdv.format(<command>)` in the web editor (Milkdown commands); they are disabled in read mode and in the read-only fallback.
- Items collapse into the overflow chevron on narrow windows (standard NSToolbar behaviour); "Customize Toolbar..." in the View menu.
- Keyboard shortcuts mirror the items (Cmd+B, Cmd+I, Shift+Cmd+X strike, Cmd+K link, Cmd+1/2/3 headings, Cmd+0 body, Shift+Cmd+7/8 lists, Shift+Cmd+9 task).

## Outline sidebar
- Lists the document's headings (H1 to H3, indented); click scrolls to the heading; the current section is highlighted while scrolling. Native-looking (NSSplitView-style divider, resizable 180 to 320px) or an in-page panel styled to match macOS; either is fine if it resizes cleanly.

## Status bar
- Bottom strip: word count, character count, reading time; "Edited" / "Saved" state; read-only reason when in the fallback.

## Export (File > Export submenu and the toolbar Export menu)
- PDF (paged, print styles: no toolbar/sidebar, page margins, page breaks avoid splitting tables/code).
- HTML (single standalone file, styles inlined, light theme).
- Word (.docx) and Rich Text (.rtf) via the built-in `/usr/bin/textutil -convert docx|rtf` from the exported HTML (no new dependencies).
- Plain text (.txt, Markdown syntax stripped).
- Every export goes through NSSavePanel defaulting to the document's folder and name; the source .md is never modified by export.

## Share
- Toolbar Share item and File > Share: NSSharingServicePicker with the .md file (Mail, Messages, AirDrop, Notes...). If the document is dirty, save first (ask). Extra entry "Share as PDF" that exports to a temp PDF and shares it.

## Editing polish
- Undo/redo work across edits; paste of plain text and of rich text (HTML -> Markdown via Milkdown's paste handling); drag-and-drop of a .md file onto the window opens it; dropping an image inserts a relative link only if the image is inside the document's folder.
- New document (Cmd+N) and Save As default to `.md`.
- Recent files (File > Open Recent) and the Dock menu.
- About window with version; app icon (generated in-repo, simple, no emoji).
