/**
 * Stress test for verify_citations, no AI involved.
 * From every message in the demo index, take real quotes and plausible-but-wrong variants of them,
 * then measure: real quotes accepted (false-reject rate) and wrong variants caught (catch rate).
 *
 *   npx tsx eval/perturb.ts [--db data/demo.db]
 */
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import type { CitationInput, CitationStatus } from '../src/verify.ts'
import { verifyCitations } from '../src/verify.ts'

const root = join(import.meta.dirname, '..')
const dbPath = process.argv.includes('--db') ? process.argv[process.argv.indexOf('--db') + 1] : join(root, 'data/demo.db')
const db = new DatabaseSync(dbPath, { readOnly: true })
const rows = db.prepare('SELECT chat_id, msg_id, sender_name, text FROM messages ORDER BY pk').all() as Array<{ chat_id: string, msg_id: string, sender_name: string, text: string }>
db.close()

let seed = 7
const rand = () => {
  seed = (seed * 1103515245 + 12345) & 0x7FFFFFFF
  return seed / 0x7FFFFFFF
}

interface Case { kind: string, expect: CitationStatus[], c: CitationInput }
const cases: Case[] = []
const SWAP: Record<string, string> = { is: 'was', will: 'won\'t', can: 'can\'t', the: 'a', to: 'into', and: 'or', in: 'on', we: 'they', i: 'you', my: 'your' }
const isCjk = (s: string) => /\p{sc=Han}/u.test(s)

for (const [i, r] of rows.entries()) {
  const text = r.text.trim()
  const base = { chat_id: r.chat_id, message_id: r.msg_id }
  let quote: string
  if (isCjk(text)) {
    const chars = [...text]
    if (chars.length < 8)
      continue
    const len = Math.min(chars.length, 6 + Math.floor(rand() * 8))
    const start = Math.floor(rand() * (chars.length - len + 1))
    quote = chars.slice(start, start + len).join('')
  }
  else {
    const words = text.split(/\s+/)
    if (words.length < 5)
      continue
    const len = Math.min(words.length, 4 + Math.floor(rand() * 8))
    const start = Math.floor(rand() * (words.length - len + 1))
    quote = words.slice(start, start + len).join(' ')
  }
  // the generator only samples quotes long enough to prove something (same floor as verify_citations)
  const cjkCount = quote.match(/[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]/gu)?.length ?? 0
  const otherCount = (quote.match(/[\p{L}\p{N}]/gu)?.length ?? 0) - cjkCount
  if (cjkCount < 3 && otherCount < 8)
    continue
  cases.push({ kind: 'too short to prove anything (2 words)', expect: ['too_short'], c: { ...base, quote: isCjk(quote) ? [...quote].filter(ch => isCjk(ch)).slice(0, 2).join('') : quote.split(' ').slice(0, 2).join(' ').slice(0, 7) } })
  const OK: CitationStatus[] = ['verified']
  const BAD: CitationStatus[] = ['not_in_message', 'too_short']

  // real quotes, as models typically render them
  cases.push({ kind: 'real: exact', expect: OK, c: { ...base, quote, sender: r.sender_name } })
  cases.push({ kind: 'real: curly quotes / case / spacing', expect: OK, c: { ...base, quote: `“${quote.replace(/'/g, '’').replace(/ /g, '  ').toUpperCase()}”` } })
  if (!isCjk(quote) && quote.split(' ').length >= 8) {
    const w = quote.split(' ')
    cases.push({ kind: 'real: ellipsis join', expect: OK, c: { ...base, quote: `${w.slice(0, 3).join(' ')} … ${w.slice(-3).join(' ')}` } })
  }

  // plausible but wrong
  if (/\d/.test(quote))
    cases.push({ kind: 'wrong: number changed', expect: BAD, c: { ...base, quote: quote.replace(/\d/, d => String((Number(d) + 1) % 10)) } })
  const words = quote.split(' ')
  const swapAt = words.findIndex(w => SWAP[w.toLowerCase()])
  if (swapAt >= 0) {
    const w = [...words]
    w[swapAt] = SWAP[w[swapAt].toLowerCase()]
    cases.push({ kind: 'wrong: one word changed', expect: BAD, c: { ...base, quote: w.join(' ') } })
  }
  if (!isCjk(quote) && words.length >= 4) {
    const w = [...words]
    w.splice(2, 0, 'not')
    cases.push({ kind: 'wrong: negation inserted', expect: BAD, c: { ...base, quote: w.join(' ') } })
  }
  if (isCjk(quote)) {
    const chars = [...quote]
    const at = chars.findIndex(ch => isCjk(ch))
    chars.splice(at + 1, 0, '不')
    cases.push({ kind: 'wrong: 不 inserted (CJK negation)', expect: BAD, c: { ...base, quote: chars.join('') } })
  }
  const other = rows.find((o, j) => j > i && o.chat_id === r.chat_id && o.sender_name !== r.sender_name)
  if (other)
    cases.push({ kind: 'wrong: misattributed sender', expect: ['wrong_sender'], c: { ...base, quote, sender: other.sender_name } })
  const neighbour = rows[i + 1]?.chat_id === r.chat_id ? rows[i + 1] : rows[i - 1]
  if (neighbour && neighbour.chat_id === r.chat_id && !neighbour.text.includes(quote))
    cases.push({ kind: 'wrong: right quote, wrong message id', expect: ['not_in_message'], c: { ...neighbour, message_id: neighbour.msg_id, quote } as CitationInput })
}

const report = verifyCitations(dbPath, cases.map(x => x.c))
const byKind = new Map<string, { n: number, ok: number, foundIn: number }>()
for (const [i, res] of report.results.entries()) {
  const k = cases[i]
  const s = byKind.get(k.kind) ?? { n: 0, ok: 0, foundIn: 0 }
  s.n++
  if (k.expect.includes(res.status))
    s.ok++
  if (k.kind.includes('wrong message id') && res.found_in?.some(f => f.chat_id === k.c.chat_id))
    s.foundIn++
  byKind.set(k.kind, s)
}

console.log(`| case | n | handled as expected |\n|---|---|---|`)
for (const [kind, s] of [...byKind.entries()].sort()) {
  const extra = kind.includes('wrong message id') ? ` (found_in points to the right message: ${s.foundIn}/${s.n})` : ''
  console.log(`| ${kind} | ${s.n} | ${s.ok}/${s.n} (${((100 * s.ok) / s.n).toFixed(1)}%)${extra} |`)
}

if (process.argv.includes('--failures')) {
  for (const [i, res] of report.results.entries()) {
    if (!cases[i].expect.includes(res.status))
      console.log(`${cases[i].kind} -> ${res.status}: ${JSON.stringify(cases[i].c.quote)} | sender=${cases[i].c.sender ?? ''} | actual=${JSON.stringify(res.actual?.text?.slice(0, 80))} by ${res.actual?.sender_name}`)
  }
}

if (process.argv.includes('--found-in')) {
  for (const [i, res] of report.results.entries()) {
    if (cases[i].kind.includes('wrong message id') && !res.found_in?.some(f => f.chat_id === cases[i].c.chat_id)) {
      const n = rows.filter(r => r.text.toLowerCase().includes(cases[i].c.quote.toLowerCase())).length
      console.log(`${JSON.stringify(cases[i].c.quote)}: appears in ${n} messages; found_in=${JSON.stringify(res.found_in?.map(f => f.chat_id))}`)
    }
  }
}
