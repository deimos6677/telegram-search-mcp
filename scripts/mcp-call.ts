/**
 * Call one Receipts MCP tool over real stdio MCP, from the shell.
 *
 *   npx tsx scripts/mcp-call.ts list
 *   npx tsx scripts/mcp-call.ts search_messages '{"query":"rate limit"}'
 *
 * Env: TG_INTEL_DB (default data/demo.db), RECEIPTS_DISABLE (comma-separated tool names to refuse),
 *      RECEIPTS_CALL_LOG (append one JSON line per call; used by the eval).
 */
import { appendFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const [tool, rawArgs = '{}'] = process.argv.slice(2)
if (!tool) {
  console.error('usage: mcp-call.ts <tool|list> [json-args]')
  process.exit(1)
}
const disabled = new Set((process.env.RECEIPTS_DISABLE ?? '').split(',').map(s => s.trim()).filter(Boolean))

const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined))
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [join(root, 'node_modules/tsx/dist/cli.mjs'), join(root, 'src/mcp-server.ts')],
  env: { ...env, TG_INTEL_DB: process.env.TG_INTEL_DB ?? join(root, 'data/demo.db'), TG_INTEL_WIKI_DIR: '' },
  stderr: 'ignore',
})
const client = new Client({ name: 'receipts-cli', version: '0.3.0' })
await client.connect(transport)
try {
  if (tool === 'list') {
    const { tools } = await client.listTools()
    for (const t of tools.filter(t => !disabled.has(t.name)))
      console.log(`${t.name}: ${t.description}\n  args: ${JSON.stringify(t.inputSchema.properties)}\n`)
  }
  else if (disabled.has(tool)) {
    console.log(`tool not available: ${tool}`)
    process.exitCode = 1
  }
  else {
    const args = JSON.parse(rawArgs)
    const res = await client.callTool({ name: tool, arguments: args })
    const text = (res.content as Array<{ text?: string }>).map(c => c.text ?? '').join('\n')
    if (process.env.RECEIPTS_CALL_LOG)
      appendFileSync(process.env.RECEIPTS_CALL_LOG, `${JSON.stringify({ at: new Date().toISOString(), tool, args, isError: Boolean(res.isError), result: tool === 'verify_citations' ? JSON.parse(text) : undefined })}\n`)
    console.log(text)
  }
}
finally {
  await client.close()
}
