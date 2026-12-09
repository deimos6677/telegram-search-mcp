/**
 * Grades eval runs. Independent of src/verify.ts on purpose: quotes are checked with a separate,
 * simpler matcher (NFKC + lowercase + whitespace/quote-mark folding, "..." splits) against the raw DB text.
 *
 *   npx tsx eval/grade.ts eval/runs/*.json
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

interface Citation { chat_id: string, message_id: string, quote: string, sender?: string }
interface Answer { id: string, answer: string, citations: Citation[] }
interface Run { condition: string, model: string, verify: boolean, answers: Answer[], tool_calls?: Record<string, number> }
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
table.push('| condition | correct answers | quotes shown | exact in cited msg | wrong sender | wrong msg id (quote exists elsewhere) | not in any message | verify calls |')
table.push('|---|---|---|---|---|---|---|---|')
const details: string[] = []

for (const file of process.argv.slice(2)) {
  const run: Run = JSON.parse(readFileSync(file, 'utf8'))
  let correct = 0
  let quotes = 0
  let exact = 0
  let wrongSender = 0
  let wrongId = 0
  let invented = 0
  for (const q of questions) {
    const a = run.answers.find(x => x.id === q.id)
    const text = a?.answer ?? ''
    const ok = q.must.every(re => new RegExp(re, 'i').test(text)) && !(q.must_not ?? []).some(re => new RegExp(re, 'i').test(text))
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
    details.push(`- ${run.condition} ${q.id}: ${ok ? 'correct' : 'WRONG'}${issues.length ? `; ${issues.join('; ')}` : ''}`)
  }
  table.push(`| ${run.condition} | ${correct}/${questions.length} | ${quotes} | ${exact} | ${wrongSender} | ${wrongId} | ${invented} | ${run.tool_calls?.verify_citations ?? 0} |`)
}

console.log(table.join('\n'))
console.log('\n<details><summary>Per-question</summary>\n')
console.log(details.join('\n'))
console.log('\n</details>')
