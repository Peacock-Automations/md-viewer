// esbuild plugin: `import text from './file.css?raw'` bundles the file's text as a string.
// Used by build.mjs and the tests (the export stylesheet and the light tokens it resolves).
import fs from 'node:fs'
import path from 'node:path'

export const rawPlugin = {
  name: 'mdv-raw',
  setup(build) {
    build.onResolve({ filter: /\?raw$/ }, (args) => ({
      path: path.resolve(args.resolveDir, args.path.slice(0, -'?raw'.length)),
      namespace: 'mdv-raw',
    }))
    build.onLoad({ filter: /.*/, namespace: 'mdv-raw' }, (args) => ({
      contents: fs.readFileSync(args.path, 'utf8'),
      loader: 'text',
      watchFiles: [args.path],
    }))
  },
}
