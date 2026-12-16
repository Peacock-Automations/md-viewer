// Separate bundle (dist/mermaid.js), loaded by src/mermaid.ts on the first diagram so
// documents without diagrams never pay for it. Exposes the API on a private global.
import mermaid from 'mermaid'

window.__mdvMermaid = mermaid as unknown as NonNullable<Window['__mdvMermaid']>
