import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { ImportContext, MessageRow } from './common.ts'
import { resolveSenderName } from './common.ts'

interface DceMessage {
  id?: string
  type?: string
  timestamp?: string
  content?: string
  author?: { id?: string, name?: string, nickname?: string }
  reference?: { type?: string, messageId?: string, channelId?: string } | null
  embeds?: Array<{ title?: string, description?: string, fields?: Array<{ name?: string, value?: string }> }>
  forwardedMessage?: { content?: string, embeds?: DceMessage['embeds'] } | null
}

interface DceExport {
  guild?: { id?: string, name?: string }
  channel?: { id?: string, name?: string, type?: string, category?: string }
  messages?: DceMessage[]
}

// System message kinds (DiscordChatExporter MessageKind): their content is generated text, not something a person wrote.
// Everything else (Default, Reply, ThreadStarterMessage, unknown/numeric kinds such as slash-command replies) is kept.
const SYSTEM_TYPES = new Set([
  'RecipientAdd', 'RecipientRemove', 'Call', 'ChannelNameChange', 'ChannelIconChange',
  'ChannelPinnedMessage', 'GuildMemberJoin', 'ThreadCreated', 'PollResult',
])

/**
 * Reads DiscordChatExporter JSON exports (one channel per file).
 * Export with a bot token that a server admin invited (Message Content intent on);
 * exporting with a personal user token breaks Discord's Terms of Service.
 */
export function importDiscord(dir: string, ctx: ImportContext): MessageRow[] {
  if (!dir || !existsSync(dir))
    return []
  const rows: MessageRow[] = []
  for (const file of readdirSync(dir).filter(name => name.endsWith('.json')).sort())
    rows.push(...importDiscordExport(readFileSync(join(dir, file), 'utf8'), ctx))
  return rows
}

export function isDiscordExport(data: unknown): boolean {
  const d = data as DceExport | null
  return Boolean(d && typeof d === 'object' && d.channel?.id && Array.isArray(d.messages))
}

function embedText(embeds: DceMessage['embeds']): string {
  return (embeds ?? [])
    .map(e => [e.title, e.description, ...(e.fields ?? []).map(f => [f.name, f.value].filter(Boolean).join(': '))].filter(Boolean).join('\n'))
    .filter(Boolean)
    .join('\n\n')
    .trim()
}

/** Text of a message: its content; bot posts without content -> embed text; forwards -> the forwarded text. */
function messageText(msg: DceMessage): string {
  const content = String(msg.content ?? '').trim()
  const fwd = msg.forwardedMessage
  if (fwd) {
    const inner = String(fwd.content ?? '').trim() || embedText(fwd.embeds)
    if (inner)
      return content ? `${content}\n[forwarded] ${inner}` : `[forwarded] ${inner}`
  }
  return content || embedText(msg.embeds)
}

export function importDiscordExport(content: string, ctx: ImportContext): MessageRow[] {
  let data: DceExport
  try {
    data = JSON.parse(content.replace(/^\uFEFF/, ''))
  }
  catch {
    return []
  }
  if (!isDiscordExport(data))
    return []
  const rows: MessageRow[] = []
  const channelId = String(data.channel!.id)
  const chatId = `dc:${channelId}`
  if (ctx.excludedChats.has(chatId))
    return []
  const guildId = data.guild?.id && data.guild.id !== '0' ? String(data.guild.id) : '@me'
  const guildName = data.guild?.name ?? 'Discord'
  // Threads are exported as their own "channel"; DiscordChatExporter puts the parent channel in `category`.
  const isThread = /Thread/.test(data.channel!.type ?? '')
  const channelLabel = isThread && data.channel!.category
    ? `#${data.channel!.category} › ${data.channel!.name ?? channelId}`
    : `#${data.channel!.name ?? channelId}`
  const chatName = ctx.chats[chatId]?.name ?? `${guildName} ${channelLabel}`

  for (const msg of data.messages!) {
    if (!msg?.id || (msg.type && SYSTEM_TYPES.has(msg.type)))
      continue
    const body = messageText(msg)
    if (!body)
      continue
    const ts = Math.floor(Date.parse(String(msg.timestamp ?? '')) / 1000)
    const ref = msg.reference
    // Forwards also carry a reference, but they are not replies.
    const isReply = ref?.messageId && ref.type !== 'Forward' && (!ref.channelId || ref.channelId === channelId)
    const senderId = String(msg.author?.id ?? '')
    rows.push({
      source: 'discord',
      chatId,
      chatName,
      msgId: String(msg.id),
      senderId,
      senderName: resolveSenderName(senderId, msg.author?.nickname || msg.author?.name, ctx.names),
      timestamp: Number.isFinite(ts) ? ts : 0,
      replyToId: isReply ? String(ref!.messageId) : null,
      text: body,
      url: `https://discord.com/channels/${guildId}/${channelId}/${msg.id}`,
    })
  }
  return rows
}
