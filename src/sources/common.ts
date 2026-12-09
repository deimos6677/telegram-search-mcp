import { createHash } from 'node:crypto'

/** Short source codes stored in the `source` column. */
export const SOURCES = ['tg', 'x', 'discord', 'wa'] as const
export type SourceCode = typeof SOURCES[number]
export type SourceFilter = 'all' | SourceCode

export const SOURCE_LABELS: Record<SourceCode, string> = {
  tg: 'Telegram',
  x: 'X',
  discord: 'Discord',
  wa: 'WhatsApp',
}

export interface ChatMeta {
  name: string
  username?: string
}

/** One normalized message, whatever platform it came from. */
export interface MessageRow {
  source: SourceCode
  /** Unique per platform: Telegram keeps its raw id, others are prefixed (`x:@handle`, `dc:<channel>`, `wa:<slug>`). */
  chatId: string
  chatName: string
  msgId: string
  senderId: string
  senderName: string
  /** Unix seconds. */
  timestamp: number
  replyToId: string | null
  text: string
  /** Permalink, or '' when the platform has none (e.g. WhatsApp). */
  url: string
}

export interface ImportContext {
  chats: Record<string, ChatMeta>
  excludedChats: Set<string>
  /** sender_id -> display name overrides */
  names: Record<string, string>
}

export function resolveSenderName(senderId: string, rawName: string | undefined, names: Record<string, string>): string {
  const mapped = names[senderId]
  if (mapped)
    return mapped
  const clean = (rawName ?? '').trim()
  if (clean && clean !== senderId && !/^\d+$/.test(clean))
    return clean
  const digits = String(senderId ?? '').replace(/\D/g, '')
  return digits ? `User ${digits.slice(-4)}` : 'Unknown user'
}

export function stableId(...parts: Array<string | number>): string {
  return createHash('sha1').update(parts.join('\u0000')).digest('hex').slice(0, 12)
}

export function slugify(value: string): string {
  const slug = value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
  return slug || stableId(value)
}
