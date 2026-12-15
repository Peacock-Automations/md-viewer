# MD Viewer phase 3: settings and resizable table columns

Everything in SPEC.md, PHASE2.md and the fidelity rules still holds. Nothing in this phase may change the bytes of a file the user did not edit.

## Resizable table columns
- Every table column can be resized by dragging its header border (cursor col-resize, a visible handle on hover, double-click a border to auto-fit).
- Display only: widths are never written into the .md. They are remembered per file (key: file path + table index + column count) in the app's settings store, and restored on open; a "Reset column widths" item in the table context menu and in View.
- Resizing works in read and edit mode, in light and dark, and never makes the page scroll horizontally (the table's own scroll container grows).
- Exports (HTML/PDF/DOCX) use the current widths.

## Settings window (Cmd+, , App menu > Settings...)
A native Settings window with tabs (SwiftUI Settings scene or NSTabViewController, standard macOS look). Every change applies live to all open windows, persists in UserDefaults (domain com.peacockautomations.mdviewer), and has "Restore defaults" per tab.

### Appearance
- Theme: preset picker with previews: System (follows light/dark), Light, Dark, Sepia (warm paper), Night (deep blue), High contrast, plus Custom.
- Custom colours (light and dark variants each): background, text, secondary text, accent (headings and links), heading colour (separate from accent, optional), code background, code text, quote rule, table header background, selection colour. Colour wells (NSColorWell) with hex fields. A contrast readout per text/background pair warns below 4.5:1.
- Import / export theme as a small JSON file.

### Typography
- Body font family (system fonts list, default -apple-system), heading font family, monospace font for code.
- Base size (12 to 24 pt), line height (1.3 to 2.0), paragraph spacing, reading width (560 to 1100 px or "Full width").
- Heading scale (compact, normal, large).

### Editor
- Open documents in: Edit mode / Read mode.
- Spellcheck on or off; smart quotes off by default (they would alter bytes typed).
- Autosave: on (default) or ask on close.
- Show outline sidebar by default; show status bar; show toolbar.
- Typewriter scrolling (keep the caret line centred) on or off.
- Focus mode (dim everything but the current paragraph) on or off.

### Files and integration
- External editor for "Open in Editor": VS Code (default), or choose any app.
- Reload behaviour on external change when clean: silent (default) or ask.
- Default export folder: same as document (default) or a chosen folder.
- Show "Set as default Markdown app" button that only explains how to set it in Finder; the app never changes the system default itself.

## Bridge additions (CONTRACT.md)
- Swift -> JS: `mdv.applySettings(settings)` with the full resolved settings object (colours as CSS colour strings, typography values, editor flags). Called after `ready`, on every change, and on appearance changes.
- JS -> Swift: `{ type: "columnWidths", tableKey, widths }` when the user finishes a resize; Swift stores and returns them inside the next `mdv.load` as `columnWidths`.

## App icon (cartoon paper plane)
- Source: `design/icon.svg` (1024 canvas, macOS squircle at 100..924) and `design/icon-1024.png`.
- Replace the earlier placeholder icon everywhere: build `AppIcon.icns` from the PNG with `sips` at 16, 32, 64, 128, 256, 512, 1024 (with @2x) and `iconutil`, wire it in Info.plist (CFBundleIconFile), and use it in the About panel. Also add a document icon for .md files if cheap.
