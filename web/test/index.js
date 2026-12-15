// Entry point for `node --test test/` (the `npm test` script).
// Node 25 does not glob a directory argument: it runs `test/` as a CommonJS module,
// i.e. this file, so it loads every *.test.mjs next to it. A bare `node --test` finds
// the *.test.mjs files itself and also matches this file by its default `test/**`
// pattern; then argv[1] names this file rather than the directory, and it does nothing
// so the suite does not run twice.
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const invokedAsDirectory = path.resolve(process.argv[1] ?? '') === __dirname
if (invokedAsDirectory) {
  for (const name of fs.readdirSync(__dirname).filter((f) => f.endsWith('.test.mjs')).sort()) {
    import(pathToFileURL(path.join(__dirname, name)).href).catch((error) => {
      process.exitCode = 1
      process.stderr.write(`failed to load ${name}: ${error && error.stack ? error.stack : error}\n`)
    })
  }
}
