<div align="center">

# Receipts

**AI recall for your group chats, with every quote verified.**

Your AI searches your own Telegram, Discord, WhatsApp and X exports, reads the whole thread,
and before it shows you a quote, a deterministic checker confirms that the quote really is in the message it cites.

[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.13-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![MCP](https://img.shields.io/badge/MCP-stdio%20server-black)](https://modelcontextprotocol.io/)
[![SQLite FTS5](https://img.shields.io/badge/SQLite-FTS5%20%2B%20BM25-003B57?logo=sqlite&logoColor=white)](https://www.sqlite.org/fts5.html)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**English** | [简体中文](README_zh.md)

</div>

---

## Why

Group chats are where decisions actually happen: *"we're switching to Supabase"*, *"rate limit is 120 now"*,
*"Mia is doing the video"*. Months later, nobody can find them.

If you hand the chat dump to an AI, you get a fluent answer. Sometimes it quotes the outdated number,
credits the wrong person, or puts words in someone's mouth, and it looks just as confident either way.

Receipts is built around one idea: **AI should help you master your information, not replace your judgment.**
So the AI does the digging, and every quote comes with a receipt you can check in one click.

- **Look, don't remember.** The AI searches a local index of *your* exports and never answers from memory.
- **Read the thread.** `read_context` follows reply chains, because the first hit is often the question and the answer comes later.
- **Verify every quote.** `verify_citations` checks each quote against the stored message text, with no AI in the loop.
  When a check fails, it returns the real text and where the quote actually lives, so the AI can fix its answer before you see it.

```
You: What is the current rate limit on the booking API?

AI:  120 requests per minute per user [2]. It was first set to 60 [1], but that
     broke the load test and Sam raised it the next day; Priya confirmed [3].

     Receipts  (3/3 quotes machine-verified)
     [1] Priya · 2026-11-22 11:40 UTC · "Booking API rate limit is set to 60 requests per minute per user" · discord.com/channels/…
     [2] Sam   · 2026-11-23 09:12 UTC · "I bumped it to 120 requests per minute" · discord.com/channels/…
     [3] Priya · 2026-11-23 09:20 UTC · "ok 120 it is" · discord.com/channels/…
```

## What's inside

| MCP tool | What it does |
| --- | --- |
| `search_messages` | Searches all platforms with one query: BM25 full-text plus alias expansion (k8s ↔ Kubernetes, 数据库 ↔ database). Covers any script, including English, accented Latin, Cyrillic, Chinese and Japanese. |
| `read_context` | Returns the reply chain (up to 6 parents), the direct replies, and the surrounding messages in the same chat. |
| `recent_messages` | Latest substantive messages, measured from the newest message in your export. |
| `db_stats` | Shows what is indexed (demo or your data): counts per platform, date coverage, busiest chats, and the display timezone. |
| `import_exports` | Adds your exports from a file, folder or `.zip` path, with the format auto-detected. It merges and skips duplicates, and only writes the local index. `watch: true` keeps a folder in sync automatically. |
| **`verify_citations`** | Checks quotes deterministically. Each quote comes back as `verified`, `not_in_message`, `message_not_found`, `wrong_sender` or `too_short`. Failed checks include the real text and `found_in`. |
| `search_wiki` / `read_wiki` | Optional: Obsidian notes with links and backlinks, enabled by `TG_INTEL_WIKI_DIR`. |

The server also ships a `grounded-answer` **MCP prompt** that runs search → read → draft → verify → answer.
For clients without prompt support, such as Codex, the same protocol lives in [AGENTS.md](AGENTS.md).
Every search and read tool is annotated `readOnlyHint`. `import_exports` is the only tool that writes, and it writes only the local index; set `RECEIPTS_ALLOW_IMPORT=0` to remove it.

| Platform | Input | Status |
| --- | --- | --- |
| Telegram | Telegram Desktop "Export chat history" → JSON (`result.json`), or JSONL | ✅ stable |
| X | `posts-<handle>.json`, `following.json`, `bookmarks.json` | ✅ stable |
| Discord | [DiscordChatExporter](https://github.com/Tyrrrz/DiscordChatExporter) JSON, one file per channel | ✅ new |
| WhatsApp | "Export chat" → *Without media* `.txt` (Android and iOS, English UI) | 🧪 preview |

Coming next: Slack, Signal, iMessage. Each one is a single file in `src/sources/` that returns a list of `MessageRow`.

## Try it in 2 minutes

Receipts is built for **desktop AI agents that speak MCP**: Codex, Claude Desktop, Claude Code, Cursor and similar.
You need [Node.js 22.13+](https://nodejs.org) and nothing else: no API keys, no accounts, no database server.

```bash
git clone https://github.com/deimos6677/telegram-search-mcp.git receipts
cd receipts
npm install
npm run setup
```

`setup` checks your Node version and builds a demo index. It then prints a **ready-to-paste config for Codex,
Claude Code and Claude Desktop**, with absolute paths already filled in, so GUI apps that can't see your `PATH` still find Node.
Paste the config, restart the client, and ask:

> *What is the current rate limit on the booking API?*

Until you import your own chats, the server answers from a **synthetic demo**. It follows **Lumen**, a fictional
five-person student team that talks across a Discord server, a bilingual English/Chinese Telegram group,
a WhatsApp chat and an X account (221 messages). Each scenario hides a trap: a number that was later changed,
a task that was reassigned, an opinion that looks like a decision, and a promise nobody followed up on.
`db_stats` says plainly when it is in demo mode.

<details>
<summary>Manual config (if you prefer)</summary>

Every client runs the same command: `<node> <repo>/bin/receipts.mjs mcp`. No environment variables are required.

```toml
# Codex: ~/.codex/config.toml (shared by CLI, IDE extension and app). On Windows: %USERPROFILE%\.codex\config.toml
[mcp_servers.receipts]
command = 'C:\Program Files\nodejs\node.exe'
args = ['C:\path\to\receipts\bin\receipts.mjs', 'mcp']
startup_timeout_sec = 30
```

```json
// Claude Desktop (claude_desktop_config.json), Cursor, others: merge into "mcpServers"
{ "receipts": { "command": "/usr/local/bin/node", "args": ["/abs/path/receipts/bin/receipts.mjs", "mcp"] } }
```

```bash
claude mcp add receipts -- node /abs/path/receipts/bin/receipts.mjs mcp     # Claude Code
codex mcp add receipts -- node /abs/path/receipts/bin/receipts.mjs mcp      # Codex
```

For Codex, run it inside the repo folder so it also loads [AGENTS.md](AGENTS.md), which holds the answer-with-receipts protocol.
Optional environment variables:
- `TG_INTEL_DB`: index path (default `<repo>/data/intel.db`);
- `TG_INTEL_TZ`: display timezone (default UTC);
- `TG_INTEL_CONFIG`: private config;
- `RECEIPTS_ALLOW_IMPORT=0`: turns off the import tool, so the server is strictly read-only.
</details>

## Use your own chats

**1. Export.** Receipts never logs in anywhere. It reads export files you already have.

| Platform | How to export |
| --- | --- |
| Telegram | Telegram Desktop → open the chat → ⋮ → **Export chat history** → Format: **JSON** (not HTML), media off |
| WhatsApp | WhatsApp's export lives in the phone app: chat → ⋮ / contact name → **Export chat** → **Without media**. Send the `.txt` (Android) or `.zip` (iOS) to your computer; either works. Everything after that happens on the computer. |
| Discord | [DiscordChatExporter](https://github.com/Tyrrrz/DiscordChatExporter) → format **JSON**. Use a **bot token** that a server admin invited with the *Message Content* intent. Exporting with your personal user token is against Discord's Terms of Service. |
| X | `posts-<handle>.json` = `[{"id": "/handle/status/123", "at": "<ISO date>", "text": "…"}]` |

**2. Import.** Either ask your AI:

> *Import my chat exports from ~/Downloads*

or use the terminal:

```bash
npm run import -- ~/Downloads                     # files, folders or .zip; formats are detected automatically
```

Real output from importing the demo exports out of a `Downloads` folder:

```
$ npm run import -- Downloads
✓ telegram-json      60  Downloads/Telegram Desktop/ChatExport_2026-12-04/result.json
✓ whatsapp           54  Downloads/WhatsApp Chat with Lumen Team.txt
✓ discord            52  Downloads/lumen-hack-backend.json
✓ discord            42  Downloads/lumen-hack-general.json
· telegram-html       0  Downloads/messages.html  (Telegram HTML export is not supported: in Telegram Desktop choose "Export chat history" -> Format: JSON)

208 new messages, 0 already indexed -> …/data/intel.db
index now: 208 messages (Telegram 60, Discord 94, WhatsApp 54, X 0)
```

Re-importing is safe because duplicates are skipped, so you can add a new export at any time.
After your first import the server searches your data instead of the demo, with no restart needed.
Everything stays in a local SQLite file.

**3. Keep it up to date (no manual import).** Add `--watch`, or tell your AI to *"keep watching that folder"*:

```bash
npm run import -- "~/Google Drive/WhatsApp exports" ~/Downloads --watch
```

Before each answer (at most once a minute), the MCP server checks the watched folders for new or re-exported files and
imports only the new messages. Unchanged files are skipped without being read, and duplicates are skipped by message id.
You can also run `node bin/receipts.mjs sync` from cron or Task Scheduler, or list folders in `RECEIPTS_WATCH`.

| Platform | How new messages arrive |
| --- | --- |
| Telegram | Re-export into a watched folder, or point `--watch` at the output folder of any Telegram sync tool you already run (JSON/JSONL). |
| WhatsApp | WhatsApp has no API for personal chats. Export from the phone straight into a cloud-drive folder (iCloud Drive / Google Drive / OneDrive) that syncs to a watched folder on your computer: two taps, no cable. Receipts deliberately does **not** use unofficial WhatsApp clients, which break WhatsApp's Terms and put your account at risk. |
| Discord | **Live sync** (tested with a real bot on Windows 11: backfill, replies, Chinese text, incremental cursor): set `DISCORD_BOT_TOKEN` and `RECEIPTS_DISCORD_CHANNELS=<id>,<id>` in the MCP server's env. Receipts then pulls only messages newer than the last sync through Discord's official API, before answering. The bot must be invited by a server admin, with the *Message Content* intent and Read Message History. The token is read from the environment and never stored. Alternatively, re-run DiscordChatExporter into a watched folder. |

<details>
<summary>Advanced: full rebuild, private config, JSONL</summary>

- Full rebuild from folders: `npx tsx src/cli.ts build-db --db data/intel.db --input <telegram> --discord-dir <dir> --whatsapp-dir <dir> --x-dir <dir>`.
  It is atomic, and it refuses to replace the index when it finds no messages. You can also run `import --replace`.
- `TG_INTEL_CONFIG` is a JSON file kept *outside* the repo, holding chat names, excluded chats and extra aliases.
  Set it in the MCP server's `env` as well, because aliases are applied at query time. See [examples/config.example.json](examples/config.example.json).

```json
{
  "chats": { "10001": { "name": "Engineering Group", "username": "public_group_handle" } },
  "excludedChats": ["99999", "dc:123456789"],
  "aliasGroups": [["k8s", "kubernetes", "容器编排"]],
  "compoundFixes": [["云\\s+原\\s+生", "云原生"]]
}
```

Telegram JSONL (one object per line): `{"id","chatId","senderId","senderName","timestamp","text","replyToId"?,"links"?,"deletedAt"?}`.

You can call any tool without an AI client: `npx tsx scripts/mcp-call.ts search_messages '{"query":"rate limit"}'`.
</details>

## How verification works

`verify_citations` takes `[{chat_id, message_id, quote, sender?, translation?}]` and, for each quote:

1. Looks up the exact message. If it does not exist, the result is `message_not_found`.
2. Rejects quotes that are too short to prove anything: fewer than 8 letters or digits, or fewer than 3 CJK characters. The result is `too_short`.
3. Normalizes both sides: Unicode NFKC, invisible format characters removed, curly and straight quotes unified,
   dashes unified, whitespace collapsed, Latin case ignored. Words are never stemmed and synonyms are never accepted.
   `…` or `...` in a quote splits it into fragments, which must appear **in order**.
4. If the quote is not in the message, the result is `not_in_message`. The checker then runs a full-text search for where the quote *does* appear and returns `found_in`.
5. Checks the claimed sender against the real author. A mismatch is `wrong_sender`.

It returns `all_verified` and per-status counts. **What it does not do:** it cannot tell whether the AI's
*interpretation* is right. "Verified" means the words are real and correctly attributed, which is the part a
reader cannot cheaply check alone. Translations are passed through and marked as unverified.

## Eval

Both evals are reproducible on the synthetic demo data. Details and raw runs are in [eval/](eval/).

**Verifier stress test (deterministic, 728 cases).** From every demo message we take a real quote plus the variants a careless model produces: a changed number, a changed word, an inserted negation (English and 不), the wrong sender, or the right quote under the wrong message id.

| | result |
|---|---|
| real quotes accepted (incl. curly quotes, case, spacing, `…` joins) | **254 / 254** |
| plausible-but-wrong quotes caught | **357 / 357** |
| too-short "quotes" rejected | 117 / 117 |
| wrong message id → `found_in` points to the real message | 46 / 47 (the other: identical text in 5 messages) |

**Agent eval (fresh Claude Sonnet and Haiku agents, real MCP, 11 questions with traps, verification on vs. off).**
Every quote is re-checked by an independent grader.

- No run fell for a trap: superseded numbers, reassigned owners, changed deadlines and cross-language questions were all handled.
- 117 of 118 quotes shown were exact.
- The single bad citation (Haiku, verification off) used real words under the wrong message id. That is exactly the case `verify_citations` catches.
- With verification on, the verifier confirmed all 55 quotes it was given, with no false alarms.
- Honest takeaway: in this small eval, reading the thread was what kept answers right, and verification was a cheap safety net. These runs do not show a measurable error reduction from verification, and we don't claim one.

## Privacy & security

- Everything runs locally. Building, searching and verifying need no account, token or network access.
  Collecting the exports is up to you, using each platform's own export feature.
- The MCP server never sends messages and never connects to any chat service. Apart from `import_exports`, which adds your files to the local index and can be disabled, every tool is read-only.
- Your MCP client sees only what its tools return. If that client uses a hosted model, the client's data policy applies.
- Keep real exports and databases in `data/` (git-ignored). The demo data is fully synthetic.

## Limitations

- An index is a snapshot: re-export and rebuild to pick up new messages.
- WhatsApp exports have no message ids, reply links or timezone. Receipts derives stable ids from content hashes and
  treats the file's clock times as UTC. Only English-UI exports are supported for now.
- CJK text is indexed per character, which gives high recall but coarser ranking than a dictionary-based segmenter.
- `verify_citations` checks quotes, not conclusions.

## Project layout

```
src/
  sources/        telegram.ts · discord.ts · discord-live.ts · whatsapp.ts · x.ts · common.ts (MessageRow)
  db.ts           index build (SQLite FTS5), search, context, stats
  verify.ts       verify_citations
  mcp-server.ts   MCP tools + grounded-answer prompt
  detect.ts       format auto-detection + zip reader
  import.ts       import into the index, default paths, demo fallback
  setup.ts        `npm run setup` config printer
  cli.ts          setup · import · build-db · query-db · context · verify · db-stats
bin/receipts.mjs  single entry point (`mcp`, `setup`, `import`, …)
scripts/          make-demo-data.ts · mcp-call.ts
eval/             questions, grader, results
examples/demo/    synthetic multi-platform dataset
```

`src/thread.ts`, `score.ts`, `store.ts` and `search.ts` hold the older v0.1 thread-clustering CLI
(`index` / `search` / `read` / `stats`). They are kept for compatibility and are not exposed over MCP.

## History & AI assistance

Receipts started as `telegram-search-mcp`; v0.2 (Telegram + X search over a read-only MCP server) was first published on 2026-11-25.
Tag [`pre-sprint-2026-12-08`](https://github.com/deimos6677/telegram-search-mcp/tree/pre-sprint-2026-12-08) marks the state before the AI OpenBuild sprint.
Everything after it was built during the sprint: Discord, WhatsApp and Telegram Desktop sources,
`verify_citations`, the grounded-answer protocol, the multilingual tokenizer, the demo dataset and the eval.

AI tools used: DeepSeek V4.1 Flash for early planning; OpenAI GPT-6.2 (Sol, Astra) and Google Gemini 4 Neon
for v0.2 updates; Claude (Claude Code) as pair programmer during the sprint. Commits it co-wrote say so.

## License

MIT
