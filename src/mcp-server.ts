import { existsSync } from 'node:fs'

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'

import {
  getIntelDbStats,
  hasMessages,
  listRecentMessages,
  queryIntelDb,
  readMessageContext,
  readWikiNote,
  searchWiki,
} from './db.ts'
import type { DiscordLiveReport, SyncReport } from './import.ts'
import { ensureDemoDb, importExports, syncDiscordLive, syncWatched, userDbPath } from './import.ts'
import { verifyCitations } from './verify.ts'

const wikiDir = process.env.TG_INTEL_WIKI_DIR ?? ''
const allowImport = process.env.RECEIPTS_ALLOW_IMPORT !== '0'

// Zero-config start: search the user's index once it has messages; until then, serve the synthetic demo
// so a fresh install can be tried immediately. Watched folders are re-checked (at most every
// RECEIPTS_SYNC_SECONDS, default 60) before answering, so new exports show up without any manual step.
const userDb = userDbPath()
if (process.env.TG_INTEL_DB && !allowImport && !existsSync(userDb)) {
  console.error(`failed to find SQLite db at ${userDb}`)
  process.exit(1)
}
const syncEveryMs = Math.max(0, Number(process.env.RECEIPTS_SYNC_SECONDS ?? 60)) * 1000
let lastSyncAt = 0
let lastSync: SyncReport | null = null
let lastSyncError: string | undefined

let lastDiscord: DiscordLiveReport | null = null
let lastDiscordError: string | undefined

async function maybeSync() {
  if (!allowImport || Date.now() - lastSyncAt < syncEveryMs)
    return
  lastSyncAt = Date.now()
  try {
    lastSync = syncWatched(userDb) ?? lastSync
    lastSyncError = undefined
  }
  catch (error) {
    lastSyncError = (error as Error).message
  }
  // Discord live sync is network-bound: wait at most a few seconds, then answer with what we have
  const live = syncDiscordLive(userDb)
    .then((r) => {
      lastDiscord = r ?? lastDiscord
      lastDiscordError = undefined
    })
    .catch((error: Error) => {
      lastDiscordError = error.message
    })
  await Promise.race([live, new Promise(r => setTimeout(r, 8000))])
}

async function currentDb(): Promise<{ path: string, demo: boolean }> {
  await maybeSync()
  if (hasMessages(userDb))
    return { path: userDb, demo: false }
  return { path: ensureDemoDb(), demo: true }
}
const db = async () => (await currentDb()).path

const server = new McpServer({ name: 'receipts', version: '0.3.0' })

const SOURCE = z.enum(['all', 'tg', 'x', 'discord', 'wa'])
  .optional()
  .describe('Platform filter: all (default), tg = Telegram, x = X/Twitter, discord, wa = WhatsApp')

// Every tool only reads the local index: lets clients (e.g. Codex "writes" approval mode) skip confirmation prompts.
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }

const json = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }] })

server.tool(
  'search_messages',
  'Search the user\'s own exported chats (Telegram, Discord, WhatsApp) and saved X posts, all in one local index. '
  + 'Full-text BM25 with alias expansion (k8s <-> Kubernetes, 数据库 <-> database); works for English, Chinese and other languages. '
  + 'Returns hits with chat_id + message_id: pass them to read_context before relying on a hit, and to verify_citations before quoting it.',
  {
    query: z.string().min(1).describe('Keywords or phrase, any language'),
    source: SOURCE,
    chat: z.string().optional().describe('Filter by chat_id or chat/channel name substring (e.g. "#deploys", "@handle")'),
    sender: z.string().optional().describe('Filter by sender name or handle substring'),
    days: z.number().int().min(0).max(3650).optional().describe('Only the last N days before the newest indexed message; 0 or omit for full history'),
    limit: z.number().int().min(1).max(100).optional().describe('Maximum hits (default 25)'),
  },
  READ_ONLY,
  async ({ query, source, chat, sender, days, limit }) => json(queryIntelDb(await db(), { query, source, chat, sender, days, limit })),
)

server.tool(
  'read_context',
  'Open the conversation around one message: its reply chain (up to 6 parents), direct replies, and nearby messages in the same chat. '
  + 'Use it before summarizing a discussion: a single hit is often a question, and the answer is in the replies.',
  {
    chat_id: z.string().min(1).describe('chat_id from search_messages or recent_messages'),
    message_id: z.string().min(1).describe('message_id from search_messages or recent_messages'),
    before: z.number().int().min(0).max(40).optional().describe('Preceding messages in chat (default 8)'),
    after: z.number().int().min(0).max(60).optional().describe('Following messages in chat (default 12)'),
  },
  READ_ONLY,
  async ({ chat_id, message_id, before, after }) => {
    const ctx = readMessageContext(await db(), { chat_id, message_id, before, after })
    if (!ctx) {
      return {
        content: [{ type: 'text', text: `message not found: ${chat_id}/${message_id}` }],
        isError: true,
      }
    }
    return json(ctx)
  },
)

server.tool(
  'recent_messages',
  'List the latest substantive messages (newest first), across all platforms or one. '
  + 'The window is relative to the newest message in the index, because exports are snapshots.',
  {
    source: SOURCE,
    chat: z.string().optional().describe('Optional chat_id or chat name substring'),
    days: z.number().int().min(1).max(365).optional().describe('Window in days before the newest indexed message (default 3)'),
    limit: z.number().int().min(1).max(100).optional().describe('Maximum messages (default 30)'),
  },
  READ_ONLY,
  async ({ source, chat, days, limit }) => json(listRecentMessages(await db(), { source, chat, days, limit })),
)

server.tool(
  'db_stats',
  'What is indexed (demo data or the user\'s own): message counts per platform, date coverage, busiest chats, and the timezone used for all dates. Call first when unsure what data exists.',
  {},
  READ_ONLY,
  async () => {
    const cur = await currentDb()
    return json({
      index: cur.demo
        ? `DEMO MODE: synthetic sample data (fictional team "Lumen"). ${allowImport ? 'To search the user\'s own chats, ask where their export files are and call import_exports (watch: true keeps that folder in sync).' : ''}`
        : `user data (${cur.path})`,
      sync: allowImport
        ? { watched_folders: lastSync?.watched ?? [], last_checked: lastSync?.at ?? null, last_added: lastSync?.added ?? 0, ...(lastSyncError ? { error: lastSyncError } : {}) }
        : 'disabled (RECEIPTS_ALLOW_IMPORT=0)',
      ...(lastDiscord || lastDiscordError ? { discord_live: { ...(lastDiscord ?? {}), ...(lastDiscordError ? { error: lastDiscordError } : {}) } } : {}),
      ...getIntelDbStats(cur.path),
    })
  },
)

server.tool(
  'verify_citations',
  'Check, before answering, that every direct quote you plan to show really appears in the message you attribute it to. '
  + 'Deterministic, no AI involved: compares your quote with the stored message text (ignoring case, spacing and quote-mark style; "..." may join two fragments in order). '
  + 'Status per quote: verified | not_in_message | message_not_found | wrong_sender | too_short. '
  + 'For failures it returns the real message text (and found_in when the quote exists in another message) so you can fix the citation. '
  + 'Only present quotes that come back verified. Quote the original language; put any translation in `translation`. '
  + 'Also use it to fact-check what someone claims was said ("X promised Y"): pass the claimed wording and sender.',
  {
    citations: z.array(z.object({
      chat_id: z.string().min(1),
      message_id: z.string().min(1),
      quote: z.string().min(1).describe('Exact words from the message, original language'),
      sender: z.string().optional().describe('Who you say wrote it (checked against the real sender)'),
      translation: z.string().optional().describe('Optional translation you will show; not verified'),
    })).min(1).max(50),
  },
  READ_ONLY,
  async ({ citations }) => json(verifyCitations(await db(), citations)),
)

if (allowImport) {
  server.tool(
    'import_exports',
    'Add the user\'s own chat exports to the local index. Give file, folder or .zip paths on this computer '
    + '(e.g. "~/Downloads" or "C:\\Users\\me\\Downloads\\WhatsApp Chat - Family.zip"); formats are detected automatically: '
    + 'Telegram Desktop JSON (result.json), DiscordChatExporter JSON, WhatsApp "Export chat" .txt/.zip, X posts-<handle>.json. '
    + 'Merges by default (re-importing is safe: duplicates are skipped). Only writes the local index; never contacts any chat service. '
    + 'Use watch: true when the user wants it kept up to date (e.g. their Downloads or a cloud-drive folder their phone exports to). '
    + 'After the first import the demo data is no longer searched.',
    {
      paths: z.array(z.string().min(1)).min(1).max(50).describe('Files, folders or .zip archives; ~ is expanded'),
      replace: z.boolean().optional().describe('true = the index becomes exactly these exports (default false = merge)'),
      watch: z.boolean().optional().describe('true = keep watching these folders: new or re-exported files are imported automatically before each answer'),
    },
    { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async ({ paths, replace, watch }) => {
      try {
        const report = importExports(userDb, paths, { replace, watch })
        lastSyncAt = Date.now()
        return json(report)
      }
      catch (error) {
        return { content: [{ type: 'text', text: `import failed: ${(error as Error).message}` }], isError: true }
      }
    },
  )
}

server.prompt(
  'grounded-answer',
  'Answer a question from your chats with receipts: search, read the thread, draft, verify every quote, then answer.',
  { question: z.string().describe('What you want to know from your chats') },
  ({ question }) => ({
    messages: [{
      role: 'user',
      content: {
        type: 'text',
        text: [
          `Question: ${question}`,
          '',
          'Answer only from my indexed chats, using the receipts tools:',
          '1. db_stats if you are unsure what is indexed; then search_messages (try 2-3 phrasings, incl. other languages).',
          '2. read_context on the most relevant hits; the answer is often in the replies, not the first hit.',
          '3. Draft the answer. Every claim that comes from a chat gets a short direct quote in the original language.',
          '4. Call verify_citations with all quotes (chat_id, message_id, quote, sender). Fix or drop anything not "verified" and re-run until all_verified is true.',
          '5. Reply with: the answer (cite like [1], [2]), then a "Receipts" list: [n] sender, date, "quote", link (if any).',
          'If the chats do not contain the answer, say so. Do not fill gaps from general knowledge without labeling it as such.',
          '"Verified" means the quote is really in that message; your reading of it is still yours, so keep conclusions modest.',
        ].join('\n'),
      },
    }],
  }),
)

if (wikiDir && existsSync(wikiDir)) {
  server.tool(
    'search_wiki',
    'Search or list structured notes in a local Obsidian knowledge base (markdown + frontmatter + wikilinks). Omit query to list all notes.',
    {
      query: z.string().optional().describe('Optional topic/keyword; omit to list full Obsidian knowledge tree'),
    },
    READ_ONLY,
    async ({ query }) => {
      return { content: [{ type: 'text', text: JSON.stringify(searchWiki(wikiDir, query), null, 2) }] }
    },
  )

  server.tool(
    'read_wiki',
    'Read an Obsidian knowledge base note by title, filename, alias, or relative path, including outgoing [[links]] and backlinks.',
    {
      note: z.string().min(1).describe('Note title, filename, alias, or path'),
    },
    READ_ONLY,
    async ({ note }) => {
      const doc = readWikiNote(wikiDir, note)
      if (!doc) {
        return {
          content: [{ type: 'text', text: `wiki note not found: ${note}` }],
          isError: true,
        }
      }
      return { content: [{ type: 'text', text: JSON.stringify(doc, null, 2) }] }
    },
  )
}

await server.connect(new StdioServerTransport())
const started = await currentDb()
console.error(`receipts MCP ready: db=${started.path}${started.demo ? ' (demo data)' : ''} wiki=${wikiDir || 'none'}`)
