// Stands in for KaTeX inside dist/mermaid.js (build.mjs alias): MD Viewer ships no math renderer.
// Mermaid only calls renderToString for $$...$$ inside diagram labels; those stay as their escaped source text.
function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
}

export function renderToString(tex: string): string {
  return escapeHtml('$$' + tex + '$$')
}

export default { renderToString }
