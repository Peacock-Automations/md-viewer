// Build the web editor: esbuild bundles web/src/main.ts into dist/editor.js + dist/editor.css
// (iife, minified, fully offline) and writes index.html (shipped) and dev.html (Chrome testing; adds the dev-mock.js shell mock).
//
//   node build.mjs
import * as esbuild from 'esbuild'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { rawPlugin } from './raw-plugin.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const src = path.join(here, 'src')
const dist = path.join(here, 'dist')
export const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' mdv-asset: data:; font-src 'self' data:"

const common = {
  bundle: true,
  format: 'iife',
  minify: true,
  target: ['safari16'],
  platform: 'browser',
  legalComments: 'external',
  logLevel: 'warning',
  plugins: [rawPlugin],
  // Any font or image referenced from CSS is inlined: nothing is fetched at runtime.
  loader: { '.woff': 'dataurl', '.woff2': 'dataurl', '.ttf': 'dataurl', '.svg': 'dataurl', '.png': 'dataurl' },
}

fs.rmSync(dist, { recursive: true, force: true })

await esbuild.build({
  ...common,
  entryPoints: { editor: path.join(src, 'main.ts') },
  outdir: dist,
})

// Mermaid diagrams: its own bundle, loaded on the first ```mermaid block (src/mermaid.ts).
await esbuild.build({
  ...common,
  entryPoints: { mermaid: path.join(src, 'mermaid-entry.ts') },
  outdir: dist,
  // No KaTeX in the app (math is off): mermaid's $$...$$ label support gets an escaping stub.
  alias: { katex: path.join(src, 'katex-stub.ts') },
})


const page = (extraHead) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<meta name="color-scheme" content="light dark">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>MD Viewer</title>
<link rel="stylesheet" href="dist/editor.css">
${extraHead}</head>
<body>
<div id="app"></div>
<script src="dist/editor.js"></script>
</body>
</html>
`

fs.writeFileSync(path.join(here, 'index.html'), page(''))
fs.writeFileSync(path.join(here, 'dev.html'), page('<script src="dev-mock.js"></script>\n'))
for (const f of ['index.html', 'dev.html']) fs.chmodSync(path.join(here, f), 0o644)
for (const f of fs.readdirSync(dist)) fs.chmodSync(path.join(dist, f), 0o644)

const size = (f) => `${(fs.statSync(path.join(dist, f)).size / 1024).toFixed(0)} KB`
process.stdout.write(`built dist/editor.js (${size('editor.js')}), dist/editor.css (${size('editor.css')}), index.html, dev.html\n`)
