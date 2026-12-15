// Dev-only mock of the native shell (plain JS, not bundled, not shipped: build.sh copies
// only index.html + dist/). Loaded by web/dev.html BEFORE dist/editor.js.
// Records every JS -> Swift message in `window.__mdvMessages` and answers `ready`
// by loading a synthetic sample document (all names invented).

const SAMPLE = `---
title: Harbor Lantern project notes
owner: Juniper Vale
status: draft
tags:
  - planning
  - sample
---
# Harbor Lantern

A short **sample** document for the *MD Viewer* dev page. It links to [the docs](https://example.com/docs), to [[Meeting Notes]] and [[archive/2025|last year]], and mails <someone@example.com>.

## Checklist

- [x] Sketch the layout
- [ ] Review with Orin Pell
- [ ] Ship the first build

## Details

> Keep untouched blocks byte for byte. Only edited blocks are rewritten.

1. Split the frontmatter.
2. Map each top-level block.
3. Patch on save.

\`\`\`ts
// Highlighted code block
export function greet(name: string): string {
  const count = 3
  return \`Hello, \${name} x\${count}\`
}
\`\`\`

Inline \`code\` sits in a sentence, next to a ~~struck~~ word.

---

### Status table

| Item      | Owner        | Done |
| --------- | ------------ | ---- |
| Layout    | Juniper Vale | yes  |
| Fidelity  | Orin Pell    | no   |

### Milestones

| Milestone | Start | Due | Budget | Notes |
| --- | --- | --- | ---: | --- |
| Kickoff | 2027-01-12 | 2027-01-19 | 12,400.00 | Scope agreed with the harbor office and the lantern supplier |
| Prototype | 2027-02-02 | 2027-03-15 | 48,950.75 | Two rounds of review; the second one includes the night-time visibility test |
| Launch | 2027-04-01 | 2027-04-30 | 7,200.00 | Ship it |
`

// Theme presets for testing mdv.applySettings in Chrome: copies of the native
// shell's presets (mac/Settings.swift), sent the way the shell sends them
// (Sepia and Night fill both slots).
const BASE_TYPOGRAPHY = { bodyFont: '-apple-system', headingFont: '-apple-system', monoFont: 'ui-monospace', sizePt: 16, lineHeight: 1.65, paragraphSpacing: 0.55, measurePx: 760, headingScale: 'normal' }
const LIGHT = { background: '#ffffff', text: '#1d1d1f', secondaryText: '#57575c', accent: '#0a5bd3', heading: '#18428f', codeBackground: '#f6f7f9', codeText: '#a1306b', quoteRule: '#6c95dd', tableHeaderBackground: 'rgba(10, 91, 211, 0.06)', selection: 'rgba(0, 102, 214, 0.18)' }
const DARK = { background: '#1e1e1e', text: '#e8e8ea', secondaryText: '#b4b4b9', accent: '#5ea2ff', heading: '#9cc3ff', codeBackground: '#262629', codeText: '#f28cc0', quoteRule: '#4f7fc9', tableHeaderBackground: 'rgba(94, 162, 255, 0.1)', selection: 'rgba(90, 160, 255, 0.3)' }
const SEPIA = { background: '#f4ecd8', text: '#3b2f22', secondaryText: '#5e4d3a', accent: '#8a4510', heading: '#6b3a10', codeBackground: '#ebe1c8', codeText: '#7a2e2e', quoteRule: '#b08850', tableHeaderBackground: '#eadfc4', selection: '#c8a06a59' }
const NIGHT = { background: '#0f1724', text: '#dce3ee', secondaryText: '#a3b0c2', accent: '#7cb3ff', heading: '#a9c8ff', codeBackground: '#1a2436', codeText: '#f5a3c7', quoteRule: '#4a6fa8', tableHeaderBackground: '#1b2a40', selection: '#3d6db466' }
const CONTRAST_LIGHT = { background: '#ffffff', text: '#000000', secondaryText: '#2e2e2e', accent: '#0038a8', heading: '#00266e', codeBackground: '#f0f0f0', codeText: '#7d003e', quoteRule: '#000000', tableHeaderBackground: '#e4e4e4', selection: '#0038a840' }
const CONTRAST_DARK = { background: '#000000', text: '#ffffff', secondaryText: '#dcdcdc', accent: '#8cc4ff', heading: '#bfe0ff', codeBackground: '#1a1a1a', codeText: '#ffa3d1', quoteRule: '#ffffff', tableHeaderBackground: '#1f1f1f', selection: '#8cc4ff59' }
const EDITOR = { spellcheck: false, typewriter: false, focusMode: false }
const settings = (light, dark, appearance) => ({ theme: { light, dark }, appearance, typography: { ...BASE_TYPOGRAPHY }, editor: { ...EDITOR } })
window.__mdvPresets = {
  light: settings(LIGHT, DARK, 'light'),
  dark: settings(LIGHT, DARK, 'dark'),
  sepia: settings(SEPIA, SEPIA, 'light'),
  night: settings(NIGHT, NIGHT, 'dark'),
  'night-in-light-slot': settings(NIGHT, NIGHT, 'light'),
  'high-contrast': settings(CONTRAST_LIGHT, CONTRAST_DARK, 'light'),
  'high-contrast-dark': settings(CONTRAST_LIGHT, CONTRAST_DARK, 'dark'),
}

window.__mdvMessages = []
window.__mdvSample = SAMPLE
window.webkit = {
  messageHandlers: {
    mdv: {
      postMessage(message) {
        window.__mdvMessages.push(message)
        console.info('[mdv bridge]', JSON.stringify(message))
        if (message.type === 'ready') {
          setTimeout(() => window.mdv.load({ text: SAMPLE, path: '/Users/demo/Notes/Harbor Lantern.md', readOnly: false }), 0)
        }
      },
    },
  },
}

