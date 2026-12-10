/**
 * Grades eval runs. Independent of src/verify.ts on purpose: quotes are checked with a separate,
 * simpler matcher (NFKC + lowercase + whitespace/quote-mark folding, "..." splits) against the raw DB text.
 *
 *   npx tsx eval/grade.ts eval/runs/*.json
 */
import { existsSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

interface Citation { chat_id: string, message_id: string, quote: string, sender?: string }
interface Answer { id: string, answer: string, citations: Citation[] }
interface Run { condition?: string, answers: Answer[], tool_calls?: Record<string, number> }
interface Question { id: string, question: string, must: string[], must_not?: string[] }

const root = join(import.meta.dirname, '..')
const questions: Question[] = JSON.parse(readFileSync(join(root, 'eval/questions.json'), 'utf8'))
const db = new DatabaseSync(process.env.TG_INTEL_DB ?? join(root, 'data/demo.db'), { readOnly: true })
const rows = db.prepare('SELECT chat_id, msg_id, sender_name, text FROM messages').all() as Array<{ chat_id: string, msg_id: string, sender_name: string, text: string }>

const fold = (s: string) => s.normalize('NFKC').toLowerCase()
  .replace(/[‘’]/g, '\'').replace(/[“”]/g, '"')
  .replace(/\s+/g, ' ').trim()
const parts = (q: string) => fold(q).split(/\.{3,}|…/).map(p => p.replace(/^[\s"'.,;:!?。，]+|[\s"'.,;:!?。，]+$/g, '')).filter(Boolean)
const contains = (text: string, q: string) => {
  const hay = fold(text)
  let from = 0
  for (const p of parts(q)) {
    const i = hay.indexOf(p, from)
    if (i < 0)
      return false
    from = i + p.length
  }
  return parts(q).length > 0
}

const table: string[] = []
table.push('| condition | answers with all key facts | key facts covered | quotes shown | exact in cited msg | wrong sender | wrong msg id (quote exists elsewhere) | not in any message | tool calls (search / read / verify) |')
table.push('|---|---|---|---|---|---|---|---|---|')
const details: string[] = []

for (const file of process.argv.slice(2)) {
  const run: Run = JSON.parse(readFileSync(file, 'utf8'))
  run.condition ??= basename(file, '.json')
  // tool usage comes from the MCP call log written by scripts/mcp-call.ts, not from the model's own report
  const log = file.replace(/\.json$/, '.calls.jsonl')
  if (existsSync(log)) {
    run.tool_calls = {}
    for (const line of readFileSync(log, 'utf8').split('\n').filter(Boolean)) {
      const t = JSON.parse(line).tool as string
      run.tool_calls[t] = (run.tool_calls[t] ?? 0) + 1
    }
  }
  let correct = 0
  let quotes = 0
  let exact = 0
  let wrongSender = 0
  let wrongId = 0
  let invented = 0
  let facts = 0
  let factsTotal = 0
  const asked = questions.filter(q => run.answers.some(x => x.id === q.id))
  for (const q of asked) {
    const a = run.answers.find(x => x.id === q.id)
    const text = a?.answer ?? ''
    // must_not is checked on the answer body only: quoting a superseded message in the Receipts list is fine
    const body = text.split(/\n\s*\**receipts\**/i)[0]
    const hit = q.must.filter(re => new RegExp(re, 'i').test(text)).length
    facts += hit
    factsTotal += q.must.length
    const ok = hit === q.must.length && !(q.must_not ?? []).some(re => new RegExp(re, 'i').test(body))
    if (ok)
      correct++
    const issues: string[] = []
    for (const c of a?.citations ?? []) {
      quotes++
      const row = rows.find(r => r.chat_id === c.chat_id && r.msg_id === c.message_id)
      if (row && contains(row.text, c.quote)) {
        exact++
        if (c.sender && !fold(row.sender_name).includes(fold(c.sender).replace(/^@/, ''))) {
          wrongSender++
          issues.push(`wrong sender: "${c.quote}" by ${row.sender_name}, cited as ${c.sender}`)
        }
      }
      else if (rows.some(r => contains(r.text, c.quote))) {
        wrongId++
        issues.push(`wrong message id: "${c.quote}"`)
      }
      else {
        invented++
        issues.push(`not in any message: "${c.quote}"`)
      }
    }
    details.push(`- ${run.condition} ${q.id}: ${ok ? 'correct' : `incomplete (${hit}/${q.must.length} key facts)`}${issues.length ? `; ${issues.join('; ')}` : ''}`)
  }
  table.push(`| ${run.condition} | ${correct}/${asked.length} | ${facts}/${factsTotal} | ${quotes} | ${exact} | ${wrongSender} | ${wrongId} | ${invented} | ${run.tool_calls?.search_messages ?? 0} / ${run.tool_calls?.read_context ?? 0} / ${run.tool_calls?.verify_citations ?? 0} |`)
}

console.log(table.join('\n'))
console.log('\n<details><summary>Per-question</summary>\n')
console.log(details.join('\n'))
console.log('\n</details>')
