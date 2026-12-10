import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'

import type { ImportContext, MessageRow } from './common.ts'
import { slugify, stableId } from './common.ts'

/*
 * WhatsApp "Export chat" (.txt, without media) — Preview support, English-UI exports.
 *   Android: 12/31/25, 9:41 PM - Alice: hello
 *   iOS:     [31/12/2025, 21:41:05] Alice: hello
 * Exports carry no message ids, no reply links and no timezone. Times are stored as
 * the wall-clock time shown in the file (treated as UTC), ids are content hashes.
 */

const BIDI_MARKS = /[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g
const HEADER_IOS = /^\[(\d{1,4})[./-]\s?(\d{1,2})[./-]\s?(\d{1,4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp]\.?\s?[Mm]\.?)?\]\s?(.*)$/
const HEADER_ANDROID = /^(\d{1,4})[./-]\s?(\d{1,2})[./-]\s?(\d{1,4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp]\.?\s?[Mm]\.?)?\s[-–]\s(.*)$/
const SKIP_BODY = [
  /^<media omitted>$/i,
  /^<attached: .+>$/i,
  /^(image|video|audio|sticker|gif|document) omitted$/i,
  /^this message was deleted\.?$/i,
  /^you deleted this message\.?$/i,
  /^null$/i,
  /^missed (voice|video|group voice|group video) call/i,
  /^waiting for this message/i,
  /^(you|this message) (was|were)? ?(deleted|removed)/i,
  /^<(video|image|audio|sticker|gif|document) omitted>$/i,
  /^contact card omitted$/i,
  /^\S+\.\w{2,5} \(file attached\)/i,
]
// A system line whose text contains ": " can look like "Name: text" (e.g. changed the subject to "Kamp: Abant").
const SYSTEM_SENDER = /["“”]|\b(changed the subject|changed this group|created group|added|removed|left|joined using|changed the group|changed their phone number|security code)\b/i
// iOS marks system lines and media placeholders with U+200E right after "Name: "
const IOS_SYSTEM_MARK = '\u0001'
const EDITED_SUFFIX = /\s*<this message was edited>$/i

type DateOrder = 'mdy' | 'dmy' | 'ymd'

interface RawEntry {
  a: number
  b: number
  c: number
  hour: number
  minute: number
  second: number
  ampm: string | undefined
  rest: string
}

export function looksLikeWhatsApp(content: string): boolean {
  const lines = content.replace(/^\uFEFF/, '').split(/\r?\n/, 30)
  return lines.filter(l => parseHeader(l.replace(BIDI_MARKS, '').replace(/[\u202F\u00A0]/g, ' '))?.rest.includes(': ')).length >= 1
}

function parseHeader(line: string): RawEntry | null {
  const m = line.match(HEADER_IOS) ?? line.match(HEADER_ANDROID)
  if (!m)
    return null
  return {
    a: Number(m[1]),
    b: Number(m[2]),
    c: Number(m[3]),
    hour: Number(m[4]),
    minute: Number(m[5]),
    second: Number(m[6] ?? 0),
    ampm: m[7],
    rest: m[8],
  }
}

function detectOrder(entries: RawEntry[]): DateOrder {
  if (entries.some(e => e.a > 31))
    return 'ymd'
  if (entries.some(e => e.a > 12))
    return 'dmy'
  if (entries.some(e => e.b > 12))
    return 'mdy'
  // Ambiguous: 12-hour clocks are mostly US-style month-first exports.
  return entries.some(e => e.ampm) ? 'mdy' : 'dmy'
}

function toUnix(e: RawEntry, order: DateOrder): number {
  let [year, month, day] = order === 'ymd' ? [e.a, e.b, e.c] : order === 'mdy' ? [e.c, e.a, e.b] : [e.c, e.b, e.a]
  if (year < 100)
    year += 2000
  let hour = e.hour
  if (e.ampm) {
    const pm = /^p/i.test(e.ampm)
    if (pm && hour < 12)
      hour += 12
    if (!pm && hour === 12)
      hour = 0
  }
  return Math.floor(Date.UTC(year, month - 1, day, hour, e.minute, e.second) / 1000)
}

/** "WhatsApp Chat with Study Group.txt" / "WhatsApp Chat - Family.zip" -> chat name */
export function whatsappChatName(file: string): string {
  const base = basename(file).replace(/\.(txt|zip)$/i, '')
  const m = base.match(/^WhatsApp Chat (?:with|-) (.+)$/i)
  // re-exports saved next to an older copy get " (1)" / " 2" suffixes; they are the same chat
  return (m ? m[1] : base).replace(/\s*\(\d+\)$/, '').trim()
}

export function parseWhatsAppText(content: string, chatName: string, ctx: ImportContext): MessageRow[] {
  const chatId = `wa:${slugify(chatName)}`
  if (ctx.excludedChats.has(chatId))
    return []
  const displayName = ctx.chats[chatId]?.name ?? chatName

  const entries: RawEntry[] = []
  for (const rawLine of content.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = rawLine.replace(/: \u200E/, `: ${IOS_SYSTEM_MARK}`).replace(BIDI_MARKS, '').replace(/[\u202F\u00A0]/g, ' ')
    const header = parseHeader(line)
    if (header)
      entries.push(header)
    else if (entries.length)
      entries[entries.length - 1].rest += `\n${line}`
  }
  const order = detectOrder(entries)

  const rows: MessageRow[] = []
  const occurrences = new Map<string, number>()
  for (const entry of entries) {
    const sep = entry.rest.indexOf(': ')
    // No "Name: " prefix -> system line (joined, changed subject, encryption notice...)
    if (sep <= 0)
      continue
    const sender = entry.rest.slice(0, sep).trim()
    const rawBody = entry.rest.slice(sep + 2)
    if (rawBody.startsWith(IOS_SYSTEM_MARK) || sender.length > 60 || SYSTEM_SENDER.test(sender))
      continue
    const body = rawBody.trim().replace(EDITED_SUFFIX, '').trim()
    if (!body || SKIP_BODY.some(re => re.test(body)))
      continue
    const ts = toUnix(entry, order)
    const key = `${ts}|${sender}|${body}`
    const n = (occurrences.get(key) ?? 0) + 1
    occurrences.set(key, n)
    rows.push({
      source: 'wa',
      chatId,
      chatName: displayName,
      msgId: stableId(chatId, ts, sender, body, n),
      senderId: sender,
      senderName: ctx.names[sender] ?? sender,
      timestamp: ts,
      replyToId: null,
      text: body,
      url: '',
    })
  }
  return rows
}

export function importWhatsApp(dir: string, ctx: ImportContext): MessageRow[] {
  if (!dir || !existsSync(dir))
    return []
  const rows: MessageRow[] = []
  for (const file of readdirSync(dir).filter(name => name.endsWith('.txt')).sort())
    rows.push(...parseWhatsAppText(readFileSync(join(dir, file), 'utf8'), whatsappChatName(file), ctx))
  return rows
}
