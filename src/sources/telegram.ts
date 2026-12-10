import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { ChatMeta, ImportContext, MessageRow } from './common.ts'
import { resolveSenderName } from './common.ts'

export function tgLink(chatId: string, messageId: string, chats: Record<string, ChatMeta>, linkable = true): string {
  const username = chats[chatId]?.username
  if (username)
    return `https://t.me/${username}/${messageId}`
  if (!linkable)
    return ''
  const bare = chatId.replace(/^-100/, '')
  return `https://t.me/c/${bare}/${messageId}`
}

/**
 * Reads a directory that may contain:
 *  - `*.jsonl`: one message per line ({id, chatId, senderId, senderName, timestamp, text, replyToId|replyTo, deletedAt?, links?})
 *  - `*.json`: Telegram Desktop "Export chat history" files (result.json), single chat or full account export
 */
export function importTelegram(dir: string, ctx: ImportContext): MessageRow[] {
  if (!existsSync(dir))
    return []
  const rows: MessageRow[] = []
  const files = readdirSync(dir).sort()
  for (const file of files) {
    const full = join(dir, file)
    if (file.endsWith('.jsonl'))
      rows.push(...importTelegramJsonl(readFileSync(full, 'utf8'), ctx))
    else if (file.endsWith('.json'))
      rows.push(...importTelegramDesktop(readFileSync(full, 'utf8').replace(/^\uFEFF/, ''), ctx))
  }
  return rows
}

export function importTelegramJsonl(content: string, ctx: ImportContext): MessageRow[] {
  const rows: MessageRow[] = []
  for (const line of content.split(/\r?\n/)) {
    if (!line.trim())
      continue
    const rec = JSON.parse(line)
    if (rec.deletedAt || ctx.excludedChats.has(String(rec.chatId)))
      continue
    const text = String(rec.text ?? '').trim()
    const linkUrls = (rec.links ?? []).map((item: { url?: string }) => item?.url).filter(Boolean)
    const body = text || linkUrls.join(' ')
    if (!body)
      continue
    const chatId = String(rec.chatId)
    const msgId = String(rec.id)
    const senderId = String(rec.senderId ?? '')
    rows.push({
      source: 'tg',
      chatId,
      chatName: ctx.chats[chatId]?.name ?? chatId,
      msgId,
      senderId,
      senderName: resolveSenderName(senderId, rec.senderName, ctx.names),
      timestamp: Number(rec.timestamp) || 0,
      replyToId: rec.replyToId ? String(rec.replyToId) : (rec.replyTo?.id ? String(rec.replyTo.id) : null),
      text: body,
      url: tgLink(chatId, msgId, ctx.chats),
    })
  }
  return rows
}

interface DesktopChat {
  id?: number | string
  name?: string
  type?: string
  messages?: Array<Record<string, unknown>>
}

/** Telegram Desktop stores rich text as a string or an array of strings / {type, text} entities. */
export function flattenDesktopText(text: unknown): string {
  if (typeof text === 'string')
    return text
  if (Array.isArray(text))
    return text.map(part => typeof part === 'string' ? part : String((part as { text?: unknown })?.text ?? '')).join('')
  return ''
}

export function importTelegramDesktop(content: string, ctx: ImportContext): MessageRow[] {
  let data: Record<string, unknown>
  try {
    data = JSON.parse(content)
  }
  catch {
    return []
  }
  const chats: DesktopChat[] = []
  if (Array.isArray(data.messages))
    chats.push(data as DesktopChat)
  const list = (data.chats as { list?: DesktopChat[] } | undefined)?.list
  if (Array.isArray(list))
    chats.push(...list)

  const rows: MessageRow[] = []
  for (const chat of chats) {
    if (chat.id === undefined || !Array.isArray(chat.messages))
      continue
    const chatId = String(chat.id)
    if (ctx.excludedChats.has(chatId))
      continue
    const chatName = ctx.chats[chatId]?.name ?? chat.name ?? chatId
    // t.me/c/<id>/<msg> only resolves for supergroups and channels
    const linkable = /supergroup|channel/.test(chat.type ?? '')
    for (const msg of chat.messages) {
      if (msg.type !== 'message')
        continue
      const body = flattenDesktopText(msg.text).trim()
      if (!body)
        continue
      const msgId = String(msg.id)
      const senderId = String(msg.from_id ?? msg.actor_id ?? '')
      const ts = Number(msg.date_unixtime) || Math.floor(Date.parse(String(msg.date ?? '')) / 1000) || 0
      rows.push({
        source: 'tg',
        chatId,
        chatName,
        msgId,
        senderId,
        senderName: resolveSenderName(senderId, msg.from == null ? undefined : String(msg.from), ctx.names),
        timestamp: ts,
        replyToId: msg.reply_to_message_id != null ? String(msg.reply_to_message_id) : null,
        text: body,
        url: tgLink(chatId, msgId, ctx.chats, linkable),
      })
    }
  }
  return rows
}
