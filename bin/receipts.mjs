#!/usr/bin/env node
// Single entry point: `receipts mcp` (MCP stdio server), `receipts setup`, `receipts import <paths...>`, and the other CLI commands.
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const [major, minor] = process.versions.node.split('.').map(Number)
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(`Receipts needs Node.js 22.13 or newer (built-in SQLite). You have ${process.version}.\nInstall the current LTS from https://nodejs.org and try again.`)
  process.exit(1)
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
if (!existsSync(join(root, 'node_modules', 'tsx'))) {
  console.error(`Dependencies are missing. Run this once:\n  cd "${root}"\n  npm install`)
  process.exit(1)
}

// node:sqlite prints an ExperimentalWarning on some Node versions; keep stderr readable.
process.removeAllListeners('warning')
process.on('warning', (w) => {
  if (w.name !== 'ExperimentalWarning')
    console.error(w)
})

const { register } = await import('tsx/esm/api')
register()
const command = process.argv[2]
if (command === 'mcp') {
  process.argv.splice(2, 1)
  await import(pathToFileURL(join(root, 'src', 'mcp-server.ts')).href)
}
else {
  await import(pathToFileURL(join(root, 'src', 'cli.ts')).href)
}
