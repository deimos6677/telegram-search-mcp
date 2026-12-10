import { homedir, platform } from 'node:os'
import { join } from 'node:path'

import { getIntelDbStats } from './db.ts'
import { ensureDemoDb, REPO_ROOT, userDbPath } from './import.ts'
import { existsSync } from 'node:fs'

/**
 * `receipts setup`: verify the install, build the demo index, and print MCP configs with absolute paths filled in.
 * The absolute node path matters: GUI apps (Claude Desktop) often do not see the shell's PATH.
 */
export function printSetup() {
  const node = process.execPath
  const bin = join(REPO_ROOT, 'bin', 'receipts.mjs')
  const demo = ensureDemoDb()
  const demoStats = getIntelDbStats(demo)
  const user = userDbPath()
  const hasUser = existsSync(user)
  const os = platform()
  const desktopConfig = os === 'win32'
    ? join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json')
    : os === 'darwin'
      ? join(homedir(), 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
      : join(homedir(), '.config', 'Claude', 'claude_desktop_config.json')
  const codexConfig = join(homedir(), '.codex', 'config.toml')
  const q = (s: string) => (/[\s"]/.test(s) ? `"${s}"` : s)

  const out = [
    '',
    `✓ Node ${process.version}`,
    `✓ Demo index ready: ${demoStats.total_messages} synthetic messages (${demoStats.sources.map(s => `${s.source} ${s.count}`).join(', ')})`,
    hasUser ? `✓ Your index: ${user}` : `· Your index: not created yet (the server uses the demo data until you import)`,
    '',
    '── Connect your AI client (pick one) ─────────────────────────────',
    '',
    `Codex  (CLI / IDE / app share ${codexConfig})`,
    `  codex mcp add receipts -- ${q(node)} ${q(bin)} mcp`,
    '  or add to config.toml:',
    '    [mcp_servers.receipts]',
    `    command = '${node}'`,
    `    args = ['${bin}', 'mcp']`,
    '    startup_timeout_sec = 30',
    '',
    'Claude Code',
    `  claude mcp add receipts -- ${q(node)} ${q(bin)} mcp`,
    '',
    `Claude Desktop / Cursor / others  (Claude Desktop: ${desktopConfig})`,
    '  merge into "mcpServers" (keep your other entries):',
    JSON.stringify({ receipts: { command: node, args: [bin, 'mcp'] } }, null, 2).split('\n').map(l => `    ${l}`).join('\n'),
    '',
    '── Then ask ─────────────────────────────────────────────────────',
    '  "What is the current rate limit on the booking API?"            (demo data)',
    '  "Import my chat exports from ~/Downloads"                      (your own data, via import_exports)',
    `  or from a terminal:  node ${q(bin)} import <file|folder|zip>...`,
    '',
    'Export how-to: Telegram Desktop -> chat -> ... -> Export chat history -> JSON;',
    '  WhatsApp -> chat -> Export chat -> Without media; Discord -> DiscordChatExporter (JSON).',
    '',
  ]
  console.log(out.join('\n'))
}
