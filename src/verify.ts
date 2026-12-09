import { DatabaseSync } from 'node:sqlite'

import { formatTime, ftsSegment } from './db.ts'

/**
 * verify_citations: deterministic check that each quote an AI attributes to a message
 * really appears in that message's stored text. It verifies quotes, not claims:
 * a verified quote can still be misread, but it cannot be invented or misattributed.
 */

export interface CitationInput {
  chat_id: string
  message_id: string
  /** Text the answer presents as a direct quote, in the original language. */
  quote: string
  /** Who the answer says wrote it. */
  sender?: string
  /** Optional translation shown to the user; passed through, never verified. */
  translation?: string
}

export type CitationStatus = 'verified' | 'not_in_message' | 'message_not_found' | 'wrong_sender' | 'too_short'

export interface CitationResult {
  index: number
  status: CitationStatus
  chat_id: string
  message_id: string
  quote: string
  translation?: string
  note: string
  /** The real message, so the model can repair the citation without another lookup. */
  actual?: { sender_name: string, date: string, url: string, text: string }
  /** Messages where this exact quote does appear (when the cited id was wrong). */
  found_in?: Array<{ chat_id: string, message_id: string, sender_name: string, date: string, url: string }>
}

export interface VerifyReport {
  all_verified: boolean
  counts: Record<CitationStatus, number>
  results: CitationResult[]
  guidance: string
}

const MIN_LATIN = 8
const MIN_CJK = 3
const CJK = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]/gu
const OTHER_WORD = /[\p{L}\p{N}]/gu

/** Canonical form for comparison. CJK characters are left untouched (apart from NFKC width folding). */
export function normalizeForMatch(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/\p{Cf}/gu, '')
    .replace(/[\u00A0\u2007\u202F]/g, ' ')
    .replace(/[‘’‚‛′`´]/g, '\'')
    .replace(/[“”„‟″«»]/g, '"')
    .replace(/[‐-―−]/g, '-')
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .trim()
}

const EDGE_PUNCT = /^[\s"'.,;:!?，。；：！？、…]+|[\s"'.,;:!?，。；：！？、…]+$/gu

/** Split on ellipses ("..." or "…"); segments must appear in order. Edge punctuation is ignored. */
export function quoteSegments(quote: string): string[] {
  return normalizeForMatch(quote)
    .split(/\.{3,}|…+|\[\.\.\.\]/)
    .map(part => part.replace(EDGE_PUNCT, '').trim())
    .filter(Boolean)
}

function substance(segments: string[]): { cjk: number, other: number } {
  const joined = segments.join(' ')
  const cjk = joined.match(CJK)?.length ?? 0
  const other = (joined.match(OTHER_WORD)?.length ?? 0) - cjk
  return { cjk, other }
}

export function quoteInText(segments: string[], text: string): boolean {
  const hay = normalizeForMatch(text)
  let from = 0
  for (const seg of segments) {
    const at = hay.indexOf(seg, from)
    if (at < 0)
      return false
    from = at + seg.length
  }
  return true
}

function senderMatches(claimed: string, actual: string): boolean {
  const a = normalizeForMatch(claimed).replace(/^@/, '')
  const b = normalizeForMatch(actual)
  return Boolean(a) && (b.includes(a) || a.includes(b))
}

interface Row {
  pk: number
  source: string
  chat_id: string
  msg_id: string
  sender_name: string
  timestamp: number
  text: string
  url: string
}

function findQuoteElsewhere(db: DatabaseSync, segments: string[], skipPk: number | undefined): CitationResult['found_in'] {
  const longest = [...segments].sort((a, b) => b.length - a.length)[0]
  const tokens = ftsSegment(longest).split(' ').filter(Boolean)
  // A quote may start or end mid-word ("...Hub is down"): edge Latin tokens may be partial, so leave them
  // out of the FTS phrase. The exact in-order check below still runs on the full quote.
  const isWord = (t: string | undefined) => Boolean(t) && !/[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]/u.test(t!)
  if (tokens.length > 2 && isWord(tokens[0]))
    tokens.shift()
  if (tokens.length > 2 && isWord(tokens[tokens.length - 1]))
    tokens.pop()
  const seg = tokens.join(' ')
  if (!seg)
    return []
  const rows = db.prepare(`
    SELECT m.pk, m.chat_id, m.msg_id, m.sender_name, m.timestamp, m.text, m.url
    FROM messages_fts JOIN messages m ON m.pk = messages_fts.rowid
    WHERE messages_fts MATCH ?
    LIMIT 50
  `).all(`seg : "${seg.replace(/"/g, '')}"`) as unknown as Row[]
  return rows
    .filter(row => row.pk !== skipPk && quoteInText(segments, row.text))
    .slice(0, 3)
    .map(row => ({
      chat_id: row.chat_id,
      message_id: row.msg_id,
      sender_name: row.sender_name,
      date: formatTime(row.timestamp),
      url: row.url,
    }))
}

export function verifyCitations(dbPath: string, citations: CitationInput[]): VerifyReport {
  const db = new DatabaseSync(dbPath, { readOnly: true })
  const lookup = db.prepare('SELECT * FROM messages WHERE chat_id = ? AND msg_id = ? LIMIT 1')
  const counts: Record<CitationStatus, number> = {
    verified: 0,
    not_in_message: 0,
    message_not_found: 0,
    wrong_sender: 0,
    too_short: 0,
  }
  try {
    const results = citations.map((c, index): CitationResult => {
      const base = {
        index,
        chat_id: c.chat_id,
        message_id: c.message_id,
        quote: c.quote,
        ...(c.translation ? { translation: c.translation } : {}),
      }
      const segments = quoteSegments(c.quote)
      const row = lookup.get(String(c.chat_id), String(c.message_id)) as unknown as Row | undefined
      const actual = row
        ? { sender_name: row.sender_name, date: formatTime(row.timestamp), url: row.url, text: row.text.slice(0, 1500) }
        : undefined

      const finish = (status: CitationStatus, note: string, extra: Partial<CitationResult> = {}): CitationResult => {
        counts[status]++
        return { ...base, status, note, ...(actual ? { actual } : {}), ...extra }
      }

      if (!row) {
        const found = segments.length ? findQuoteElsewhere(db, segments, undefined) : []
        return finish('message_not_found', `no message ${c.message_id} in chat ${c.chat_id}`, found?.length ? { found_in: found } : {})
      }
      const { cjk, other } = substance(segments)
      if (cjk < MIN_CJK && other < MIN_LATIN)
        return finish('too_short', `quote too short to prove anything (need >= ${MIN_LATIN} letters/digits or >= ${MIN_CJK} CJK characters)`)
      if (!quoteInText(segments, row.text)) {
        const found = findQuoteElsewhere(db, segments, row.pk)
        return finish(
          'not_in_message',
          found?.length
            ? 'quote is not in this message, but appears in the message(s) listed in found_in; fix the citation'
            : 'quote does not appear in this message; quote the actual text instead or drop the claim',
          found?.length ? { found_in: found } : {},
        )
      }
      if (c.sender && !senderMatches(c.sender, row.sender_name))
        return finish('wrong_sender', `quote is real but was written by ${row.sender_name}, not ${c.sender}`)
      return finish('verified', 'quote appears verbatim in this message')
    })

    const allVerified = results.length > 0 && counts.verified === results.length
    return {
      all_verified: allVerified,
      counts,
      results,
      guidance: allVerified
        ? 'All quotes are machine-verified. Show each with sender, date and link.'
        : 'Fix or remove every citation that is not "verified", then call verify_citations again before answering. Never present an unverified quote as a quote.',
    }
  }
  finally {
    db.close()
  }
}
