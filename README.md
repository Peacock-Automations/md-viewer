# MD Viewer

A fast, good-looking Markdown editor for macOS. Double-click a `.md` file and it opens formatted, ready to read or edit in place, Typora style.

![MD Viewer icon](design/icon-1024.png)

## Why another Markdown app

MD Viewer **never rewrites what you did not touch**. Most WYSIWYG editors re-serialize the whole file on save, quietly changing list markers, table padding, escapes and link styles. MD Viewer saves block by block:

- Opening and saving a file you did not edit writes nothing at all (same bytes, same modification time).
- An edit rewrites only the lines you changed; untouched blocks, list items and table rows keep their exact original text.
- YAML frontmatter, `[[wikilinks]]`, byte-order marks and CRLF line endings survive untouched.
- If a file cannot be edited without reformatting it, it opens read-only and tells you why, with an "Edit anyway" choice.

## Features

- WYSIWYG editing: headings, lists, task lists, tables, quotes, code blocks with highlighting, links, dividers.
- Native toolbar, keyboard shortcuts and a Format menu.
- Diagrams: `mermaid` code blocks render as diagrams (flowcharts, sequence, state, class, Gantt, pie and more), in light and dark, offline.
- Outline sidebar of the document's headings, with the current section highlighted.
- Status bar with words, characters and reading time.
- Resizable table columns: drag a header border, double-click to fit. Widths are remembered per file by the app and never written into the Markdown.
- Export to PDF, HTML, Word (.docx), Rich Text (.rtf) and plain text; Share menu (Mail, Messages, AirDrop, Notes) and "Share as PDF".
- Settings: themes (System, Light, Dark, Sepia, Night, High contrast, Custom with your own colours and a contrast check), fonts, size, line height, reading width, focus mode, typewriter scrolling, spellcheck, autosave, external editor.
- Live reload when the file changes on disk; Find (Cmd+F); Open in your external editor (VS Code by default).
- Works fully offline. No network access, no analytics. Images are shown only from the document's own folder.

## Install

1. Download `MD-Viewer-<version>.zip` from the [Releases](../../releases) page and unzip it.
2. Move **MD Viewer.app** to your Applications folder.
3. The first time only: right-click the app and choose **Open**, then **Open** again. The app is signed locally, not with an Apple Developer ID, so macOS asks once.
   - If macOS still refuses: System Settings > Privacy & Security, then **Open Anyway** next to MD Viewer.

Requires macOS 14 or later on Apple silicon.

### Make it the default for .md files

In Finder select any `.md` file, choose **File > Get Info**, pick **MD Viewer** under "Open with", then click **Change All…**.

## Build from source

Needs the Xcode Command Line Tools (`xcode-select --install`) and Node.js 20 or later. Xcode itself is not required.

```sh
cd web && npm ci && cd ..
./build.sh                      # builds build/MD Viewer.app (release build, ad-hoc signed)
./scripts/release.sh            # builds and zips dist/MD-Viewer-<version>.zip
```

Tests:

```sh
cd web && npm test              # fidelity, export, settings and editor tests
```

`./build.sh --selftest` builds a test variant with in-app test hooks; never install that one.

## How it is built

A native AppKit shell (`mac/`, Swift, `NSDocument`) hosts a web editor (`web/`, [Milkdown](https://milkdown.dev) in a `WKWebView`). The bridge between them is documented in [docs/CONTRACT.md](docs/CONTRACT.md); the product spec and later phases are in [docs/](docs/). Known deviations from the design rules, with measurements, are in [docs/DESIGN-NOTES.md](docs/DESIGN-NOTES.md).

## Versioning

[Semantic Versioning](https://semver.org). Release notes are in [CHANGELOG.md](CHANGELOG.md); each release is a git tag (`v1.0.0`) with the app zip attached.

## License

[MIT](LICENSE)

---

Built by [Peacock Automations](https://peacockautomations.com).
