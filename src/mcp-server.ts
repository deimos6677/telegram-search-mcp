import { existsSync } from 'node:fs'

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'

import {
  getIntelDbStats,
  listRecentMessages,
  queryIntelDb,
  readMessageContext,
  readWikiNote,
  searchWiki,
} from './db.ts'
import { verifyCitations } from './verify.ts'

const dbPath = process.env.TG_INTEL_DB ?? 'data/intel.db'
const wikiDir = process.env.TG_INTEL_WIKI_DIR ?? ''

if (!existsSync(dbPath)) {
  console.error(`failed to find SQLite db at ${dbPath}`)
  console.error('set TG_INTEL_DB or run: npm run build-db -- --db <intel.db> --input <telegram-dir> [--x-dir|--discord-dir|--whatsapp-dir <dir>]')
  process.exit(1)
}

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
  async ({ query, source, chat, sender, days, limit }) => json(queryIntelDb(dbPath, { query, source, chat, sender, days, limit })),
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
    const ctx = readMessageContext(dbPath, { chat_id, message_id, before, after })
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
  async ({ source, chat, days, limit }) => json(listRecentMessages(dbPath, { source, chat, days, limit })),
)

server.tool(
  'db_stats',
  'What is indexed: message counts per platform, date coverage, busiest chats, and the timezone used for all dates. Call first when unsure what data exists.',
  {},
  READ_ONLY,
  async () => json(getIntelDbStats(dbPath)),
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
  async ({ citations }) => json(verifyCitations(dbPath, citations)),
)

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
console.error(`receipts MCP ready: db=${dbPath} wiki=${wikiDir || 'none'}`)
