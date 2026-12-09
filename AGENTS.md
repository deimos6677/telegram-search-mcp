# Receipts: agent instructions

Read by Codex, Claude Code and other agents that load `AGENTS.md`.

## Answering questions from the user's chats

The `receipts` MCP server indexes the user's own exported chats (Telegram, Discord, WhatsApp) and saved X posts.
When the user asks what was said, decided or promised in their chats, follow this protocol.

0. **Right data?** If `db_stats` reports DEMO MODE but the user is asking about their *own* chats, ask where their
   export files are (often the Downloads folder) and call `import_exports` with that path first.
   If they want it kept up to date, pass `watch: true` (new exports in that folder are then imported automatically).
1. **Look, don't remember.** Call `db_stats` if you are unsure what is indexed. Then call `search_messages`.
   Try 2–3 phrasings, including other languages (the chats mix English and Chinese).
2. **Read the thread.** Call `read_context` on the best hits. The first hit is often a question or an outdated
   number; the answer, correction or reassignment is usually in the replies or a later message.
   Prefer the latest message when chats disagree, and say that the plan changed.
3. **Draft with quotes.** Back every claim from the chats with a short direct quote in the original language.
4. **Verify before answering.** Call `verify_citations` with every quote (`chat_id`, `message_id`, `quote`, `sender`).
   - Fix or drop anything that is not `verified`, using `actual` and `found_in`.
   - Re-run until `all_verified` is `true`.
   - Never show an unverified quote as a quote.
5. **Answer with receipts.** Give a short answer with `[1]`, `[2]` markers. Then add a **Receipts** list:
   `[n] sender · date · "quote" · link` (WhatsApp has no links; give the chat name instead).
6. **Say when it's not there.** If the chats do not contain the answer, say so plainly. You may suggest where it
   might be, but do not fill the gap from general knowledge without labelling it.

**Checking a claim** ("Priya promised it by Friday, right?"):
- Search for the claim and pass its wording to `verify_citations` as a quote, attributed to the claimed sender.
- If it comes back `not_in_message` or `wrong_sender`, show what was *actually* said and by whom, with receipts.

"Verified" means the words are really in that message. Your interpretation is still yours, so keep conclusions modest.

## Working on this repo

- `npm test` must stay green: Node ≥ 22.13 (built-in `node:sqlite`) and `tsx`, with no build step.
- Importers live in `src/sources/*.ts`. Each one returns `MessageRow[]`; `src/db.ts` builds the index, and
  `src/verify.ts` holds the citation checker.
- Never commit real exports, chat ids, phone numbers or tokens. Real data goes in `data/` (git-ignored).
  Demo data in `examples/demo/` is synthetic and comes from `scripts/make-demo-data.ts`.
