# Changelog

All notable changes are listed here. Versions follow [Semantic Versioning](https://semver.org).

## [1.0.0] - 2026-12-15

First public release.

### Added
- WYSIWYG Markdown editing (Milkdown) in a native macOS app: headings, lists, task lists, tables, quotes, code blocks, links, dividers, wikilinks.
- Fidelity-preserving save: unedited files are never written; edits rewrite only the changed blocks, list items or table rows; frontmatter, BOM and CRLF kept; read-only fallback when a file cannot be edited without reformatting.
- Native toolbar, Format menu and keyboard shortcuts; outline sidebar; status bar.
- Resizable table columns, remembered per file outside the Markdown.
- Export to PDF, HTML, Word, Rich Text and plain text; Share menu and Share as PDF.
- Settings window: theme presets and custom colours with a contrast check, typography, editor and file options.
- Live reload on external changes, Find, Open in external editor, drag and drop, Open Recent, Dock menu.
- Offline by design: strict Content Security Policy, no network access, document images served only from the document's folder.
