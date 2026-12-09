import { parseArgs } from 'node:util'

import { readFileSync } from 'node:fs'

import type { SourceFilter } from './db.ts'
import { buildIntelDb, getIntelDbStats, queryIntelDb, readMessageContext } from './db.ts'
import { importExports, syncDiscordLive, syncWatched, userDbPath } from './import.ts'
import { printSetup } from './setup.ts'
import { verifyCitations } from './verify.ts'
import { searchMessages } from './search.ts'
import { buildIndex, loadIndex, saveIndex } from './store.ts'

function parseCli() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        help: { type: 'boolean', short: 'h', default: false },
        input: { type: 'string' },
        out: { type: 'string' },
        db: { type: 'string' },
        names: { type: 'string' },
        config: { type: 'string' },
        'x-dir': { type: 'string' },
        'discord-dir': { type: 'string' },
        'whatsapp-dir': { type: 'string' },
        'stats-out': { type: 'string' },
        source: { type: 'string', default: 'all' },
        chat: { type: 'string' },
        sender: { type: 'string' },
        index: { type: 'string' },
        days: { type: 'string' },
        limit: { type: 'string', default: '20' },
        entities: { type: 'string' },
        'min-score': { type: 'string', default: '0.35' },
        json: { type: 'boolean', default: false },
        replace: { type: 'boolean', default: false },
        watch: { type: 'boolean', default: false },
      },
    })
  }
  catch (error) {
    // e.g. a typo'd flag: say what went wrong and how to get help instead of a stack trace
    console.error(`${(error as Error).message}\nRun \`receipts --help\` for usage.`)
    process.exit(1)
  }
}

const { positionals, values } = parseCli()

const command = values.help ? undefined : positionals[0]
const json = Boolean(values.json)

function fail(message: string): never {
  console.error(message)
  process.exit(1)
}

if (command === 'setup') {
  printSetup()
}
else if (command === 'sync') {
  // Re-check watched folders and Discord live channels once (the MCP server also does this by itself;
  // use this from cron / Task Scheduler)
  const dbPath = values.db ?? userDbPath()
  const report = syncWatched(dbPath, { configPath: values.config })
  const live = await syncDiscordLive(dbPath, { configPath: values.config })
  if (!report && !live)
    fail('nothing to sync: run `receipts import <folder> --watch`, set RECEIPTS_WATCH, or set DISCORD_BOT_TOKEN + RECEIPTS_DISCORD_CHANNELS')
  if (json) {
    console.log(JSON.stringify({ folders: report, discord_live: live }, null, 2))
  }
  else {
    if (report)
      console.log(`folders: checked ${report.watched.length}, ${report.new_or_changed_files} new/changed file(s), ${report.added} new messages`)
    if (live)
      console.log(`discord: ${live.channels.map(c => `${c.name} (${c.fetched} fetched)`).join(', ')}; ${live.added} new messages`)
  }
}
else if (command === 'import') {
  const paths = positionals.slice(1)
  if (!paths.length)
    fail('usage: receipts import <file|folder|zip>... [--db <intel.db>] [--replace]\n  formats are detected automatically (Telegram JSON, Discord, WhatsApp .txt/.zip, X)')
  const dbPath = values.db ?? userDbPath()
  const report = importExports(dbPath, paths, { replace: Boolean(values.replace), watch: Boolean(values.watch), configPath: values.config })
  if (json) {
    console.log(JSON.stringify(report, null, 2))
  }
  else {
    for (const f of report.files)
      console.log(`${f.messages ? '✓' : '·'} ${f.format.padEnd(14)} ${String(f.messages).padStart(6)}  ${f.file}${f.note ? `  (${f.note})` : ''}`)
    console.log(`\n${report.added} new messages, ${report.already_indexed} already indexed -> ${report.db}`)
    const t = report.totals
    console.log(`index now: ${t.totalMessages} messages (Telegram ${t.tgMessages}, Discord ${t.discordMessages}, WhatsApp ${t.waMessages}, X ${t.xMessages})`)
    if (report.watching?.length)
      console.log(`watching: ${report.watching.join(', ')}  (new exports there are imported automatically by the MCP server, or run: receipts sync)`)
    if (report.hint) {
      console.log(`\n${report.hint}`)
      process.exitCode = 1
    }
  }
}
else if (command === 'index') {
  if (!values.input || !values.out)
    fail('usage: telegram-search-mcp index --input <jsonl-dir> --out <threads.json>')
  const entities = values.entities
    ? values.entities.split(',').map(value => value.trim()).filter(Boolean)
    : undefined
  const index = await buildIndex(values.input, {
    entities,
    minScore: Number(values['min-score']),
  })
  await saveIndex(index, values.out)
  console.log(JSON.stringify({
    inputMessages: index.inputMessages,
    threadCount: index.threadCount,
    dedupedCount: index.dedupedCount,
    keptCount: index.keptCount,
  }, null, 2))
}
else if (command === 'build-db') {
  if (!values.db || !(values.input || values['x-dir'] || values['discord-dir'] || values['whatsapp-dir']))
    fail('usage: telegram-search-mcp build-db --db <intel.db> [--input <telegram-dir>] [--x-dir <dir>] [--discord-dir <dir>] [--whatsapp-dir <dir>] [--names <sender-names.json>] [--config <config.json>] [--stats-out <stats.json>]')
  const stats = buildIntelDb({
    dbPath: values.db,
    exportDir: values.input,
    senderNamesPath: values.names,
    xDir: values['x-dir'],
    discordDir: values['discord-dir'],
    whatsappDir: values['whatsapp-dir'],
    statsOutPath: values['stats-out'],
    configPath: values.config,
  })
  console.log(JSON.stringify(stats, null, 2))
}
else if (command === 'query-db') {
  const query = positionals.slice(1).join(' ')
  if (!query || !values.db)
    fail('usage: telegram-search-mcp query-db <query> --db <intel.db> [--source all|tg|x|discord|wa] [--chat <chat>] [--sender <sender>] [--days 0] [--limit 25]')
  const res = queryIntelDb(values.db, {
    query,
    source: values.source as SourceFilter,
    chat: values.chat,
    sender: values.sender,
    days: values.days ? Number(values.days) : 0,
    limit: Number(values.limit),
  })
  console.log(JSON.stringify(res, null, 2))
}
else if (command === 'verify') {
  // verify --db <intel.db> <citations.json>   (JSON array of {chat_id, message_id, quote, sender?})
  const file = positionals[1]
  if (!file || !values.db)
    fail('usage: telegram-search-mcp verify <citations.json> --db <intel.db>')
  const citations = JSON.parse(readFileSync(file, 'utf8'))
  const report = verifyCitations(values.db, citations)
  console.log(JSON.stringify(report, null, 2))
  if (!report.all_verified)
    process.exitCode = 2
}
else if (command === 'context') {
  const chatId = positionals[1]
  const messageId = positionals[2]
  if (!chatId || !messageId || !values.db)
    fail('usage: telegram-search-mcp context <chat_id> <message_id> --db <intel.db>')
  console.log(JSON.stringify(readMessageContext(values.db, { chat_id: chatId, message_id: messageId }), null, 2))
}
else if (command === 'db-stats') {
  if (!values.db)
    fail('usage: telegram-search-mcp db-stats --db <intel.db>')
  console.log(JSON.stringify(getIntelDbStats(values.db), null, 2))
}
else if (command === 'search') {
  const query = positionals.slice(1).join(' ')
  if (!query || !values.index)
    fail('usage: telegram-search-mcp search <query> --index <threads.json> [--days 30] [--limit 20]')
  const index = await loadIndex(values.index)
  const hits = searchMessages(index.items, query, {
    days: Number(values.days ?? 30),
    limit: Number(values.limit),
  })
  if (json) {
    console.log(JSON.stringify(hits, null, 2))
  }
  else {
    for (const hit of hits) {
      const date = new Date(hit.timestamp * 1000).toISOString().slice(0, 16).replace('T', ' ')
      console.log(`${date}  ${hit.chatId}/${hit.messageId}  ${hit.text.replace(/\s+/g, ' ').slice(0, 160)}`)
    }
    if (!hits.length)
      console.log('no matches')
  }
}
else if (command === 'read') {
  const threadId = positionals[1]
  if (!threadId || !values.index)
    fail('usage: telegram-search-mcp read <thread_id> --index <threads.json>')
  const index = await loadIndex(values.index)
  const thread = index.items.find(item => item.id === threadId)
  if (!thread)
    fail(`thread not found: ${threadId}`)
  if (json) {
    console.log(JSON.stringify(thread, null, 2))
  }
  else {
    console.log(`thread ${thread.id}  ${thread.messageCount} messages  ${thread.startedAt}..${thread.endedAt}`)
    for (const message of thread.messages) {
      const date = new Date(message.timestamp * 1000).toISOString().slice(0, 16).replace('T', ' ')
      console.log(`[${message.id}] ${date} ${message.senderName}: ${message.text.replace(/\s+/g, ' ')}`)
    }
  }
}
else if (command === 'stats') {
  if (!values.index)
    fail('usage: telegram-search-mcp stats --index <threads.json>')
  const index = await loadIndex(values.index)
  let first = Infinity
  let last = -Infinity
  for (const thread of index.items) {
    first = Math.min(first, thread.startedAt)
    last = Math.max(last, thread.endedAt)
  }
  const stats = {
    inputMessages: index.inputMessages,
    threadCount: index.threadCount,
    dedupedCount: index.dedupedCount,
    keptCount: index.keptCount,
    from: index.items.length ? new Date(first * 1000).toISOString() : null,
    to: index.items.length ? new Date(last * 1000).toISOString() : null,
  }
  console.log(JSON.stringify(stats, null, 2))
}
else {
  console.log(`receipts (telegram-search-mcp)

  setup     check Node, build the demo index, print ready-to-paste MCP configs
  import    <file|folder|zip>... [--db <intel.db>] [--replace] [--watch]   auto-detects Telegram / Discord / WhatsApp / X exports
  sync      re-check watched folders + Discord live channels now (the MCP server does this automatically)

  build-db  --db <intel.db> [--input <telegram-dir>] [--x-dir <dir>] [--discord-dir <dir>] [--whatsapp-dir <dir>] [--names <json>] [--config <json>]
  query-db  <query> --db <intel.db> [--source all|tg|x|discord|wa] [--chat <chat>] [--days 0] [--limit 25]
  verify    <citations.json> --db <intel.db>
  context   <chat_id> <message_id> --db <intel.db>
  db-stats  --db <intel.db>
  index   --input <jsonl-dir> --out <threads.json>
  search  <query> --index <threads.json> [--days 30] [--limit 20] [--json]
  read    <thread_id> --index <threads.json> [--json]
  stats   --index <threads.json>`)
}
